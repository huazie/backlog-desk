'use strict';

// 稽核功能回归（#72~#86 配套测试，覆盖原「提取函数 node 级临时验证 + CDP 手测」不入库的缺口）。
// A 篇：纯函数——public/app.js 是浏览器脚本（顶层引用 window/document），无法整体 require；
//       按名提取字典 const 与顶层 function（花括号配平截取，目标函数内无未配平花括号），
//       锁定留痕字典、徽标判定、矛盾检测、滞后/矛盾自动修的文本变换行为。
// B 篇：服务端 /api/verify-commits——临时目录现建真实 git 仓 + bare 远端，
//       覆盖 exists/pushed 判定、伪造 hash、大小写归一、#N 引用映射、force 清缓存、跨仓识别。
// 运行：node tests/audit-check.js（需服务已在运行；npm test 由 run.js 编排并注入 PORT/BACKLOG_HOME）

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT) || 8787;
const TMP = path.join(os.tmpdir(), `pbw-audit-${process.pid}`);
const REPO = path.join(TMP, 'repo');          // p1：本项目代码根（git 仓 + bare 远端）
const ORIGIN = path.join(TMP, 'origin.git');  // p1 的远端（bare）
const OTHER = path.join(TMP, 'other', 'repo2'); // p2：跨仓探测目标（放在 other/ 下避免被同级仓扫描抢先命中）
const NOGIT = path.join(TMP, 'nogit');        // p3：非 git 目录 → usable:false
const H = 'a1b2c3d'; // 纯函数用例的假 hash（7 位十六进制，符合锚格式）

/* ---------- 纯函数提取 ---------- */
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
function grabConst(name) {
  const m = APP.match(new RegExp('^const ' + name + ' = .*$', 'm'));
  if (!m) throw new Error('提取失败：const ' + name);
  return m[0];
}
function grabFn(name) {
  const start = APP.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('提取失败：function ' + name);
  let depth = 0, end = -1;
  for (let i = APP.indexOf('{', start); i < APP.length; i++) {
    if (APP[i] === '{') depth++;
    else if (APP[i] === '}') { depth--; if (!depth) { end = i; break; } }
  }
  if (end < 0) throw new Error('花括号不配平：' + name + '（若函数引入含未配平花括号的字符串/正则需改提取器）');
  return APP.slice(start, end + 1);
}
const FNS = ['commitBadge', 'noteContradiction', 'lagFixNote', 'contradictFixNote',
  'auditEnabledFor', 'auditIntervalSec', 'auditVal', 'auditOf'];
const SANDBOX = [
  grabConst('CLAIM_RE'), grabConst('NEG_TEST'), grabConst('NEG_RE'),
  grabConst('AUDIT_INTERVAL_DEF'), grabConst('AUDIT_MAP_TTL'),
  'const S = { config: {}, audit: { map: {} } };',
  FNS.map(grabFn).join('\n'),
].join('\n');
const api = new Function(SANDBOX +
  '\nreturn { commitBadge, noteContradiction, lagFixNote, contradictFixNote, auditEnabledFor, auditIntervalSec, auditVal, auditOf,' +
  ' setConfig: c => { S.config = c; }, setAudit: (h, v) => { S.audit.map[h] = v; } };')();

/* ---------- 用例登记 ---------- */
const checks = [];
function ok(name, cond) {
  checks.push([name, !!cond]);
  console.log((cond ? '  PASS  ' : '  FAIL  ') + name + (cond ? '' : '  << 期望不满足'));
}
function eq(name, actual, want) {
  const good = actual === want;
  checks.push([name, good]);
  console.log((good ? '  PASS  ' : '  FAIL  ') + name + (good ? '' : `  << 实际 ${JSON.stringify(actual)} ≠ 期望 ${JSON.stringify(want)}`));
}

