#!/usr/bin/env node
'use strict';

// 本地真实项目记忆快照打包：npm run build:snapshot
// 按 ~/.backlog-desk/config.json（BACKLOG_HOME 可覆盖）逐项目收集工作台消费的记忆数据——
// 改造清单 + 状态镜像（contextFiles）+ 日期日志（dailyPattern 匹配）——内嵌为静态产物 build-snapshot/：
//   file:// 双击直开或任意静态托管均可浏览，写操作仅落本机浏览器 localStorage，不回写真实文件。
// 时点快照语义：真实数据变化后重跑本命令即得新快照。
// 产物含真实项目工作内容，不入库（.gitignore）、不进 npm 包（files 白名单不含）——部署前先评估隐私。

const fs = require('fs');
const os = require('os');
const path = require('path');
const { ROOT, prepare, finalize } = require('./static-build.js');
const { fetchOne, hashesOf, expandHome } = require('./detail-fetch.js');

const OUT = path.join(ROOT, 'build-snapshot');
const cfgPath = process.env.BACKLOG_HOME
  ? path.join(path.resolve(process.env.BACKLOG_HOME), 'config.json')
  : path.join(os.homedir(), '.backlog-desk', 'config.json');

if (!fs.existsSync(cfgPath)) {
  console.error('build:snapshot 失败：找不到工作台配置 ' + cfgPath + '（BACKLOG_HOME 可指定运行态目录）');
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));

prepare(OUT);
const demoRoot = path.join(OUT, 'demo');
fs.mkdirSync(demoRoot, { recursive: true });

const snapshotProjects = [];
const snapshotDetailSources = []; // { pid, backlogText, projectRoot } 构建期抓真实 commit 详情用
let totalBytes = 0;
for (const p of cfg.projects || []) {
  const agent = cfg.agents[p.agent];
  if (!agent) { console.error(`跳过 ${p.id}：Agent ${p.agent} 不存在`); continue; }
  const memDirAbs = agent.memoryDir ? path.join(p.memoryRoot, agent.memoryDir) : p.memoryRoot;
  if (!fs.existsSync(memDirAbs)) { console.error(`跳过 ${p.id}：记忆目录不存在 ${memDirAbs}`); continue; }

  // 虚拟路径映射（demo.js 既有占位符机制，toRel 固定拼 demo/projects 前缀）：
  //   项目内记忆（memoryDir 非空）→ {{DEMO}}/<id>，落在产物 demo/projects/<id>/<memoryDir>/
  //   用户级记忆（memoryDir 空、memoryRoot 即记忆目录）→ 按真实主目录相对路径落盘
  //     （如 ~/.trae-cn/memory/projects/<key>/，文件落 demo/.trae-cn/...），保持实际结构；
  //     memoryRoot 不在主目录下时退回 ~/_snapshot/<id>
  const home = os.homedir().replace(/\\/g, '/').replace(/\/+$/, '');
  const normRoot = path.resolve(p.memoryRoot).replace(/\\/g, '/');
  const homeRel = normRoot.startsWith(home + '/') ? '~' + normRoot.slice(home.length) : null;
  const memRootRel = agent.memoryDir ? `{{DEMO}}/${p.id}` : (homeRel || `~/_snapshot/${p.id}`);
  const destDir = agent.memoryDir
    ? path.join(demoRoot, 'projects', p.id, agent.memoryDir)
    : path.join(demoRoot, memRootRel.startsWith('~') ? memRootRel.slice(2) : memRootRel);
  fs.mkdirSync(destDir, { recursive: true });

  // 收集范围 = 清单 + 镜像/上下文 + 日期日志；其余杂项（截图等）不进快照
  const wanted = new Set([agent.backlogFile, ...(agent.contextFiles || [])].filter(Boolean));
  const dailyRe = new RegExp(agent.dailyPattern || '^\\d{4}-\\d{2}-\\d{2}\\.md$');
  const dailyFiles = [];
  let projBytes = 0;
  for (const name of fs.readdirSync(memDirAbs)) {
    const full = path.join(memDirAbs, name);
    if (!fs.statSync(full).isFile()) continue;
    const isDaily = dailyRe.test(name);
    if (!wanted.has(name) && !isDaily) continue;
    fs.copyFileSync(full, path.join(destDir, name));
    const kb = fs.statSync(full).size;
    projBytes += kb;
    if (isDaily) dailyFiles.push(name);
  }
  const backlogPath = path.join(destDir, agent.backlogFile);
  if (!wanted.has(agent.backlogFile) || !fs.existsSync(backlogPath)) {
    console.error(`警告：${p.id} 缺少 ${agent.backlogFile}，快照中该项目清单将为空`);
  }
  // 构建期抓真实 commit 详情：清单文本（已复制到产物，与展示同源）+ 真实代码根
  snapshotDetailSources.push({
    pid: p.id,
    backlogText: fs.existsSync(backlogPath) ? fs.readFileSync(backlogPath, 'utf8') : '',
    projectRoot: expandHome(p.projectRoot),
    detailEnabled: p.detailEnabled !== false
  });
  totalBytes += projBytes;
  dailyFiles.sort().reverse();
  snapshotProjects.push({
    id: p.id, name: p.name,
    projectRoot: '~/projects/' + p.id, // 脱敏：真实绝对路径不出快照
    memoryRoot: memRootRel, agent: p.agent, dailyFiles,
    // 「查看改造详情」开关透传：关闭后快照内嵌数据不含该项目真实 diff（分享场景防暴露）
    detailEnabled: p.detailEnabled !== false
  });
  console.log(`${p.id}（${p.agent}）：${dailyFiles.length + [...wanted].filter(n => fs.existsSync(path.join(destDir, n))).length} 个文件，${(projBytes / 1024).toFixed(1)}KB`);
}

