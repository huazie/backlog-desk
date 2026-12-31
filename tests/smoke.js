'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const net = require('net');

const PORT = Number(process.env.PORT) || 8787;
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.resolve(__dirname, '..');
let DATA = process.env.BACKLOG_HOME ? path.resolve(process.env.BACKLOG_HOME) : null;
let BAK_DIR = null;
let HISTORY = null;
// 真实服务的 dataDir 未必是仓库根（默认落用户目录 ~/.backlog-desk）：优先 BACKLOG_HOME，
// 否则从 /api/state 动态获取（服务端已暴露 dataDir 字段），避免验收读到错位的历史与备份
const resolveDataDir = dir => {
  if (!dir) return;
  DATA = dir;
  BAK_DIR = path.join(dir, 'backups', 'hexo-theme-diversity');
  HISTORY = path.join(dir, 'history.jsonl');
};

const results = [];
let originalConfig = null;
let hexoMem = null;
let fleaMem = null;
let originalHistory = null;
let historyCaptured = false;
let originalBacklog = null; // { file, text }：验收前 hexo 清单快照
let bakBefore = [];
let backupsCaptured = false;
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

async function req(p, method = 'GET', body) {
  const r = await fetch(BASE + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, data: await r.json() };
}

function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' | ' + detail : ''}`);
}

function restoreHistory() {
  if (!historyCaptured || !HISTORY) return; // 未取到快照时不能删真实 history
  try {
    if (originalHistory === null) {
      if (fs.existsSync(HISTORY)) fs.unlinkSync(HISTORY);
    } else {
      fs.writeFileSync(HISTORY, originalHistory, 'utf8');
    }
  } catch (e) {
    console.error(`清理失败：history.jsonl 未能还原（${e.message}）`);
  }
}

// 验收异常时也必须还原真实清单；写回时 autoWatch 仍关闭，避免被 watcher 当作 Agent 外部改动
function restoreBacklog() {
  if (!originalBacklog) return;
  try {
    if (fs.readFileSync(originalBacklog.file, 'utf8') !== originalBacklog.text) {
      fs.writeFileSync(originalBacklog.file, originalBacklog.text, 'utf8');
      console.log('清理：改造清单.md 已按验收前快照还原');
    }
  } catch (e) {
    console.error(`清理失败：${originalBacklog.file} 未能还原（${e.message}），请从写前备份恢复`);
  }
}

function cleanupBackups() {
  if (!backupsCaptured || !BAK_DIR || !fs.existsSync(BAK_DIR)) return; // 未取到基线时不能删真实备份
  try {
    for (const n of fs.readdirSync(BAK_DIR)) {
      if (!bakBefore.includes(n)) fs.unlinkSync(path.join(BAK_DIR, n));
    }
  } catch (e) {
    console.error(`清理失败：写前备份未能清理（${e.message}）`);
  }
}

// 正常结束与异常中断走同一套清理：先还原清单（此时 quiet 配置生效），再还原 history / 备份 / 配置
async function cleanup() {
  restoreBacklog();
  restoreHistory();
  cleanupBackups();
  if (originalConfig) {
    try { await req('/api/config', 'PUT', { config: originalConfig }); } catch (_) { /* 已尽力恢复 */ }
  }
}

async function mtimeOf(id) {
  const r = await req('/api/state');
  return r.data.projects.find(p => p.id === id).mtime;
}

(async () => {
  // 回归期间临时关闭记忆同步与任务卡生成，避免验收数据写入真实 MEMORY.md / 日志 / history。
  const st0 = (await req('/api/state')).data;
  originalConfig = st0.config;
  resolveDataDir(st0.dataDir || path.join(os.homedir(), '.backlog-desk')); // 锚定服务端运行态目录（旧版服务未暴露 dataDir 时按默认目录兜底）
  // 夹具记忆目录按各项目自己的 agent 适配器解析（agentOf 同语义：memoryDir 可为空串=memoryRoot 即记忆根）
  const memDirOf = (cfg, p) => path.join(p.memoryRoot, cfg.agents[p.agent].memoryDir || '');
  hexoMem = memDirOf(originalConfig, originalConfig.projects.find(p => p.id === 'hexo-theme-diversity'));
  fleaMem = memDirOf(originalConfig, originalConfig.projects.find(p => p.id === 'flea-framework'));
  originalHistory = HISTORY && fs.existsSync(HISTORY) ? fs.readFileSync(HISTORY, 'utf8') : null;
  historyCaptured = true;
  const quiet = JSON.parse(JSON.stringify(originalConfig));
  quiet.syncToMemory = false;
  quiet.autoTask = false;
  quiet.autoWatch = false; // 清单还原写盘时不要被 watcher 当成 Agent 外部改动
  await req('/api/config', 'PUT', { config: quiet });

  const watch = [
    path.join(hexoMem, 'MEMORY.md'), path.join(hexoMem, '2026-11-07.md'), path.join(hexoMem, '2026-11-08.md'),
    path.join(fleaMem, 'MEMORY.md'), path.join(fleaMem, '2026-11-07.md'), path.join(fleaMem, '2026-11-08.md')
  ];
  const snap = Object.fromEntries(watch.map(f => [f, sha(f)]));
  const backlogFile = path.join(hexoMem, '改造清单.md');
  const before = fs.readFileSync(backlogFile, 'utf8');
  originalBacklog = { file: backlogFile, text: before };
  bakBefore = fs.existsSync(BAK_DIR) ? fs.readdirSync(BAK_DIR) : [];
  backupsCaptured = true;

  let r = await req('/api/state');
  const hexo = r.data.projects.find(p => p.id === 'hexo-theme-diversity');
  const flea = r.data.projects.find(p => p.id === 'flea-framework');
  // 条数动态基线：真实清单随改造推进不断增长，硬编码条数必然漂移；增删用相对断言（TC-015 逐字节还原兜底）
  const baselineHexo = hexo.items.length;
  const baselineFlea = flea.items.length;
  check('TC-001 状态接口与两项目清单解析',
    r.status === 200 && baselineHexo > 0 && baselineFlea > 0,
    `hexo ${baselineHexo} 条 / flea ${baselineFlea} 条（动态基线）`);
  check('TC-002 代码根与记忆根分离生效',
    hexo.backlogPath.startsWith(hexoMem) && !hexo.backlogPath.replace(/\\/g, '/').includes('themes/diversity'),
    hexo.backlogPath);
  check('TC-003 两项目路径健康检查通过',
    Object.values(hexo.health).every(Boolean) && Object.values(flea.health).every(Boolean));
  check('TC-004 被推翻/已移除项保留决策留痕',
    hexo.items.find(i => i.id === '2')?.status === 'removed' &&
    flea.items.find(i => i.id === '2')?.status === 'removed');

  r = await req('/api/memory/hexo-theme-diversity');
  check('TC-005 读取 Agent 记忆（长期笔记 + 日志）',
    r.status === 200 && r.data.contextFiles.some(f => f.name === 'MEMORY.md') && r.data.dailyLogs.length >= 2,
    `${r.data.dailyLogs.length} 个日志文件`);

  const html = await fetch(BASE + '/').then(x => x.text());
  check('TC-006 看板页面可访问', html.includes('改造清单台'));

  let mt = await mtimeOf('hexo-theme-diversity');
  r = await req('/api/items/hexo-theme-diversity', 'POST',
    { title: '【自动化验收】临时条目', priority: 'P1', note: 'smoke test', expectedMtime: mt });
  const newId = r.data.items?.at(-1)?.id;
  check('TC-007 新增改造项', r.status === 200 && r.data.items.length === baselineHexo + 1, '新 id=' + newId);

  mt = await mtimeOf('hexo-theme-diversity');
  r = await req(`/api/items/hexo-theme-diversity/${newId}`, 'PATCH',
    { priority: 'P0', status: 'doing', expectedMtime: mt });
  const edited = r.data.items.find(i => i.id === newId);
  check('TC-008 修改优先级与状态',
    r.status === 200 && edited.priority === 'P0' && edited.status === 'doing');

  const disk = fs.readFileSync(backlogFile, 'utf8');
  check('TC-009 变更即时写回记忆文件',
    disk.includes('【自动化验收】临时条目') && disk.includes(`| ${newId} | P0 | doing |`));
  check('TC-010 标记区块外的手写备注保留',
    disk.includes('## 抽取说明（工作台不改动此区块）'));
  check('TC-011 写前备份在工作台目录、不污染记忆目录',
    fs.existsSync(BAK_DIR) &&
    fs.readdirSync(BAK_DIR).some(n => !bakBefore.includes(n)) && // 备份滚动上限 30：满员时新备份会滚删最旧文件、总数不增，故以「出现本次新增备份」为准
    !fs.existsSync(backlogFile + '.bak'));

  r = await req(`/api/items/hexo-theme-diversity/${newId}`, 'PATCH',
    { note: 'should fail', expectedMtime: 1 });
  check('TC-012 外部改动冲突检测（409 拒绝覆盖）',
    r.status === 409 && /已被外部修改/.test(r.data.error || ''), r.data.error);

  mt = await mtimeOf('hexo-theme-diversity');
  r = await req(`/api/items/hexo-theme-diversity/${newId}`, 'DELETE', { expectedMtime: mt });
  check('TC-013 删除默认为软删除 removed',
    r.status === 200 && r.data.items.find(i => i.id === newId).status === 'removed');

  mt = await mtimeOf('hexo-theme-diversity');
  r = await req(`/api/items/hexo-theme-diversity/${newId}`, 'DELETE', { hard: true, expectedMtime: mt });
  check('TC-014 彻底删除后条数还原', r.status === 200 && r.data.items.length === baselineHexo);

  const after = fs.readFileSync(backlogFile, 'utf8');
  check('TC-015 清单文件逐字节无损还原', after === before, `${Buffer.byteLength(after)} bytes`);
  check('TC-016 验收期间原始记忆零改动（同步已临时关闭）',
    watch.every(f => sha(f) === snap[f]));

  const cfg = (await req('/api/state')).data.config;
  // 夹具项目（projects[0]=hexo）实际启用的适配器：下方夹具耦合用例随之变动，不再硬编码 workbuddy
  const fixAgent = cfg.projects[0].agent || 'workbuddy';
  const badCfg = JSON.parse(JSON.stringify(cfg));
  // 跨平台绝对路径：POSIX / win32 下 isAbsolute 均为 true，避免 CI 在 Ubuntu 上误判
  badCfg.agents[fixAgent].memoryDir = path.resolve(process.cwd(), '..', 'outside');
  r = await req('/api/config', 'PUT', { config: badCfg });
  check('TC-017 Agent 绝对路径越界被拒绝',
    r.status === 400 && /相对路径/.test(r.data.error || ''), r.data.error);
  check('TC-018 非法配置未落盘',
    (await req('/api/state')).data.config.agents[fixAgent].memoryDir === cfg.agents[fixAgent].memoryDir);
  const winCfg = JSON.parse(JSON.stringify(cfg));
  winCfg.agents[fixAgent].memoryDir = 'C:/Windows/Memory';
  r = await req('/api/config', 'PUT', { config: winCfg });
  check('TC-019 Windows 盘符绝对路径在任意平台均被拒绝',
    r.status === 400 && /相对路径/.test(r.data.error || ''), r.data.error);

  const noCmd = JSON.parse(JSON.stringify(cfg));
  noCmd.agents[fixAgent].dispatchCommand = ''; // 显式清空，保证「未配置派发命令」前置成立（不依赖真实配置）
  noCmd.projects[0].autoDispatch = true;
  r = await req('/api/config', 'PUT', { config: noCmd });
  check('TC-020 autoDispatch 开启但适配器未配置 dispatchCommand 被拒绝',
    r.status === 400 && /autoDispatch/.test(r.data.error || ''), r.data.error);
  const badCmd = JSON.parse(JSON.stringify(cfg));
  badCmd.agents[fixAgent].dispatchCommand = 'codebuddy -p {{PROJECT_ROOT}}';
  r = await req('/api/config', 'PUT', { config: badCmd });
  check('TC-021 dispatchCommand 缺少 {{PROMPT_FILE}} 占位符被拒绝',
    r.status === 400 && /PROMPT_FILE/.test(r.data.error || ''), r.data.error);
  const okCmd = JSON.parse(JSON.stringify(cfg));
  okCmd.agents[fixAgent].dispatchCommand = 'codebuddy --prompt-file {{PROMPT_FILE}} --cd {{PROJECT_ROOT}}';
  okCmd.projects[0].autoDispatch = true;
  r = await req('/api/config', 'PUT', { config: okCmd });
  check('TC-022 合法派发命令与项目级 autoDispatch 保存成功并归一化为布尔',
    r.status === 200 && r.data.config.projects[0].autoDispatch === true);
  check('TC-023 autoDispatch 配置落盘生效',
    (await req('/api/state')).data.config.projects[0].autoDispatch === true);
  await req('/api/config', 'PUT', { config: cfg }); // 还原配置，避免影响后续用例

  // ---- bdesk skill 安装 / 更新 / 卸载（CLI 级，临时 --dir 不碰真实技能目录） ----
  const cli = path.join(ROOT, 'bin', 'cli.js');
  const tmpSkills = fs.mkdtempSync(path.join(os.tmpdir(), 'bdesk-skill-test-'));
  try {
    const run = a => spawnSync(process.execPath, [cli, 'skill', '--dir', tmpSkills, ...a], { encoding: 'utf8' });
    const installed = path.join(tmpSkills, 'bdesk-collab', 'SKILL.md');
    let p = run([]);
    check('TC-024 skill 安装到指定目录且无占位符残留',
      p.status === 0 && fs.existsSync(installed) && !/\{\{[A-Z_]+\}\}/.test(fs.readFileSync(installed, 'utf8')),
      (p.stderr || '').trim());
    p = run([]);
    check('TC-025 重复安装默认不覆盖',
      p.status === 0 && /未覆盖/.test(p.stdout), (p.stdout || p.stderr || '').trim());
    p = run(['--force']);
    check('TC-026 --force 覆盖更新成功',
      p.status === 0 && fs.existsSync(installed), (p.stderr || '').trim());
    p = run(['--uninstall']);
    check('TC-027 --uninstall 卸载并移除 bdesk-collab 目录',
      p.status === 0 && !fs.existsSync(path.dirname(installed)), (p.stdout || p.stderr || '').trim());
    p = run(['--uninstall']);
    check('TC-028 重复卸载提示未安装',
      p.status === 0 && /未安装/.test(p.stdout), (p.stdout || '').trim());

    // TC-035 多 agent 适配器（#18）：各适配器 skill 安装落点、占位符清零、{{AGENT}} 注入；
    // claude/codex/qoder/codearts/dsh 无固定项目内记忆路径（claude/codex 记忆在用户级 ~/.claude|~/.codex 下，#30/#31；
    // qoder 记忆在用户级 ~/.qoder/projects/<项目key>/memory/，#65；codearts 记忆在用户级 ~/.codeartsdoer/memory/<项目key>/，#88；
    // dsh 随记忆插件），注入 memoryHint 说明文本而非路径
    const multiAgents = [
      ['claude', '.claude', '~/.claude/projects/'],
      ['codex', '.codex', '~/.codex/memories/'],
      ['trae', '.trae-cn', '.trae-cn/memory/projects'],
      ['qoder', '.qoder', '~/.qoder/projects/'],
      ['codearts', '.codeartsdoer', '~/.codeartsdoer/memory/'],
      ['dsh', '.dsh', null]
    ];
    const multi = multiAgents.map(([a, dir, mem]) => {
      const d = path.join(tmpSkills, 'multi-', a);
      const p2 = spawnSync(process.execPath, [cli, 'skill', '--agent', a, '--dir', d], { encoding: 'utf8' });
      const f = path.join(d, 'bdesk-collab', 'SKILL.md');
      const t2 = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
      const memOk = mem ? t2.includes(mem) : t2.includes('因插件而异');
      return { a, ok: p2.status === 0 && !!t2 && !/\{\{[A-Z_]+\}\}/.test(t2) && t2.includes(`（${a}）`) && memOk,
        err: (p2.stderr || '').trim() };
    });
    check('TC-035 多 agent skill 安装落点与占位符注入（claude/codex/trae/qoder/codearts/dsh）',
      multi.every(m => m.ok), multi.filter(m => !m.ok).map(m => `${m.a}: ${m.err}`).join('；'));

    // TC-043~046 bdesk skill --all（#105）：批量安装 / 卸载全部已声明 skillDir 的适配器；
    // --all 下 --dir 作为父目录，逐 agent 落 <DIR>/<skillDir>/skills/bdesk-collab/
    {
      const allRoot = path.join(tmpSkills, 'all');
      const runAll = a => spawnSync(process.execPath, [cli, 'skill', '--all', '--dir', allRoot, ...a], { encoding: 'utf8' });
      const fileOf = (a, dir) => path.join(allRoot, dir, 'skills', 'bdesk-collab', 'SKILL.md');
      let p = runAll([]);
      const allOk = multiAgents.map(([a, dir]) => {
        const f = fileOf(a, dir);
        const t = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
        return p.status === 0 && !!t && !/\{\{[A-Z_]+\}\}/.test(t) && t.includes(`（${a}）`);
      });
      check('TC-043 skill --all 批量安装全部已声明 skillDir 的适配器（逐 agent 落点与占位符注入）',
        allOk.every(Boolean) && /批量安装完成/.test(p.stdout),
        allOk.every(Boolean) ? (p.stdout.split(/\r?\n/).find(l => /批量安装完成/.test(l)) || '') : '存在未安装或占位符残留');

      p = spawnSync(process.execPath, [cli, 'skill', '--all', '--agent', 'workbuddy', '--dir', allRoot], { encoding: 'utf8' });
      check('TC-044 skill --all 与 --agent 互斥',
        p.status === 1 && /不能同时使用/.test(p.stderr), (p.stderr || p.stdout || '').trim());

      const probe = fileOf('workbuddy', '.workbuddy');
      fs.writeFileSync(probe, 'KEEP-ME', 'utf8');
      p = runAll([]);
      const kept = fs.readFileSync(probe, 'utf8') === 'KEEP-ME';
      const skipOk = p.status === 0 && /未覆盖/.test(p.stdout) && /批量安装完成：已安装 0 个/.test(p.stdout) && kept;
      p = runAll(['--force']);
      const forcedTxt = fs.readFileSync(probe, 'utf8');
      const forceOk = p.status === 0 && !/KEEP-ME/.test(forcedTxt) && !/\{\{[A-Z_]+\}\}/.test(forcedTxt) && forcedTxt.includes('（workbuddy）');
      check('TC-045 skill --all 重复安装默认跳过、--force 覆盖更新',
        skipOk && forceOk, (p.stdout || p.stderr || '').trim());

      p = runAll(['--uninstall']);
      const gone = multiAgents.every(([a, dir]) => !fs.existsSync(path.dirname(fileOf(a, dir))));
      check('TC-046 skill --all --uninstall 批量卸载全部适配器 skill',
        p.status === 0 && gone && /批量卸载完成/.test(p.stdout), (p.stdout || p.stderr || '').trim());

      p = spawnSync(process.execPath, [cli, 'skill', '-all', '--dir', allRoot], { encoding: 'utf8' });
      check('TC-047 skill 单横线误写 -all 报错且不按默认 workbuddy 误装',
        p.status === 1 && /未知选项：-all/.test(p.stderr) && /--all/.test(p.stderr) && !fs.existsSync(fileOf('workbuddy', '.workbuddy')),
        (p.stderr || p.stdout || '').trim());
    }
  } finally {
    fs.rmSync(tmpSkills, { recursive: true, force: true });
  }

  // ---- bdesk stop（#104）：start 落 PID 文件，stop 按 PID 文件或监听端口停止 ----
  {
    const { spawn } = require('child_process');
    const freePort = () => new Promise(res => {
      const s = net.createServer();
      s.once('error', () => res(0));
      s.once('listening', () => { const p = s.address().port; s.close(() => res(p)); });
      s.listen(0, '127.0.0.1');
    });
    const exited = c => c.exitCode !== null || c.signalCode !== null;
    const waitSrv = async (port, child, home) => {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        if (exited(child)) throw new Error('stop 验证服务提前退出');
        try {
          const r = await fetch(`http://127.0.0.1:${port}/api/state`);
          const d = await r.json();
          if (r.ok && d.dataDir && path.resolve(d.dataDir) === path.resolve(home)) return;
        } catch (_) { /* 未就绪 */ }
        await new Promise(res => setTimeout(res, 100));
      }
      throw new Error('stop 验证服务 8s 内未就绪');
    };
    const waitExit = async (child, ms = 5000) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline && !exited(child)) await new Promise(res => setTimeout(res, 100));
      return exited(child);
    };
    // 不能用 spawnSync：它会阻塞父进程事件循环，POSIX 下已退出的服务子进程无法被及时 wait 掉，
    // 会残留在 zombie 状态让 stop 误判仍在运行
    const runCli = args => new Promise(resolve => {
      const c = spawn(process.execPath, [cli, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      c.stdout.on('data', d => { stdout += d; });
      c.stderr.on('data', d => { stderr += d; });
      c.once('close', status => resolve({ status, stdout, stderr }));
    });
    const stopHome = fs.mkdtempSync(path.join(os.tmpdir(), 'bdesk-stop-'));
    let child = null;
    try {
      const port = await freePort();
      const pidFile = path.join(stopHome, 'bdesk.pid');
      child = spawn(process.execPath, [cli, 'start', '--data-dir', stopHome, '--port', String(port)], { stdio: 'ignore' });
      await waitSrv(port, child, stopHome);
      const info = fs.existsSync(pidFile) ? JSON.parse(fs.readFileSync(pidFile, 'utf8')) : null;
      check('TC-039 start 在数据目录写入 bdesk.pid',
        !!info && info.pid === child.pid && info.port === port,
        info ? JSON.stringify(info) : '缺少 bdesk.pid');

      let p = await runCli(['stop', '--data-dir', stopHome]);
      const stopped = await waitExit(child);
      check('TC-040 bdesk stop 按 PID 文件停止并清理 PID 文件',
        p.status === 0 && /已停止 bdesk/.test(p.stdout) && stopped && !fs.existsSync(pidFile),
        (p.stdout || p.stderr || '').trim());

      p = await runCli(['stop', '--data-dir', stopHome]);
      check('TC-041 未运行时 stop 提示未在运行且不误停其他实例',
        p.status === 0 && /未在运行/.test(p.stdout), (p.stdout || p.stderr || '').trim());

      // 模拟无 PID 文件的旧实例：按 --port 查监听进程停止
      child = spawn(process.execPath, [cli, 'start', '--data-dir', stopHome, '--port', String(port)], { stdio: 'ignore' });
      await waitSrv(port, child, stopHome);
      fs.rmSync(pidFile, { force: true });
      p = await runCli(['stop', '--port', String(port), '--data-dir', stopHome]);
      const stoppedByPort = await waitExit(child);
      check('TC-042 bdesk stop --port 按监听端口定位并停止',
        p.status === 0 && /已停止 bdesk/.test(p.stdout) && stoppedByPort,
        (p.stdout || p.stderr || '').trim());
    } finally {
      if (child && !exited(child)) child.kill();
      fs.rmSync(stopHome, { recursive: true, force: true });
    }
  }

  // ---- 任务卡派发引擎（#9）：自动派发 / 失败回退 / 超时强杀 / 单飞排队 ----
  // 用 node -e 充当跨平台假 Agent CLI；argv[1] = {{PROMPT_FILE}} 展开后的临时 prompt 文件路径
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const stateTasks = async () => (await req('/api/state')).data.tasks;
  // 派发是异步 spawn 且 dispatched 卡会离开 pending 列表：直接读 history.jsonl 取该条目最新任务卡
  function readCard(itemId) {
    if (!HISTORY || !fs.existsSync(HISTORY)) return null;
    let card = null;
    for (const line of fs.readFileSync(HISTORY, 'utf8').split(/\r?\n/).filter(Boolean)) {
      try {
        const e = JSON.parse(line);
        if (e.task && String(e.task.itemId) === String(itemId)) card = e;
      } catch (_) { /* 忽略脏行 */ }
    }
    return card;
  }
  async function pollCard(itemId, pred, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const card = readCard(itemId);
      if (card && pred(card)) return card;
      await wait(250);
    }
    return readCard(itemId);
  }
  const DISP_PROJECT = 'hexo-theme-diversity';
  const LOG_DIR = path.join(DATA, 'dispatch-logs');
  async function addDispatchItem(title) {
    const mt = await mtimeOf(DISP_PROJECT);
    const r = await req(`/api/items/${DISP_PROJECT}`, 'POST', { title, priority: 'P2', expectedMtime: mt });
    return { r, itemId: r.data.items[r.data.items.length - 1].id, mtime: r.data.mtime };
  }
  async function removeDispatchItem(itemId) {
    const mt = await mtimeOf(DISP_PROJECT);
    await req(`/api/items/${DISP_PROJECT}/${itemId}`, 'DELETE', { hard: true, expectedMtime: mt });
  }
  async function runDispatchCase(name, cmd, timeoutMs, pred, checkFn) {
    const dcfg = JSON.parse(JSON.stringify(cfg));
    dcfg.agents[fixAgent].dispatchCommand = cmd;
    dcfg.dispatchTimeout = timeoutMs;
    dcfg.autoTask = true; dcfg.autoWatch = false; dcfg.syncToMemory = false;
    dcfg.projects[0].autoDispatch = true;
    await req('/api/config', 'PUT', { config: dcfg });
    const { r, itemId } = await addDispatchItem(`派发回归 ${name}`);
    check(`${name} 新增条目生成任务卡并自动派发`,
      r.status === 200 && r.data.task === true, JSON.stringify(r.data.error || ''));
    const card = await pollCard(itemId, pred);
    check(`${name} 派发终态符合预期`, !!card && checkFn(card),
      JSON.stringify({ dispatchState: card && card.dispatchState, dispatchError: card && card.dispatchError }));
    await removeDispatchItem(itemId);
  }

  try {
    await runDispatchCase('TC-029', 'node -e "require(\'fs\').accessSync(process.argv[1])" {{PROMPT_FILE}}',
      null, c => c.status === 'dispatched' || c.dispatchState === 'dispatched',
      c => c.status === 'dispatched' && c.dispatchState === 'dispatched' && c.exitCode === 0 &&
        fs.existsSync(path.join(LOG_DIR, `${c.id}.log`)));
    await runDispatchCase('TC-030', 'node -e "process.exit(2)" {{PROMPT_FILE}}',
      null, c => c.status === 'pending' && c.dispatchState === 'failed',
      c => c.status === 'pending' && c.dispatchState === 'failed' && c.exitCode === 2 &&
        /可重试/.test(c.dispatchError || ''));
    await runDispatchCase('TC-031', 'node -e "setTimeout(function(){process.exit(0)}, 5000)" {{PROMPT_FILE}}',
      800, c => c.status === 'pending' && c.dispatchState === 'failed',
      c => c.status === 'pending' && c.dispatchState === 'failed' && /超时/.test(c.dispatchError || ''));

    // 单飞排队：长任务占住项目派发通道时，第二张卡进入队列顺序执行
    const qcfg = JSON.parse(JSON.stringify(cfg));
    qcfg.agents[fixAgent].dispatchCommand = 'node -e "setTimeout(function(){process.exit(0)}, 3000)" {{PROMPT_FILE}}';
    qcfg.autoTask = true; qcfg.autoWatch = false; qcfg.syncToMemory = false;
    qcfg.projects[0].autoDispatch = true;
    await req('/api/config', 'PUT', { config: qcfg });
    const a = await addDispatchItem('派发回归 TC-032-A');
    await pollCard(a.itemId, c => c.dispatchState === 'dispatching');
    const b = await addDispatchItem('派发回归 TC-032-B');
    const bCard0 = (await stateTasks()).find(t => t.task.itemId === b.itemId);
    // queued = 排队等待；dispatching = 首张完成后已接力派发（机器空闲时 3s 假任务窗口内即可转入）。
    // 两者都证明 B 未与 A 并发执行，顺序派发语义成立；并发终局由 TC-033 验证
    check('TC-032 第二张卡在首张派发中时进入队列',
      a.r.status === 200 && b.r.status === 200 && bCard0 &&
      (bCard0.dispatchState === 'queued' || bCard0.dispatchState === 'dispatching'),
      JSON.stringify({ bState: bCard0 && bCard0.dispatchState }));
    // 轮询预算放宽到 30s：机器高负载时 node 启动 + 3s 假任务 + 队列接力可能超过默认 15s
    const bCard = await pollCard(b.itemId, c => c.status === 'dispatched', 30000);
    check('TC-033 排队卡在首张完成后顺序派发成功',
      !!bCard && bCard.status === 'dispatched' && bCard.dispatchState === 'dispatched',
      JSON.stringify({ dispatchState: bCard && bCard.dispatchState }));
    await removeDispatchItem(a.itemId);
    await removeDispatchItem(b.itemId);
    const stD = (await req('/api/state')).data.projects.find(p => p.id === DISP_PROJECT);
    check('TC-034 projectState 暴露派发能力字段（supported/auto）',
      stD?.dispatch?.supported === true && stD.dispatch.auto === true,
      JSON.stringify(stD?.dispatch));
  } finally {
    await req('/api/config', 'PUT', { config: cfg }); // 还原配置，不影响后续与清理
  }

  // TC-036/037 启动自动同步内置新增 Agent（#94）：历史用户的 config.json 是安装时的内置快照，
  // 新版本新增适配器后老配置没有。起独立实例（独立数据目录 + 老快照配置）验证启动补齐。
  {
    const { spawn } = require('child_process');
    const freePort = () => new Promise(res => {
      const s = net.createServer();
      s.once('error', () => res(0));
      s.once('listening', () => { const p = s.address().port; s.close(() => res(p)); });
      s.listen(0, '127.0.0.1');
    });
    const bootSyncSrv = async (home, port) => {
      const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'cli.js'), 'start', '--data-dir', home, '--port', String(port)], { stdio: 'ignore' });
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) throw new Error('同步验证服务提前退出');
        try { if ((await fetch(`http://127.0.0.1:${port}/api/state`)).ok) return child; } catch (_) { /* 未就绪 */ }
        await new Promise(res => setTimeout(res, 100));
      }
      child.kill();
      throw new Error('同步验证服务 8s 内未就绪');
    };
    const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'default.json'), 'utf8'));
    const syncHome = fs.mkdtempSync(path.join(os.tmpdir(), 'bdesk-agentsync-'));
    const syncCfgFile = path.join(syncHome, 'config.json');
    // 老用户快照：只带 workbuddy 且改过 label（验证只增不改），projects 为空
    fs.writeFileSync(syncCfgFile,
      JSON.stringify({ agents: { workbuddy: { ...base.agents.workbuddy, label: '我的WB' } }, projects: [] }, null, 2) + '\n');
    let child = null;
    try {
      const port1 = await freePort();
      child = await bootSyncSrv(syncHome, port1);
      const merged = JSON.parse(fs.readFileSync(syncCfgFile, 'utf8'));
      check('TC-036 启动自动补齐内置新增 Agent（只增不改）',
        Object.keys(base.agents).every(k => !!merged.agents[k]) &&
        merged.agents.workbuddy.label === '我的WB' && merged.projects.length === 0,
        '补齐后 agents=' + Object.keys(merged.agents).join(','));
      const afterFirst = fs.readFileSync(syncCfgFile, 'utf8');
      child.kill();
      const port2 = await freePort();
      child = await bootSyncSrv(syncHome, port2);
      check('TC-037 二次启动同步幂等（配置逐字节不变）', fs.readFileSync(syncCfgFile, 'utf8') === afterFirst);
    } finally {
      if (child) child.kill();
      fs.rmSync(syncHome, { recursive: true, force: true });
    }
  }

  const failed = results.filter(x => !x.ok).length;
  console.log(`\n结果：${results.length - failed}/${results.length} 通过`);
  await cleanup();
  process.exitCode = failed ? 1 : 0;
})().catch(async e => {
  console.error('测试异常：', e);
  await cleanup();
  process.exitCode = 1;
});