/* ---------- A 篇：纯函数 ---------- */
(function pure() {
  console.log('--- A 篇：app.js 纯函数（字典/徽标/矛盾/自动修） ---');
  const badge = (note, status = 'done') => api.commitBadge({ note, status });
  const contra = note => api.noteContradiction({ note });

  // commitBadge：唯一锚格式与 80 字窗口
  eq('commitBadge：done 无锚出未提交徽标', badge('说明文字')[0], 'uncommitted');
  eq('commitBadge：todo 无锚不出徽标', badge('说明文字', 'todo'), '');
  eq('commitBadge：锚+已推送出 pushed 并带 hash', badge(`commit ${H} 已推送`)[3], H);
  eq('commitBadge：todo 有锚同样出徽标（#72）', badge(`commit ${H} 已推送`, 'todo')[0], 'pushed');
  eq('commitBadge：窗口外的已推送不影响判定',
    badge(`commit ${H} 已提交（本地）${'0'.repeat(90)}，已推送`)[0], 'committed');
  eq('commitBadge：裸 hash 不认', badge(`${H} 已推送`)[0], 'uncommitted');
  eq('commitBadge：元文本 commit+hash 紧凑写法不误判', badge('留痕格式约定 commit+hash（示例）')[0], 'uncommitted');
  eq('commitBadge：hash 大小写不敏感', badge('commit A1B2C3D 已推送')[0], 'pushed');

  // noteContradiction：互斥组判矛盾、相容/递进组放行
  eq('noteContradiction：已推送+待推送（含 push 短语）判矛盾',
    contra(`commit ${H} 已推送 待推送（均未 push）`), '已推送与未推送/待推送并存');
  eq('noteContradiction：已推送+未推送判矛盾',
    contra(`commit ${H} 已推送 未推送`), '已推送与未推送/待推送并存');
  eq('noteContradiction：已推送+未提交判矛盾（命中第一互斥组，NEG_TEST 含未提交）',
    contra(`commit ${H} 已推送 未提交`), '已推送与未推送/待推送并存');
  eq('noteContradiction：已提交+未提交判矛盾',
    contra(`commit ${H} 已提交 未提交`), '已提交与未提交并存');
  eq('noteContradiction：已提交+待推送为递进不算矛盾', contra(`commit ${H} 已提交 待推送`), null);
  eq('noteContradiction：已提交+已推送相容不算矛盾', contra(`commit ${H} 已提交 已推送`), null);
  eq('noteContradiction：单表述不矛盾', contra(`commit ${H} 已推送`), null);
  eq('noteContradiction：窗口外残留不算矛盾',
    contra(`commit ${H} 已推送。${'0'.repeat(85)}待推送`), null);
  eq('noteContradiction：无锚不出结论', contra('没有 commit 锚的说明'), null);

  // lagFixNote：否定词优先、已提交次之、补写兜底
  eq('lagFixNote：已提交原位换已推送', api.lagFixNote(`commit ${H} 已提交（dev）`, H), `commit ${H} 已推送（dev）`);
  eq('lagFixNote：未提交原位换已推送（#79）', api.lagFixNote(`commit ${H} 未提交`, H), `commit ${H} 已推送`);
  eq('lagFixNote：未推送原位换已推送（#80）', api.lagFixNote(`commit ${H} 未推送`, H), `commit ${H} 已推送`);
  eq('lagFixNote：待推送原位换已推送（#85）', api.lagFixNote(`commit ${H} 待推送`, H), `commit ${H} 已推送`);
  eq('lagFixNote：否定词优先于已提交，push 短语保同缀（#86）',
    api.lagFixNote(`commit ${H} 已提交，均未 push`, H), `commit ${H} 已提交，均已推送`);
  eq('lagFixNote：还没 push 换已推送', api.lagFixNote(`commit ${H} 还没 push`, H), `commit ${H} 已推送`);
  eq('lagFixNote：尚未 push 换已推送', api.lagFixNote(`commit ${H} 尚未 push`, H), `commit ${H} 已推送`);
  eq('lagFixNote：没有推送换已推送', api.lagFixNote(`commit ${H} 没有推送`, H), `commit ${H} 已推送`);
  eq('lagFixNote：多否定词取更靠近 hash 的一个',
    api.lagFixNote(`commit ${H} 未推送（dev 侧待推送）`, H), `commit ${H} 已推送（dev 侧待推送）`);
  eq('lagFixNote：已是已推送不动', api.lagFixNote(`commit ${H} 已推送`, H), null);
  eq('lagFixNote：无否定无已提交则补写', api.lagFixNote(`commit ${H}（dev）`, H), `commit ${H} 已推送（dev）`);
  eq('lagFixNote：hash 不匹配不动', api.lagFixNote(`commit ${H} 已提交`, 'zzz9999'), null);

  // contradictFixNote：删陈旧态词并修补标点，主表述必须幸存
  eq('contradictFixNote：残留句清成单一主张（push 短语同缀替换）',
    api.contradictFixNote(`commit ${H} 已推送 待推送（均未 push）`, H), `commit ${H} 已推送（均已推送）`);
  eq('contradictFixNote：删词后句尾标点收口',
    api.contradictFixNote(`commit ${H} 已推送、未推送`, H), `commit ${H} 已推送`);
  eq('contradictFixNote：括号内悬空逗号修补',
    api.contradictFixNote(`commit ${H} 已推送（dev，待推送）`, H), `commit ${H} 已推送（dev）`);
  eq('contradictFixNote：空括号整体去掉',
    api.contradictFixNote(`commit ${H} 已推送（待推送）`, H), `commit ${H} 已推送`);
  eq('contradictFixNote：删词后相邻重复主张合一',
    api.contradictFixNote(`commit ${H} 未推送 已推送`, H), `commit ${H} 已推送`);
  eq('contradictFixNote：纯待推送无主表述不动（归 #77 滞后回填）',
    api.contradictFixNote(`commit ${H} 待推送`, H), null);
  eq('contradictFixNote：主表述被清空时不满足幸存门不动',
    api.contradictFixNote(`commit ${H} 未提交（已推送）`, H), null);
  eq('contradictFixNote：无锚不动', api.contradictFixNote('没有 commit 锚', H), null);

  // auditEnabledFor / auditIntervalSec：#84 开关与周期边界
  api.setConfig({});
  eq('auditEnabledFor：默认开', api.auditEnabledFor({}), true);
  eq('auditEnabledFor：项目级显式关', api.auditEnabledFor({ autoAudit: false }), false);
  eq('auditEnabledFor：项目级覆盖全局关', (api.setConfig({ autoAudit: false }), api.auditEnabledFor({ autoAudit: true })), true);
  eq('auditEnabledFor：全局关兜底', (api.setConfig({ autoAudit: false }), api.auditEnabledFor({})), false);
  api.setConfig({});
  const iv = n => { api.setConfig({ auditIntervalSec: n }); return api.auditIntervalSec(); };
  eq('auditIntervalSec：30 可取', iv(30), 30);
  eq('auditIntervalSec：600 为上限', iv(600), 600);
  eq('auditIntervalSec：700 收到 600', iv(700), 600);
  eq('auditIntervalSec：低于 30 回默认 60', iv(10), 60);
  eq('auditIntervalSec：小数四舍五入', iv(45.7), 46);
  eq('auditIntervalSec：缺省/非法回默认', (api.setConfig({}), api.auditIntervalSec()), 60);

  // auditOf：四类事实结论（#72~#76）
  const now = Date.now();
  const setAudit = (h, v) => api.setAudit(h, { at: now, ...v });
  setAudit(H, { usable: true, exists: false });
  eq('auditOf：查无此对象出 invalid', api.auditOf(H, badge(`commit ${H} 已推送`)), 'invalid');
  setAudit(H, { usable: true, exists: false, cross: 'pbw-audit-other' });
  eq('auditOf：跨仓标注转中性 cross', api.auditOf(H, badge(`commit ${H} 已推送`)), 'cross');
  setAudit(H, { usable: true, exists: true, pushed: true });
  eq('auditOf：事实已推送而徽标已提交出 lag', api.auditOf(H, badge(`commit ${H} 已提交`)), 'lag');
  setAudit(H, { usable: true, exists: true, pushed: false });
  eq('auditOf：事实未推送而徽标已推送出 claim', api.auditOf(H, badge(`commit ${H} 已推送`)), 'claim');
  eq('auditOf：表述与事实一致为 null', api.auditOf(H, badge(`commit ${H} 已提交`)), null);
  setAudit(H, { usable: false, exists: false, pushed: false });
  eq('auditOf：不可用时宁沉默', api.auditOf(H, badge(`commit ${H} 已推送`)), null);
})();