// 快照配置：与 demo/config.json 同构（demo.js 通用解析），派发命令由 demo.js 强制清空
fs.writeFileSync(path.join(demoRoot, 'config.json'), JSON.stringify({
  port: 8788,
  syncToMemory: cfg.syncToMemory !== false,
  autoCalibrate: cfg.autoCalibrate !== false,
  autoTask: cfg.autoTask !== false,
  agents: cfg.agents,
  projects: snapshotProjects
}, null, 2), 'utf8');

// 构建期预抓取真实 commit 详情（快照离线展示真实 diff）：按 pid::hash 建索引，
// siblings 的关联 hash 也一并抓取，供前端切换「关联提交」时查真实内容。
const snapshotDetails = {};
let detailCount = 0, detailMiss = 0;
for (const src of snapshotDetailSources) {
  // 关闭「查看改造详情」的项目：不抓取、不内嵌任何真实 diff（分享快照防暴露）
  if (!src.detailEnabled) {
    console.log(`${src.pid}：已关闭「查看改造详情」，跳过真实 diff 抓取`);
    continue;
  }
  const items = hashesOf(src.backlogText);
  const seen = new Set();
  for (const it of items) {
    if (seen.has(it.hash)) continue;
    seen.add(it.hash);
    const d = fetchOne(it.hash, it.id, src.projectRoot, cfg);
    if (!d) { detailMiss++; continue; }
    snapshotDetails[src.pid + '::' + it.hash] = d;
    detailCount++;
    // 关联提交 hash（可能是 40 位全 hash）也抓一份，前端切换时用全 hash 请求
    for (const s of (d.siblings || [])) {
      const sh = String(s.hash || '').toLowerCase();
      if (!sh || seen.has(sh)) continue;
      seen.add(sh);
      const sd = fetchOne(sh, it.id, src.projectRoot, cfg);
      if (sd) { snapshotDetails[src.pid + '::' + sh] = sd; detailCount++; }
    }
  }
}
console.log(`真实 commit 详情预抓取：${detailCount} 条命中，${detailMiss} 条查无（降级演示 diff）。`);

finalize(OUT, 'window.__DEMO__=true;window.__DEMO_SNAPSHOT__=true', snapshotDetails);
console.log(`快照共 ${snapshotProjects.length} 个项目、${(totalBytes / 1024).toFixed(1)}KB，构建于 ${new Date().toLocaleString('zh-CN', { hour12: false })}。`);
console.log('双击 build-snapshot/index.html 直接打开；产物含真实项目内容，部署公开渠道前请先评估隐私。');