/* ---------- B 篇：服务端 /api/verify-commits ---------- */
function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} 失败：${(r.stderr || r.stdout || '').slice(0, 300)}`);
  return (r.stdout || '').trim();
}
function req(method, url, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({
      host: '127.0.0.1', port: PORT, path: url, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
    }, res => {
      let s = '';
      res.on('data', c => s += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(s) }); }
        catch (_) { reject(new Error(`非 JSON 响应 ${method} ${url}: ${res.statusCode} ${s.slice(0, 200)}`)); }
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
function cleanupDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

(async () => {
  const st0 = (await req('GET', '/api/state')).data;
  const originalConfig = st0.config;
  try {
    if (!/^\d+\.\d+/.test(git(['--version']).replace(/^git version /, ''))) throw new Error('git 版本解析失败');
    // 现建 git 仓：A（已推送基线）→ bare 远端 → push；B/C/D 依次本地提交（初版全部未推送）
    fs.mkdirSync(REPO, { recursive: true });
    fs.mkdirSync(path.join(OTHER, 'repo2'), { recursive: true });
    fs.mkdirSync(NOGIT, { recursive: true });
    ['mem1', 'mem2', 'mem3'].forEach(m => fs.mkdirSync(path.join(TMP, m), { recursive: true }));
    git(['-c', 'init.defaultBranch=main', 'init', REPO]);
    git(['config', 'user.email', 'audit-test@example.com'], REPO);
    git(['config', 'user.name', 'audit-test'], REPO);
    fs.writeFileSync(path.join(REPO, 'a.txt'), 'A\n');
    git(['add', 'a.txt'], REPO);
    git(['commit', '-m', '基线提交'], REPO);
    const hashA = git(['rev-parse', 'HEAD'], REPO);
    git(['clone', '--bare', '--quiet', REPO, ORIGIN]);
    git(['remote', 'add', 'origin', ORIGIN], REPO);
    git(['push', '--quiet', 'origin', 'main'], REPO);
    fs.writeFileSync(path.join(REPO, 'a.txt'), 'B\n');
    git(['add', 'a.txt'], REPO);
    git(['commit', '-m', '本地未推送提交'], REPO);
    const hashB = git(['rev-parse', 'HEAD'], REPO);
    git(['commit', '--allow-empty', '-m', '稽核滞后样例（#5）'], REPO);
    const hashC = git(['rev-parse', 'HEAD'], REPO);
    git(['commit', '--allow-empty', '-m', '本地引用样例（#9）'], REPO);
    const hashD = git(['rev-parse', 'HEAD'], REPO);
    // #90 关联提交分级：仅正文提及（#77）的提交 → secondary（用独立编号避免污染 #73 的 refs 映射断言）
    git(['commit', '--allow-empty', '-m', '正文引用样例', '-m', '随（#77）的补充说明，标题不声明归属'], REPO);
    const hashE = git(['rev-parse', 'HEAD'], REPO);
    // 跨仓目标仓（独立父目录，不会被同级仓扫描抢先）
    git(['-c', 'init.defaultBranch=main', 'init', OTHER]);
    git(['config', 'user.email', 'audit-test@example.com'], OTHER);
    git(['config', 'user.name', 'audit-test'], OTHER);
    fs.writeFileSync(path.join(OTHER, 'x.txt'), 'X\n');
    git(['add', 'x.txt'], OTHER);
    git(['commit', '-m', '其他仓提交'], OTHER);
    const hashX = git(['rev-parse', 'HEAD'], OTHER);

    const v = async (pid, hashes, force) =>
      (await req('POST', `/api/verify-commits/${pid}`, { hashes, ...(force ? { force: true } : {}) })).data;
    const putConfig = async () => {
      const r = await req('PUT', '/api/config', { config: {
        ...JSON.parse(JSON.stringify(originalConfig)),
        projects: [
          { id: 'pbw-audit-test', name: '稽核测试', projectRoot: REPO, memoryRoot: path.join(TMP, 'mem1'), agent: 'workbuddy' },
          { id: 'pbw-audit-other', name: '跨仓目标', projectRoot: OTHER, memoryRoot: path.join(TMP, 'mem2'), agent: 'workbuddy' },
          { id: 'pbw-audit-nogit', name: '非 git', projectRoot: NOGIT, memoryRoot: path.join(TMP, 'mem3'), agent: 'workbuddy' }
        ]
      } });
      if (r.status !== 200) throw new Error('注册测试项目失败：' + r.data.error);
    };

    console.log('--- B 篇：/api/verify-commits（真实 git 仓 + bare 远端） ---');
    await putConfig();

    let r = await v('pbw-audit-test', [hashA]);
    const ra = r.results[hashA] || {};
    ok('verify：已推送 hash 判 usable+exists+pushed', ra.usable === true && ra.exists === true && ra.pushed === true);
    ok('verify：结果键为小写 hash', !(r.results[hashA.toUpperCase()]) && !!r.results[hashA]);

    r = await v('pbw-audit-test', [hashB]);
    const rb = r.results[hashB] || {};
    ok('verify：本地未推送判 exists 且非 pushed', rb.usable === true && rb.exists === true && rb.pushed === false);

    r = await v('pbw-audit-test', ['deadbeef']);
    const rd = r.results.deadbeef || {};
    ok('verify：伪造 hash 判 exists:false（留痕失实）', rd.usable === true && rd.exists === false && rd.pushed === false);
    ok('verify：非法 hash 输入不入结果', !r.results['zzz!!!']);

    r = await v('pbw-audit-nogit', [hashA]);
    ok('verify：非 git 目录判 usable:false（宁沉默）', (r.results[hashA] || {}).usable === false);

    r = await v('pbw-audit-test', [hashX]);
    ok('verify：跨仓 hash 标注 cross 为目标项目 id（#76）',
      (r.results[hashX] || {}).cross === 'pbw-audit-other');

    r = await v('pbw-audit-test', []);
    ok('verify：远端仅基线时无 #N 引用映射', !r.refs || (!r.refs['5'] && !r.refs['9']));

    git(['push', '--quiet', 'origin', 'main'], REPO); // B/C/D 一起进远端（含 hashB 的 pushed 变化）

    r = await v('pbw-audit-test', [hashB]);
    eq('verify：30s TTL 内缓存命中（push 后不带 force 仍旧结论）', (r.results[hashB] || {}).pushed, false);

    r = await v('pbw-audit-test', [hashB], true);
    eq('verify：force 清缓存后重测为已推送（#82）', (r.results[hashB] || {}).pushed, true);

    r = await v('pbw-audit-test', [], true);
    eq('verify：force 后 #N 引用映射含远端引用（#73）', r.refs && r.refs['5'] === hashC && r.refs['9'] === hashD, true);

    // ---- #90 改造详情：/api/commit-detail（只读 git show，复用上方三仓） ----
    console.log('\n--- B 篇：/api/commit-detail（改造详情抽屉数据源） ---');
    const d = async (pid, h, n) => (await req('GET', `/api/commit-detail/${pid}?hash=${encodeURIComponent(h)}&n=${n || ''}`)).data;

    r = await d('pbw-audit-test', hashA);
    eq('detail：meta 主题与 40 位全 hash', r.ok && r.meta.subject === '基线提交' && /^[0-9a-f]{40}$/.test(r.meta.hash), true);
    eq('detail：文件统计与 patch 内容', (r.files || []).some(f => f.path === 'a.txt') && /diff --git/.test(r.patch || ''), true);
    eq('detail：非跨仓提交 cross 为空', r.cross === null && (r.siblings || []).length === 0, true);

    r = await d('pbw-audit-test', hashA, 5);
    eq('detail：siblings 含（#5）引用提交', (r.siblings || []).some(s => s.hash === hashC) && (r.siblings || [])[0].hash === hashC, true);
    eq('detail：siblings 分级——标题匹配为主要', (r.siblings || []).find(s => s.hash === hashC).level === 'primary', true);
    r = await d('pbw-audit-test', hashA, 77);
    eq('detail：siblings 分级——仅正文提及为次要', (r.siblings || []).some(s => s.hash === hashE && s.level === 'secondary'), true);
    r = await d('pbw-audit-test', hashA, 9);
    eq('detail：siblings 含（#9）引用提交', (r.siblings || []).some(s => s.hash === hashD), true);
    eq('detail：无引用编号时 siblings 为空', (await d('pbw-audit-test', hashA, 42)).siblings.length === 0, true);

    r = await d('pbw-audit-test', 'ffffffffffffffffffffffffffffffffffffffff');
    eq('detail：查无此 commit 返回 ok:false', r.ok === false && /不存在/.test(r.error || ''), true);
    r = await d('pbw-audit-nogit', 'ffffffffffffffffffffffffffffffffffffffff');
    eq('detail：非 git 目录查无返回错误说明（跨仓探测同口径）', r.ok === false, true);
    r = await d('pbw-audit-test', hashX.slice(0, 8));
    eq('detail：跨仓 hash 自动到关联仓找齐并标注 cross', r.ok && r.cross === 'pbw-audit-other' && r.meta.subject === '其他仓提交', true);
    r = await d('pbw-audit-test', 'ZZZ!!');
    eq('detail：非法 hash 400 拒绝', r.ok === false, true);

    // 多文件 + 中文路径：quotePath=false 下 numstat 路径与 patch diff --git 头一致（前端按文件切片依赖）
    fs.writeFileSync(path.join(REPO, '中文说明.md'), '文档\n');
    fs.appendFileSync(path.join(REPO, 'a.txt'), 'A2\n');
    git(['add', '.'], REPO);
    git(['commit', '-m', '多文件提交'], REPO);
    const hashMulti = git(['rev-parse', 'HEAD'], REPO);
    r = await d('pbw-audit-test', hashMulti);
    eq('detail：多文件提交 files 数为 2', (r.files || []).length === 2, true);
    eq('detail：中文路径 numstat 原样输出（quotePath=false）', (r.files || []).some(f => f.path === '中文说明.md'), true);
    const patchHeaders = String(r.patch || '').match(/^diff --git a\/(.*) b\/(.*)$/gm) || [];
    eq('detail：patch 含两个 diff 分节且中文路径未转义', patchHeaders.length === 2 && /b\/中文说明\.md$/.test(patchHeaders.join('\n')), true);

    // 项目级「查看改造详情」开关：关闭后接口拒绝（防绕过 UI 直调），开启恢复
    const closedCfg = {
      ...JSON.parse(JSON.stringify(originalConfig)),
      projects: [
        { id: 'pbw-audit-test', name: '稽核测试', projectRoot: REPO, memoryRoot: path.join(TMP, 'mem1'), agent: 'workbuddy', detailEnabled: false },
        { id: 'pbw-audit-other', name: '跨仓目标', projectRoot: OTHER, memoryRoot: path.join(TMP, 'mem2'), agent: 'workbuddy' },
        { id: 'pbw-audit-nogit', name: '非 git', projectRoot: NOGIT, memoryRoot: path.join(TMP, 'mem3'), agent: 'workbuddy' }
      ]
    };
    await req('PUT', '/api/config', { config: closedCfg });
    r = await d('pbw-audit-test', hashA);
    eq('detail：项目关闭开关后接口拒绝', r.ok === false && /关闭/.test(r.error || ''), true);
    await putConfig(); // 恢复（开关默认开）
    r = await d('pbw-audit-test', hashA);
    eq('detail：开关恢复后详情可得', r.ok === true, true);

    console.log(`\n结果：${checks.filter(c => c[1]).length}/${checks.length} 通过`);
    if (checks.some(c => !c[1])) process.exitCode = 1;
  } catch (e) {
    console.error('验收异常：' + e.stack);
    process.exitCode = 1;
  } finally {
    try { await req('PUT', '/api/config', { config: originalConfig }); } catch (_) { /* run.js 收尾兜底 */ }
    cleanupDir(TMP);
    console.log('清理：配置已恢复、临时 git 仓与 fixture 已删除');
  }
})().catch(e => {
  console.error('验收异常：' + e.stack);
  process.exitCode = 1;
});
