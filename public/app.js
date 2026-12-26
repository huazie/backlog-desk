'use strict';

const $ = s => document.querySelector(s);
const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
const STATUSES = [['todo', '待办'], ['doing', '进行中'], ['done', '已完成'], ['removed', '已移除']];

const S = {
  config: null,
  projects: [],
  active: null,
  memory: null,
  tasks: [],
  track: null,
  // 多选筛选：空数组 = 全部（状态里的 'open' 仅待处理为伪状态，等价 todo+doing 复合选择）；
  // filter 为当前项目条目的引用（attachFilter 绑定），filters 按项目 id 分存（#48）
  filters: null,
  filter: { q: '', status: [], priority: [] },
  projQ: '' // 项目侧栏搜索词（#69）：空 = 全部；不持久化，收起搜索框即清空
};

let lastMtimes = '';
let boardDirty = false;
let es = null;

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

async function api(url, method = 'GET', body) {
  // 静态演示模式：demo.js 检测 ?demo=1 后挂载 __mockApi，全部请求走内存 mock（见 public/demo.js）
  if (window.__mockApi) return window.__mockApi(url, method, body);
  const r = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await r.json();
  if (!r.ok || data.ok === false) throw new Error(data.error || `请求失败 ${r.status}`);
  return data;
}

const activeProject = () => S.projects.find(p => p.id === S.active);
// 项目选择持久化 key：演示态独立，避免 demo 页的选择记忆与真实页互相覆盖（demo.js 先于本文件挂载 __mockApi）
const PROJ_KEY = window.__mockApi ? 'pbw-project-demo' : 'pbw-project';
// 筛选按项目独立（#48）：S.filters[projectId] 持有该项目筛选并落 localStorage（刷新恢复），
// S.filter 指向当前项目的条目；key 随演示态独立，与 PROJ_KEY 同策略
const FILTER_KEY = window.__mockApi ? 'pbw-filters-demo' : 'pbw-filters';
// PC 端面板收起记忆（#96/#97）：左项目侧栏 / 右记忆速览，key 随演示态独立（同 PROJ_KEY 策略）
const RAIL_KEY = window.__mockApi ? 'pbw-rail-demo' : 'pbw-rail';
const MEM_KEY = window.__mockApi ? 'pbw-mem-demo' : 'pbw-mem';
// 启动即恢复收起态：直接挂 .layout 类，≤760 手机版式由 CSS 媒体查询免疫，无需 JS 判断
const layoutEl = document.querySelector('.layout');
if (localStorage.getItem(RAIL_KEY) === '1') layoutEl.classList.add('rail-off');
if (localStorage.getItem(MEM_KEY) === '1') layoutEl.classList.add('mem-off');
const newFilter = () => ({ q: '', status: [], priority: [] });
const readFilters = () => {
  try { return JSON.parse(localStorage.getItem(FILTER_KEY)) || {}; } catch { return {}; }
};
const saveFilters = () => localStorage.setItem(FILTER_KEY, JSON.stringify(S.filters));
S.filters = readFilters();
// 绑定当前项目的筛选到 S.filter 并回填控件（切项目与页面恢复共用）
const attachFilter = () => {
  if (!S.filters[S.active]) S.filters[S.active] = newFilter();
  S.filter = S.filters[S.active];
  saveFilters();
  const q = $('#q');
  if (q.value !== S.filter.q) q.value = S.filter.q; // 同值不回写，避免打断输入光标
  $('#ms-priority')._sync?.();
  $('#ms-status')._sync?.();
};
const activeMtime = () => activeProject()?.mtime ?? null;
const activeUrl = () => '/api/items/' + encodeURIComponent(S.active);
const activeTasks = () => S.tasks.filter(t => t.project === S.active);

let toastTimer;
function toast(msg, kind = 'ok') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, 3400);
}

async function loadState(withMemory = true) {
  const d = await api('/api/state');
  S.config = d.config;
  S.projects = d.projects;
  S.tasks = d.tasks || [];
  S.track = d.track || null;
  lastMtimes = d.projects.map(p => `${p.id}:${p.mtime}`).join('|');
  // 记住上次选中的项目：刷新/重开页面后恢复；项目已不存在则回落第一个并清理记录
  const saved = localStorage.getItem(PROJ_KEY);
  if (!S.active && saved && S.projects.some(p => p.id === saved)) S.active = saved;
  if (!S.projects.some(p => p.id === S.active)) S.active = S.projects[0]?.id ?? null;
  if (S.active) localStorage.setItem(PROJ_KEY, S.active);
  else localStorage.removeItem(PROJ_KEY);
  attachFilter(); // 恢复/刷新后绑定当前项目的筛选并回填控件（#48）
  renderAll();
  scheduleAudit(); // 留痕稽核（页面自稽核）：渲染后异步比对 note 表述与 git 事实，矛盾处警示
  if (withMemory) await loadMemory();
}

async function loadMemory() {
  if (!S.active) { S.memory = null; $('#memory-body').innerHTML = ''; return; }
  try {
    S.memory = await api('/api/memory/' + encodeURIComponent(S.active));
  } catch (e) {
    S.memory = null;
    $('#memory-body').innerHTML = `<div class="muted">读取失败：${esc(e.message)}</div>`;
    return;
  }
  renderMemory();
}

async function commit(url, method, body, msg, mtime) {
  // mtime 缺省取当前选中项目；稽核回填（#77）等后台写可显式传入目标项目 mtime
  const payload = { ...body, expectedMtime: mtime !== undefined ? mtime : activeMtime() };
  try {
    const r = await api(url, method, payload);
    await loadState(false);
    await loadMemory();
    const s = r.sync;
    const taskTip = r.task ? (activeProject()?.dispatch?.auto ? ' · 已生成任务卡并自动派发' : ' · 已生成待派发任务卡') : '';
    if (s?.warning) toast(`${msg}，但记忆同步失败：${s.warning}`, 'err');
    else if (s?.enabled && s.files?.length) toast(`${msg} · 已同步${s.context ? '长期笔记 + ' : ''}当天日志${taskTip}`);
    else toast(msg + taskTip);
  } catch (e) {
    toast(e.message, 'err');
  }
}

function renderAll() {
  renderStats();
  renderProjects();
  renderBoard();
  renderTrackBar();
  renderTasks();
}

function renderStats() {
  const all = S.projects.flatMap(p => p.items);
  const open = all.filter(i => i.status !== 'done' && i.status !== 'removed');
  const parts = [
    `<span class="stat"><b>${S.projects.length}</b> 项目</span>`,
    `<span class="stat"><b>${open.length}</b> 待处理</span>`,
    ...PRIORITIES.map(p =>
      `<span class="stat pri-${p}"><b>${open.filter(i => i.priority === p).length}</b> ${p}</span>`)
  ];
  $('#stats').innerHTML = parts.join('');
}

function renderProjects() {
  // 侧栏搜索（#69）：按项目名 / 项目 id / agent（key 与显示名）任一子串过滤，不区分大小写
  const q = S.projQ.trim().toLowerCase();
  const list = q
    ? S.projects.filter(p => [p.name, p.id, p.agent, p.agentLabel]
      .some(v => String(v || '').toLowerCase().includes(q)))
    : S.projects;
  const emptyHint = S.projects.length
    ? '<div class="muted">无匹配项目</div>'
    : '<div class="muted">暂无项目，点「项目配置」开始</div>';
  $('#project-list').innerHTML = list.map(p => {
    const pending = p.items.filter(i => i.status === 'todo' || i.status === 'doing').length;
    // 目录三项（projectRoot/memoryRoot/memoryDir）任一不可达才是真路径异常；
    // 仅 backlogFile 缺席 = 清单尚未创建（首次添加改造项时生成），属正常新项目状态，不告警
    const bad = !p.health.projectRoot || !p.health.memoryRoot || !p.health.memoryDir;
    const noBacklog = !bad && !p.health.backlogFile;
    return `<div class="proj ${p.id === S.active ? 'active' : ''}" data-id="${esc(p.id)}" role="button">
      <span class="proj-name">${esc(p.name)}</span>
      <span class="proj-meta">${esc(p.agentLabel)} · <span class="nb">${p.items.length} 项</span> · <span class="nb">待处理 ${pending}</span></span>
      <span class="proj-path ${bad ? 'bad' : ''}">${bad ? '路径异常，请检查配置' : noBacklog ? '清单未创建（首次协作或添加改造项时生成）' : '记忆根可达'}</span>
      <button class="op op-audit${S.audit.busy[p.id] ? ' busy' : ''}" data-audit-project="${esc(p.id)}" title="${S.audit.busy[p.id] ? '稽核中…' : '手动稽核：清缓存重测 git 事实，立即出最新结论'}">⟳</button>
      <button class="op" data-edit-project="${esc(p.id)}" title="编辑项目">✎</button>
    </div>`;
  }).join('') || emptyHint;
}

// 提交状态图标：解析 note 中既有提交留痕文本（零清单格式变更，存量行自动生效）。
// 优先级 已推送 > 已提交 > 未提交；done 条目三态兜底（前两个未命中即未提交），非 done 不显示
// git 生命周期 SVG（currentColor 随三态配色）：实心圆+上箭头=已推送、环形节点=已提交、虚线空圈=未提交
// #86 留痕表述字典：CLAIM=推送完成表述（含「已 push」变体）；NEG=未完成表述——bare 三词 + 口语推送变体
// （还没/尚未/没有/没 推送）+ push 短语（未/待/还没/尚未/没有 push）。检测（#77 lag、#83 矛盾）与自动修
// （#77 原位替换、#85 删词）共用同一字典，扩词只改这里；NEG_RE 带 g 供 replace/exec，test 用 NEG_TEST
const CLAIM_RE = /已推送|已在远端|已\s*push/i;
const NEG_TEST = /未推送|待推送|未提交|(?:还没?|尚未|没有|没)\s*推送|(?:还没?|尚未|没有|没|未|待)\s*push/i;
const NEG_RE = /未推送|待推送|未提交|(?:还没?|尚未|没有|没)\s*推送|(?:还没?|尚未|没有|没|未|待)\s*push/gi;
const GIT_ICONS = {
  pushed: '<circle cx="8" cy="10" r="4.5" fill="currentColor"/><path d="M8 6.2V1.8M5.8 4 8 1.8 10.2 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  committed: '<circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="8" cy="8" r="1.8" fill="currentColor"/>',
  uncommitted: '<circle cx="8" cy="8" r="4.6" fill="none" stroke="currentColor" stroke-width="1.3" stroke-dasharray="2.2 2"/><circle cx="8" cy="8" r="1" fill="currentColor"/>',
  // #N 引用滞后（#73）：远端已有引用本条的提交而状态滞后——圆环内感叹号
  lag: '<circle cx="8" cy="8" r="4.6" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="7.4" y="4.8" width="1.2" height="4.2" rx="0.6" fill="currentColor"/><circle cx="8" cy="11" r="0.9" fill="currentColor"/>'
};
function commitBadge(it) {
  const n = it.note || '';
  // 唯一留痕锚：「commit + hash」约定格式（bare hash / 裸「已推送」字样一律不认，
  // 避免 note 元文本——如描述本功能的验收文案——被误判）
  const m = n.match(/\bcommit\s+([0-9a-f]{7,40})\b/i);
  // 有 commit 锚则任意状态均出徽标并参与稽核（#72 扩展：todo/doing 同样支持）；
  // 「未提交」徽标仅对 done 行有意义——todo/doing 无留痕是常态，出徽标是噪音
  if (!m) return it.status === 'done' ? ['uncommitted', '未提交', 'note 未记载 commit 留痕（约定格式：commit + hash），代码可能仍在工作区'] : '';
  // 「已推送」仅在 hash 之后的近邻窗口内认定，远处出现该字样不影响判定
  const after = n.slice(m.index + m[0].length, m.index + m[0].length + 80);
  // 第 4 元为留痕 hash，供展示层稽核（note 表述 vs git 事实，见 S.audit / runAudit）收集比对
  if (CLAIM_RE.test(after)) return ['pushed', '已推送', 'note 记载代码已推送远端', m[1]];
  return ['committed', '已提交', 'note 记载代码已 commit（本地）', m[1]];
}

// #83 词间矛盾检测：hash 后 80 字窗口内互斥状态词并存——「已推送 待推送（…均未 push）」这类
// 推送后更新留痕时只追加新表述、未清理旧文案的残留句。commitBadge 按最强表述定徽标，事实恰相符时
// 残留完全不可见（稽核只查表述 vs git 事实，不查句内自洽），此处补上句内矛盾这一维。纯文本检查，
// 不依赖 git 事实；与既有稽核结论并排展示不互斥。互斥组：推送态（已推送/已在远端）vs 未推送态（未推送/待推送）、
// 推送态 vs 未提交、提交态（已提交）vs 未提交；「已提交+已推送」「已提交+待推送」为递进/相容表述不算矛盾
function noteContradiction(it) {
  const s = String(it.note || '');
  const m = s.match(/\bcommit\s+([0-9a-f]{7,40})\b/i);
  if (!m) return null;
  const w = s.slice(m.index + m[0].length, m.index + m[0].length + 80);
  const push = CLAIM_RE.test(w), npush = NEG_TEST.test(w);
  if (push && npush) return '已推送与未推送/待推送并存';
  if (push && /未提交/.test(w)) return '已推送与未提交并存';
  if (/已提交/.test(w) && /未提交/.test(w)) return '已提交与未提交并存';
  return null;
}

/* ---------- 留痕稽核（页面自稽核）：note 表述与 git 事实比对 ---------- */
// 服务端 /api/verify-commits 判定 hash 是否真实存在、是否已在远端；
// note 表述与事实矛盾时徽标降级为警示（虚报 / 滞后）；滞后类事实单向确定（#77）自动回填「已推送」并落盘留痕，
// 虚报 / 失实 / 状态回退仅警示不代改（自动改反而掩盖问题）。demo / file:// 模式无 git 事实来源（__mockApi 不含该接口），稽核自动关闭。
S.audit = { map: {}, unusable: {}, refs: {}, busy: {} }; // map: hash→{at,usable,exists,pushed}；unusable: hash→失败时间戳（接口失败 / 非仓库），30s 后允许重试；refs: pid→{at,map}（#N→hash 引用映射，#73）；busy: pid→true 手动稽核进行中（⟳ 转圈加载，#82）
const AUDIT_RETRY_MS = 15 * 1000; // 探测失败（环境噪音坏窗口毫秒~秒级）后前端重试间隔：宁可持续沉默也不假阳性
const AUDIT_MAP_TTL = 60 * 1000; // 稽核结论前端时效，过期重查（自愈）：瞬时误判（如杀软短暂锁 loose object 致 batch-check 误报 missing）不得随页面存续永久显示
function auditVal(h) { const v = S.audit.map[h]; return v && Date.now() - v.at < AUDIT_MAP_TTL ? v : null; }
const AUDIT_REFS_TTL = 30 * 1000; // #N 引用映射前端缓存节奏：与服务端 30s TTL 对齐
const AUDIT_FIX_RETRY_MS = 60 * 1000; // 滞后回填失败（mtime 冲突 / 网络）后的重试间隔，防高频重写
const auditFixAt = {}; // pid#itemId → 上次回填尝试时间戳
// #84 自动稽核开关与周期：autoAudit 默认开（项目级同名字段可覆盖），auditIntervalSec 30~600 秒（默认 60）。
// 周期重测补盲区：页面静挂、磁盘无变化时原本只在加载/mtime 变化时稽核，结论 60s TTL 过期也不重查；
// 下限 30s 对齐服务端 verify 缓存节奏（更小只是白打接口拿缓存）。关闭后仅项目行 ⟳ 手动重测（forcePid 不受开关限制），
// 连带停 #77 滞后自动回填（它属于稽核链路，会写清单文件）
const AUDIT_INTERVAL_DEF = 60;
function auditEnabledFor(p) { return p && p.autoAudit !== undefined ? p.autoAudit !== false : S.config?.autoAudit !== false; }
// 「查看改造详情」项目级开关：默认开（配置经服务端 validateConfig 归一化为布尔）；
// 关闭后徽标降级为纯图标、点击入口消失，快照构建也不内嵌该项目真实 diff（分享防暴露）
function detailEnabledFor(p) { return !p || p.detailEnabled !== false; }
function auditIntervalSec() { const v = Number(S.config?.auditIntervalSec); return Number.isFinite(v) && v >= 30 ? Math.min(600, Math.round(v)) : AUDIT_INTERVAL_DEF; }
let auditLoopTimer = null;
function setupAuditLoop() {
  clearInterval(auditLoopTimer);
  if (window.__mockApi) return; // demo / file:// 模式无 git 事实源，稽核本就关闭
  auditLoopTimer = setInterval(() => runAudit(), auditIntervalSec() * 1000);
}
let auditTimer = null;
function scheduleAudit() {
  clearTimeout(auditTimer);
  auditTimer = setTimeout(runAudit, 400);
}
async function runAudit(forcePid) { // #82：传 pid 时服务端按 force 清缓存重测（手动稽核），其余走 30s 缓存
  if (window.__mockApi) return;
  const byProject = new Map(); // projectId → Set(hash)：hash 属于哪个项目仓库由清单所在项目决定；空集合 = 仅取 #N 引用映射（#73）
  const hashItems = new Map(); // projectId → Map(hash → [item,...])：滞后回填（#77）需由 hash 定位行
  const now = Date.now();
  for (const p of S.projects) {
    if (!auditEnabledFor(p) && forcePid !== p.id) continue; // #84 自动稽核关闭的项目跳过；手动 ⟳（forcePid）不受开关限制
    for (const it of p.items) {
      const b = commitBadge(it);
      const h = b && b[3] && b[3].toLowerCase();
      if (!h) continue;
      if (!hashItems.has(p.id)) hashItems.set(p.id, new Map());
      const m = hashItems.get(p.id);
      if (!m.has(h)) m.set(h, []);
      m.get(h).push(it);
      if (!auditVal(h) && !(S.audit.unusable[h] && now - S.audit.unusable[h] < AUDIT_RETRY_MS)) {
        if (!byProject.has(p.id)) byProject.set(p.id, new Set());
        byProject.get(p.id).add(h);
      }
    }
    // #N 引用映射整项目级获取（#73），与锚稽核共用同一接口；TTL 内不重复拉
    const rc = S.audit.refs[p.id];
    if (p.items.length && !(rc && now - rc.at < AUDIT_REFS_TTL) && !byProject.has(p.id)) {
      byProject.set(p.id, new Set());
    }
  }
  if (!byProject.size) return;
  let changed = false;
  for (const [pid, hs] of byProject) {
    try {
      const r = await api(`/api/verify-commits/${encodeURIComponent(pid)}`, 'POST', { hashes: [...hs], ...(forcePid === pid ? { force: true } : {}) });
      for (const [h, v] of Object.entries(r.results || {})) {
        S.audit.map[h] = { at: Date.now(), ...v };
        if (v && v.usable === false) S.audit.unusable[h] = Date.now(); // 非仓库等永久不可用情形标记，超时偶发失败下次自动重试
        changed = true;
      }
      if (r.refs) {
        if (JSON.stringify((S.audit.refs[pid] || {}).map) !== JSON.stringify(r.refs)) changed = true;
        S.audit.refs[pid] = { at: Date.now(), map: r.refs };
      }
      if (await auditLagFix(pid, r.results, hashItems.get(pid))) changed = true;
      if (await auditContradictFix(pid, r.results, hashItems.get(pid))) changed = true; // #85 矛盾清理：事实已推送时删窗口内陈旧态词
    } catch (_) { for (const h of hs) S.audit.unusable[h] = Date.now(); }
  }
  if (changed) renderBoard();
}

// #82 手动稽核统计口径：返回行级稽核警示种类（null=一致），与渲染处判定（auditOf / refLag / #78 regressed）一致；
// 渲染处判定若调整须同步此处，避免按钮摘要与图标不符
function auditWarnOf(it, p) {
  const b = commitBadge(it);
  const a = b && b[3] ? auditOf(b[3], b) : null;
  if (a && a !== 'cross') return a; // lag / claim / invalid
  const refLag = it.status !== 'done' && it.status !== 'removed'
    ? ((S.audit.refs[p.id] || {}).map || {})[String(it.id)] : null;
  if (refLag) return 'reflag';
  const regressed = !refLag && it.status !== 'done' && it.status !== 'removed'
    && b && b[0] === 'pushed'
    && (() => { const v = auditVal(String(b[3]).toLowerCase()); return !!(v && v.usable && v.exists && v.pushed); })();
  if (regressed) return 'regressed';
  // #83 词间矛盾：事实类警示优先（更严重），纯文本矛盾兜底——事实相符的残留句也要计数
  return b && b[3] && noteContradiction(it) ? 'contradict' : null;
}

// #82 手动稽核（项目行 ⟳ 按钮）：清前端结论缓存 + 服务端 force 清缓存重测该项目——
// 运行中出现差异（另一端 push / 远端重写 / note 改动）不等 60s/30s TTL 立即出最新结论；完成后 toast 摘要
async function forceAudit(pid) {
  const p = S.projects.find(x => x.id === pid);
  if (!p || S.audit.busy[pid]) return; // 进行中防重复触发
  S.audit.busy[pid] = true;
  renderProjects(); // ⟳ 立即进入转圈加载态（点击零反馈 → 有明确的进行中信号）；按钮在侧栏，由 renderProjects 渲染
  try {
    for (const it of p.items) {
      const b = commitBadge(it);
      const h = b && b[3] && String(b[3]).toLowerCase();
      if (h) { delete S.audit.map[h]; delete S.audit.unusable[h]; }
    }
    delete S.audit.refs[pid];
    await runAudit(pid); // map/refs 已清 → 全部重查；结论写入后 changed=true 自动渲染；forcePid 让服务端同步清缓存重测
    const N = { lag: '滞后', claim: '虚报', invalid: '失实', reflag: '引用滞后', regressed: '状态回退', contradict: '词间矛盾' };
    const kinds = {};
    let bad = 0;
    for (const it of p.items) {
      const w = auditWarnOf(it, p);
      if (w) { bad++; kinds[N[w]] = (kinds[N[w]] || 0) + 1; }
    }
    toast(bad
      ? `手动稽核完成：${bad} 处警示（${Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join('、')}）`
      : '手动稽核完成：全部一致', bad ? 'err' : undefined);
  } finally {
    delete S.audit.busy[pid];
    renderProjects(); // 恢复 ⟳ 常态（结论渲染由 runAudit 的 changed 负责，此处仅复位侧栏按钮）
  }
}

// #77 滞后回填表述（与编辑入口回填同语义）：hash 后 80 字内已是推送表述则不动（非滞后）；
// 窗口内否定表述原位改「已推送」；无否定与滞后表述则在 commit hash 后补写「 已推送」
function lagFixNote(note, h) {
  const s = String(note || '');
  const m = s.match(new RegExp('\\bcommit\\s+' + h + '\\b', 'i'));
  if (!m) return null;
  const start = m.index + m[0].length;
  const after = s.slice(start, start + 80);
  if (CLAIM_RE.test(after)) return null;
  // 「未提交/未推送/待推送」及口语变体（还没/尚未/没有推送、未/待/还没 push）否定表述失实（#79/#80/#86）：
  // 事实已推送时原位替换为「已推送」，走补写会产出「未提交 已推送」矛盾文案；优先于「已提交」——
  // 否定词是主动失实，已提交仅滞后但为真，替换否定词后句子仍自洽（如「均未 push」→「均已推送」）；
  // 多个否定词并存取更靠近 hash 的一个（最近表述才是操作者留的）
  let best = null, mm;
  NEG_RE.lastIndex = 0;
  while ((mm = NEG_RE.exec(after)) !== null) {
    if (!best || mm.index < best.index) best = mm;
    if (mm.index === NEG_RE.lastIndex) NEG_RE.lastIndex++;
  }
  if (best) return s.slice(0, start + best.index) + '已推送' + s.slice(start + best.index + best[0].length);
  const ci = after.indexOf('已提交');
  if (ci >= 0) { const i = start + ci; return s.slice(0, i) + '已推送' + s.slice(i + 3); }
  return s.slice(0, start) + ' 已推送' + s.slice(start);
}

// #77 稽核滞后半自动修：事实已推送而留痕未写「已推送」（'lag'，唯一事实单向确定的异常类）→
// 自动回填后 PATCH 落盘（服务端按 src=audit-lag 写专属日志留痕）；虚报 / 失实 / 回退仍只警示不代改。
// 用户正在编辑清单时本轮跳过，避免覆盖输入；回填失败（mtime 冲突 / 网络）60s 后下轮稽核重试
async function auditLagFix(pid, results, hmap) {
  if (!hmap || !results) return false;
  const ae = document.activeElement;
  if (ae && ae.closest && ae.closest('#items-body')) return false;
  let fixedAny = false;
  for (const [h, v] of Object.entries(results)) {
    if (!v || v.usable === false || !v.exists || !v.pushed) continue;
    for (const it of (hmap.get(h) || [])) {
      const fk = pid + '#' + it.id;
      if (auditFixAt[fk] && Date.now() - auditFixAt[fk] < AUDIT_FIX_RETRY_MS) continue;
      const b = commitBadge(it);
      if (!b || b[0] !== 'committed' || it.status === 'removed') continue;
      const note = lagFixNote(it.note, h);
      if (note == null || note === it.note) continue;
      auditFixAt[fk] = Date.now();
      const pj = S.projects.find(x => x.id === pid);
      await commit(`/api/items/${encodeURIComponent(pid)}/${encodeURIComponent(it.id)}`, 'PATCH',
        { note, src: 'audit-lag', srcHash: h },
        `稽核回填：#${it.id} 事实已在远端，说明补写「已推送」（${h}）`, pj ? pj.mtime : null);
      it.note = note;
      fixedAny = true;
    }
  }
  return fixedAny;
}
// #85 矛盾清理文本变换：仅删与「已推送」互斥的陈旧态词（未推送/待推送/未提交），绝不删已推送/已在远端做降级
// （降级属虚报类，事实可能刚变，仍走人判）。删词后修补悬空标点/空括号/重复空白/句尾标点；
// 变换后自校验：矛盾判定须清零且徽标仍为已推送/已提交（主表述幸存），否则放弃不动
function contradictFixNote(note, h) {
  const s = String(note || '');
  const m = s.match(new RegExp('\\bcommit\\s+' + h + '\\b', 'i'));
  if (!m) return null;
  const start = m.index + m[0].length;
  const seg = s.slice(start, start + 80);
  const cut = seg
    .replace(/(?:还没?|尚未|没有|没|未|待)\s*push/gi, '已推送') // push 短语原位换「已推送」保同缀：「均未 push」→「均已推送」
    .replace(/未推送|待推送|未提交|(?:还没?|尚未|没有|没)\s*推送/gi, ''); // bare 否定词与口语推送变体删除
  if (cut === seg) return null;
  const patched = cut
    .replace(/[，,；;、]\s*(?=[）)])/g, '') // 闭括号前悬空标点：「（dev，）」→「（dev）」
    .replace(/（\s*(?:已推送|已在远端)\s*）|\(\s*(?:已推送|已在远端)\s*\)/g, '') // push 短语换出后只剩主张的括号整体去掉
    .replace(/[（(]\s*[）)]/g, '')         // 删词后空括号整体去掉
    .replace(/\s+(?=[（(])/g, '')          // 全角括号前多余空格
    .replace(/\s{2,}/g, ' ')
    .replace(/(已在远端|已推送)(\s*[，,、；;]?\s*(?:已在远端|已推送))+/g, '$1'); // 相邻重复主张合一
  const out = (s.slice(0, start) + patched + s.slice(start + 80)).replace(/\s*[，,；;、]+\s*$/, '');
  if (out === s) return null;
  if (noteContradiction({ note: out })) return null; // 仍有矛盾（如窗口外还有残留）→ 不动，留人判
  const b = commitBadge({ note: out, status: 'done' });
  if (!b || b[0] !== 'pushed') return null; // 主表述（已推送）必须幸存；纯「待推送」无主表述的行归 #77 滞后回填原位替换
  return out;
}

// #85 稽核矛盾半自动修：#83 词间矛盾警示的自动收口——仅当本轮稽核实测 hash 已推送（exists+pushed，
// 唯一事实兜底方向）且 note 窗口含互斥态词时删陈旧词落盘；与 #77 滞后回填互补（后者只管「已提交」徽标行，
// 窗口已有「已推送」即早退），独立重试键避免互相挤占 60s 节奏。用户编辑中跳过；PATCH src=audit-contradict
async function auditContradictFix(pid, results, hmap) {
  if (!hmap || !results) return false;
  const ae = document.activeElement;
  if (ae && ae.closest && ae.closest('#items-body')) return false;
  let fixedAny = false;
  for (const [h, v] of Object.entries(results)) {
    if (!v || v.usable === false || !v.exists || !v.pushed) continue;
    for (const it of (hmap.get(h) || [])) {
      const fk = pid + '#' + it.id + ':contra';
      if (auditFixAt[fk] && Date.now() - auditFixAt[fk] < AUDIT_FIX_RETRY_MS) continue;
      if (!noteContradiction(it)) continue;
      const note = contradictFixNote(it.note, h);
      if (note == null || note === it.note) continue;
      auditFixAt[fk] = Date.now();
      const pj = S.projects.find(x => x.id === pid);
      await commit(`/api/items/${encodeURIComponent(pid)}/${encodeURIComponent(it.id)}`, 'PATCH',
        { note, src: 'audit-contradict', srcHash: h },
        `稽核矛盾清理：#${it.id} 事实已推送，删窗口内陈旧态词（${h}）`, pj ? pj.mtime : null);
      it.note = note;
      fixedAny = true;
    }
  }
  return fixedAny;
}

// 稽核结论：null=一致（或不可稽核/未返回）；'lag'=事实已推送而留痕未写已推送；
// 'claim'=留痕称已推送而事实未推送；'invalid'=留痕 hash 在仓库中查无此对象（抄错或失实，#74）；
// 'cross'=hash 属于其他项目仓库的提交（留痕真实、只是 commit 落在其他仓，#76，提示而非警示）
function auditOf(hash, badge) {
  const v = hash && auditVal(String(hash).toLowerCase());
  if (!v || v.usable === false) return null;
  if (!v.exists) return v.cross ? 'cross' : 'invalid'; // #74 失实警示 / #76 跨仓中性提示
  const claimed = badge && badge[0] === 'pushed';
  if (v.pushed && !claimed) return 'lag';
  if (!v.pushed && claimed) return 'claim';
  return null;
}

function renderBoard() {
  const ae = document.activeElement;
  if (ae && ae.closest && ae.closest('#items-body') && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT')) {
    boardDirty = true;
    return;
  }
  boardDirty = false;
  // 详情视图占据主区时：同项目 SSE 刷新静默更新数据不踢回；项目切换/删除则恢复清单
  if (detailPid != null) {
    const dp = activeProject();
    if (dp && dp.id === detailPid) return;
    detailPid = null;
    showDetailView(false);
  }
  const p = activeProject();
  if (!p) {
    $('#board-title').textContent = '暂无项目';
    $('#board-path').innerHTML = '';
    $('#items-body').innerHTML = '';
    $('#empty').hidden = false;
    return;
  }

  $('#board-title').textContent = p.name;
  $('#board-path').innerHTML =
    `代码 <code>${esc(p.projectRoot)}</code><br>清单 <code>${esc(p.backlogPath)}</code>`;

  const f = S.filter;
  const rows = p.items.filter(it => {
    if (f.priority.length && !f.priority.includes(it.priority)) return false;
    if (f.status.length) {
      const sel = new Set(f.status);
      if (sel.has('open')) { sel.add('todo'); sel.add('doing'); }
      // 「已完成·未提交/已提交/已推送」为拆分伪状态（#45），按 note 留痕的提交态细分匹配
      let ok = sel.has(it.status);
      if (!ok && it.status === 'done') {
        const badge = commitBadge(it);
        ok = !!badge && sel.has('done-' + badge[0]);
      }
      if (!ok) return false;
    }
    const q = f.q.trim().toLowerCase();
    return !q || (it.title + ' ' + it.note).toLowerCase().includes(q);
  });

  // —— 已完成折叠分组（#55）：无筛选闲览时，终态已推送行按相邻编号差≤3 串段、
  // 段长≥5 折成组头行；有筛选（优先级/状态/搜索）时全平铺不折叠
  const seq = buildDoneGroups(rows, f);
  $('#items-body').innerHTML = seq.map(en => {
    if (en.head) return `<tr class="done-ghead${en.open ? ' open' : ''}" data-seg="${en.start}">
      <td colspan="7"><span class="gchev"></span>#${en.start}~#${en.end} · 已完成 ${en.count} 项（已推送）</td></tr>`;
    const it = en.it;
    const badge = commitBadge(it);
    // 已推送 = 终态锁定（#46）：note 是提交态唯一留痕锚（commit+hash+已推送窗口），
    // 手滑改动会掉档徽标并经自动保存同步进记忆；title/note readonly（可选中复制），
    // 优先级/状态下拉 disabled；hover 展开仅用于查看全文。
    // 锁定仅限 done 行——todo/doing 行称「已推送」本身即稽核异常（claim），须保持可编辑以便修正
    const ro = it.status === 'done' && !!badge && badge[0] === 'pushed';
    const optP = PRIORITIES.map(x =>
      `<option value="${x}" ${x === it.priority ? 'selected' : ''}>${x}</option>`).join('');
    // 「已完成」只能由 Agent 按约定回写、「已移除」只能由右侧「移除」按钮完成，
    // 状态下拉里这两项置灰（当前值除外），不允许手动直接切换
    const optS = STATUSES.map(([v, l]) => {
      const locked = (v === 'done' || v === 'removed') && v !== it.status;
      return `<option value="${v}" ${v === it.status ? 'selected' : ''}${locked ? ' disabled' : ''}>${l}</option>`;
    }).join('');
    // 留痕稽核（页面自稽核）：badge 带 hash 且 git 事实与表述矛盾时，徽标降级为警示
    // （'lag' 已在远端未写已推送 / 'claim' 称已推送但未在远端 / 'invalid' hash 查无此对象（#74）），title 给出具体差异；
    // 'cross'（#76）hash 属于其他项目仓库、留痕真实，中性提示（--accent 蓝不加警示色）
    const audit = badge && badge[3] ? auditOf(badge[3], badge) : null;
    const AUDIT_TIPS = {
      lag: `稽核异常：${badge[3]} 已在远端，留痕却未写「已推送」`,
      claim: `稽核异常：${badge[3]} 未在远端，留痕却写「已推送」`,
      invalid: `稽核异常：${badge[3]} 在仓库中不存在，留痕有误（抄错或失实）`
    };
    const crossPid = audit === 'cross' ? ((S.audit.map[String(badge[3]).toLowerCase()] || {}).cross) : null;
    const badgeTip = audit === 'cross'
      ? `${badge[1]}：${badge[2]}；稽核提示：${badge[3]} 是其他仓库（${crossPid || '其他项目'}）的提交，非本项目代码根，留痕真实`
      : audit ? `${badge[1]}：${badge[2]}；${AUDIT_TIPS[audit]}` : `${badge[1]}：${badge[2]}`;
    // #90 改造详情：有锚 hash 且项目未关闭「查看改造详情」时徽标可点击（demo / 快照由 demo.js mockApi 提供，file:// 离线同支持）
    const icoSvg = `<svg class="git-ico b-${badge[0]}${audit === 'cross' ? ' b-audit-cross' : audit ? ' b-audit-warn' : ''}" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><title>${esc(badgeTip)}</title>${GIT_ICONS[badge[0]]}</svg>`;
    const badgeHtml = badge
      ? (badge[3] && detailEnabledFor(p)
        ? `<button type="button" class="badge-btn" data-act="detail" data-hash="${esc(badge[3])}" data-n="${esc(it.id)}" title="${esc(badgeTip)}（点击查看改造详情）">${icoSvg}</button>`
        : icoSvg)
      : '';
    // #N 引用滞后稽核（#73；#75 放开无锚门禁）：todo/doing 行远端 commit message 已有（#N）引用本条即警示；
    // 有锚行换「疑回退误改」文案（done 手改回待办/进行中的状态回退），lag 图标与既有徽标并排不互斥；
    // done 行引用属正常（状态与事实一致）不警示。
    // #78 状态回退稽核：无（#N）引用时 hash 本身即锚——note 记已推送且 git 证实已推送、行状态却是待办/进行中
    // 同样警示（与 refLag 去重，一行只报一个 lag 图标）；事实未核实（过期/未探测/不可用）不警示宁沉默
    const refLag = it.status !== 'done' && it.status !== 'removed'
      ? ((S.audit.refs[p.id] || {}).map || {})[String(it.id)] : null;
    const stLabel = (STATUSES.find(([x]) => x === it.status) || [, it.status])[1];
    const regressed = !refLag && it.status !== 'done' && it.status !== 'removed'
      && badge && badge[0] === 'pushed'
      && (() => { const v = auditVal(String(badge[3]).toLowerCase()); return !!(v && v.usable && v.exists && v.pushed); })();
    const lagHtml = refLag
      ? `<svg class="git-ico b-lag b-audit-warn" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><title>稽核提示：远端已有引用本条的提交（${esc(String(refLag).slice(0, 7))}），${badge ? '行状态疑回退误改' : '清单状态滞后'}</title>${GIT_ICONS.lag}</svg>`
      : regressed
        ? `<svg class="git-ico b-lag b-audit-warn" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><title>稽核提示：${esc(badge[3])} 已在远端，行状态却为「${stLabel}」，疑回退误改</title>${GIT_ICONS.lag}</svg>`
        : '';
    // #83 词间矛盾：窗口内互斥状态词并存（如「已推送 待推送（均未 push）」残留句），与事实类稽核并排展示；
    // 纯文本检查不依赖 git 事实，事实相符也警示（最强表述定徽标后残留不可见正是盲区）
    const contra = badge && badge[3] ? noteContradiction(it) : null;
    const contraHtml = contra
      ? `<svg class="git-ico b-audit-warn" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><title>稽核警示：note 留痕表述自相矛盾——${esc(contra)}，疑推送后未清理旧表述，建议人工清理</title>${GIT_ICONS.lag}</svg>`
      : '';
    // done 行携带提交态类（b-pushed 等），供降权样式区分「已完成且已推送」的更强弱化（#42）；
    // grp-off：所属组处于折叠态（#55），CSS display:none 隐藏
    return `<tr data-id="${esc(it.id)}" class="s-${esc(it.status)}${badge ? ' b-' + esc(badge[0]) : ''}${en.off ? ' grp-off' : ''}">
      <td class="c-id mono">#${esc(it.id)}</td>
      <td><select class="cell-sel" data-field="priority" data-p="${esc(it.priority)}"${ro ? ' disabled title="已完成并推送，锁定编辑"' : ''}>${optP}</select></td>
      <td><span class="st-wrap"><select class="cell-sel" data-field="status" data-s="${esc(it.status)}"${ro ? ' disabled title="已完成并推送，锁定编辑"' : ''}>${optS}</select>${badgeHtml}${lagHtml}${contraHtml}</span></td>
      <td><input class="cell-input" data-field="title" value="${esc(it.title)}" title="${esc(it.title)}"${ro ? ' readonly' : ''}></td>
      <td><input class="cell-input note" data-field="note" value="${esc(it.note)}" title="${esc(it.note)}"${ro ? ' readonly' : ''}></td>
      <td class="c-date mono">${esc(it.updated)}</td>
      <td class="c-op">
        ${it.status === 'removed' ? '' : '<button class="op" data-act="remove">移除</button>'}
        <button class="op hard" data-act="hard" title="彻底删除">×</button>
      </td>
    </tr>`;
  }).join('');
  $('#empty').hidden = rows.length > 0;
  syncTableWrapFit();
}

// 表头吸顶前提（#54）：表格装得下时 wrap 加 .fit 逃逸为非滚动容器（CSS overflow:visible），
// th 的 sticky 才相对 .board 生效；装不下时保持 auto 横滚——此时原生 th 的 sticky 相对
// 永不纵滚的 wrap 失效，改用克隆表头方案（#54 追加）：thead 克隆到 wrap 外的
// #table-sticky-head（sticky 相对 .board 生效），横滚偏移由 scroll 事件同步
function syncTableWrapFit() {
  document.querySelectorAll('.table-wrap').forEach(w => {
    const fit = w.scrollWidth <= w.clientWidth;
    w.classList.toggle('fit', fit);
    if (fit) removeStickyHead(w); else buildStickyHead(w);
  });
}
window.addEventListener('resize', syncTableWrapFit);

function buildStickyHead(wrap) {
  const src = wrap.querySelector('table.items thead');
  if (!src) return;
  let head = wrap.previousElementSibling;
  if (!head || head.id !== 'table-sticky-head') {
    head = document.createElement('div');
    head.id = 'table-sticky-head';
    head.innerHTML = '<table class="items"><thead></thead></table>';
    wrap.before(head);
    // 数据区横滚 → 克隆表头反向平移同步，列保持对齐（容器 overflow hidden 裁剪）
    wrap.addEventListener('scroll', () => {
      const it = head.querySelector('table.items');
      if (it) it.style.transform = 'translateX(' + (-wrap.scrollLeft) + 'px)';
    }, { passive: true });
  }
  const ct = head.querySelector('table.items');
  ct.style.transform = 'translateX(' + (-wrap.scrollLeft) + 'px)';
  // 克隆 thead 的行（tr）而非 thead 本身——replaceChildren(thead) 会造出 thead 嵌套
  // thead 的非法结构（#57 顺带修复），靠浏览器表格布局修复算法兜底，脆弱
  head.querySelector('thead').replaceChildren(...src.cloneNode(true).children);
  head.classList.add('show');
  wrap.classList.add('cloned'); // 先藏原生 thead——此后显示表格列宽由 tbody 单独决定
  // 列宽对齐（#54）：thead 藏后原表列宽与克隆表（完整 thead+tbody 布局）不再一致，
  // 克隆表改 fixed 布局，按显示中 tbody 首行实测列宽逐列写入
  const dt = wrap.querySelector('table.items');
  ct.style.tableLayout = 'fixed';
  // 量宽探测行必须取第一条「非分组头且可见」的数据行（#57）：
  // tbody 首行可能是 done-ghead（colspan=7，量出来是整表宽，塞给 th[0] 列宽全乱），
  // 也可能是 grp-off（display:none，量出来是 0）
  const probe = [...dt.querySelectorAll('tbody tr')].find(tr =>
    !tr.classList.contains('done-ghead') && tr.offsetWidth > 0);
  const cells = probe ? probe.querySelectorAll(':scope > *') : [];
  const cths = ct.querySelectorAll('thead th');
  cells.forEach((c, i) => { if (cths[i]) cths[i].style.width = c.offsetWidth + 'px'; });
  ct.style.width = dt.offsetWidth + 'px';
}

function removeStickyHead(wrap) {
  const head = wrap.previousElementSibling;
  if (head && head.id === 'table-sticky-head') head.remove();
  wrap.classList.remove('cloned');
}

// 已完成折叠分组（#55）：终态已推送行按相邻编号差≤3 串联成段，段长≥5 才折叠——
// 小段折叠收益低反而添一次点击；有筛选时全平铺（找东西时折叠是障碍）。
// 展开段按项目存 localStorage（key 含 projectId），新组默认折叠
function buildDoneGroups(rows, f) {
  const hasFilter = f.priority.length || f.status.length || f.q.trim();
  if (hasFilter) return rows.map(it => ({ it }));
  const isPushed = it => { const b = commitBadge(it); return it.status === 'done' && b && b[0] === 'pushed'; };
  const segs = [];
  let cur = null;
  for (const it of rows) {
    const n = Number(it.id);
    if (isPushed(it)) {
      if (cur && n > cur.end && n - cur.end <= 3) { cur.end = n; cur.items.push(it); }
      else { if (cur) segs.push(cur); cur = { start: n, end: n, items: [it] }; }
    } else { if (cur) segs.push(cur); cur = null; }
  }
  if (cur) segs.push(cur);
  const big = segs.filter(s => s.items.length >= 5);
  if (!big.length) return rows.map(it => ({ it }));
  let open = [];
  try { open = JSON.parse(localStorage.getItem('bdesk-done-fold:' + S.active) || '[]'); } catch (_) {}
  const openSet = new Set(open.filter(s => big.some(b => b.start === s)));
  const segOf = new Map();
  big.forEach(s => s.items.forEach(it => segOf.set(it.id, s)));
  const out = [];
  const emitted = new Set();
  for (const it of rows) {
    const s = segOf.get(it.id);
    if (!s) { out.push({ it }); continue; }
    if (!emitted.has(s.start)) {
      emitted.add(s.start);
      out.push({ head: true, start: s.start, end: s.end, count: s.items.length, open: openSet.has(s.start) });
    }
    out.push({ it, off: !openSet.has(s.start) });
  }
  return out;
}

function renderTrackBar() {
  const bar = $('#track-bar');
  const p = activeProject();
  // 详情视图占据主区时保持隐藏（renderBoard 已有同款守卫；否则 SSE 刷新会把 bar 重新显示到详情头之上）
  if (detailPid != null || !p) { bar.hidden = true; return; }
  bar.hidden = false;
  const t = p.track || {};
  let cls = '', text = '', action = '';
  if (!t.watch) {
    cls = 'off';
    text = '自动跟踪已关闭 · 需手动点「刷新」读取磁盘变化';
  } else if (t.drift === true) {
    cls = 'warn';
    text = '清单已被外部改动，状态镜像待校准';
    action = '<button type="button" class="btn" id="btn-calibrate">立即校准</button>';
  } else if (t.drift === 'unknown' || t.drift === 'missing') {
    cls = 'warn';
    text = t.drift === 'missing' ? '未找到长期笔记状态镜像' : '状态镜像尚无指纹基线';
    action = '<button type="button" class="btn" id="btn-calibrate">建立基线</button>';
  } else {
    text = `自动跟踪已开启 · 清单与镜像一致 · 指纹 ${t.fingerprint || '—'}`;
  }
  bar.className = 'track-bar ' + cls;
  bar.innerHTML = `<span class="dot"></span><span class="grow">${esc(text)}</span>${action}<span class="badge ro">待派发 ${activeTasks().length}</span>`;
  const btn = $('#btn-calibrate');
  if (btn) btn.addEventListener('click', () => $('#btn-resync').click());
}

const DISPATCH_STATE_LABEL = { queued: '排队中', dispatching: '派发中', failed: '派发失败' };

function renderTasks() {
  const panel = $('#task-panel');
  const tasks = activeTasks();
  // 详情视图占据主区时保持隐藏（SSE 刷新不得把任务面板顶到详情上方）；关闭详情后由 renderTasks 复位
  if (detailPid != null || !tasks.length) { panel.hidden = true; return; }
  panel.hidden = false;
  $('#task-count').textContent = tasks.length + ' 张';
  const supported = !!activeProject()?.dispatch?.supported;
  $('#task-list').innerHTML = tasks.map(t => {
    const k = t.task || {};
    const ds = t.dispatchState || '';
    const busy = ds === 'queued' || ds === 'dispatching';
    const stTag = ds ? `<span class="dst" data-ds="${esc(ds)}">${DISPATCH_STATE_LABEL[ds] || ds}</span>` : '';
    const err = ds === 'failed' ? `<span class="task-err">${esc(t.dispatchError || '派发失败，可重试')}</span>` : '';
    return `<div class="task-item" data-id="${esc(t.id)}">
      <span class="pri-tag" data-p="${esc(k.priority)}">${esc(k.priority)}</span>
      <div class="task-meta">
        <b>#${esc(k.itemId)} ${esc(k.title)}</b>
        <span class="mono">${esc(t.project)} · ${esc(k.status === 'doing' ? '进行中' : '待办')} · ${esc(t.localTime || '')}${stTag ? ' · ' + stTag : ''}</span>
        ${err}
      </div>
      <button type="button" class="btn ghost" data-task="copy">复制指令</button>
      ${supported && !busy ? '<button type="button" class="btn ghost" data-task="dispatch">立即派发</button>' : ''}
      ${t.logFile ? '<button type="button" class="btn ghost" data-task="log">派发日志</button>' : ''}
      <button type="button" class="btn ghost" data-task="done">完成</button>
    </div>
    <pre class="dispatch-log" hidden data-log="${esc(t.id)}"></pre>`;
  }).join('');
}

function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'absolute';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  let done = false;
  try { done = document.execCommand('copy'); } catch (_) { /* 浏览器不支持 */ }
  ta.remove();
  toast(done ? 'Agent 指令已复制' : '复制失败，请检查浏览器剪贴板权限', done ? 'ok' : 'err');
}

function connectEvents() {
  if (typeof EventSource === 'undefined' || S.config?.autoWatch === false) return;
  if (es) es.close();
  es = new EventSource('/api/events');
  es.onmessage = e => {
    let d;
    try { d = JSON.parse(e.data); } catch (_) { return; }
    if (d.type === 'change' && d.source === 'agent') {
      loadState().then(() => {
        if (d.warning) toast(`检测到外部改动，但校准失败：${d.warning}`, 'err');
        else if (d.calibrated) toast('检测到 Agent 改动清单 · 已刷新并自动校准镜像与日志');
        else toast('检测到 Agent 改动清单 · 已刷新（未自动校准）');
      }).catch(err => toast(err.message, 'err'));
    } else if (d.type === 'change' && d.dispatch) {
      loadState(false).catch(() => {}); // 派发状态变化（排队/派发中/完成/失败）：静默刷新任务卡
    } else if (d.type === 'warning') {
      toast(d.message, 'err');
    }
  };
  es.onerror = () => { if (es) { es.close(); es = null; } };
}

function startPulse() {
  setInterval(async () => {
    if (S.config?.autoWatch === false) return;
    try {
      const d = await api('/api/state');
      const sig = d.projects.map(p => `${p.id}:${p.mtime}`).join('|');
      if (lastMtimes && sig !== lastMtimes) await loadState();
      lastMtimes = sig;
      if (!es) connectEvents();
    } catch (_) { /* 服务未就绪时静默 */ }
  }, 10000);
}

function renderMemory() {
  const m = S.memory;
  if (!m) return;
  const sync = activeProject()?.sync;
  const badge = $('#sync-badge');
  if (badge) {
    badge.className = 'badge ro ' + (sync?.lastSync ? 'synced' : sync?.enabled ? 'pending' : '');
    badge.textContent = sync?.lastSync ? `已同步 ${sync.lastSync.slice(-5)}` : sync?.enabled ? '待同步' : '同步已关';
    badge.title = sync?.context || '未配置长期笔记';
  }
  const ctx = (m.contextFiles || []).map(f =>
    `<details open><summary>${esc(f.name)}</summary><pre>${esc(f.content)}</pre></details>`).join('');
  const logs = (m.dailyLogs || []).map(l =>
    `<details><summary>${esc(l.name)} · ${l.headings.length} 节 · ${l.lines || 0} 行</summary><ul>${l.headings.map(h => `<li>${esc(h)}</li>`).join('')}</ul><pre>${esc(l.tail || '')}</pre></details>`).join('');
  $('#memory-body').innerHTML = `
    <div class="mem-path mono">${esc(m.memoryDir || '')}</div>
    <h4>长期笔记</h4>${ctx || '<div class="muted">未找到长期笔记文件</div>'}
    <h4>近期日志（标题）</h4>${logs || '<div class="muted">未找到日志文件</div>'}
    <div class="mem-tip">清单变更写回「改造清单.md」标记区块，并自动同步到长期笔记末尾的受控状态镜像 + 当天日志追加一行；历史条目一字不改。Agent 直接改清单时，工作台会自动感知并校准。点「同步」可按当前清单补校准一次。</div>`;
}

function openDrawer() { $('#drawer').hidden = false; }
function closeDrawer() { $('#drawer-actions').innerHTML = ''; $('#drawer').hidden = true; }

// #90 改造详情抽屉：有锚 hash 的提交态徽标点击 → 服务端只读 git show（经 worker）。
// 展示三层：commit 头（subject/hash/作者/日期/跨仓标注）→ 关联提交列表（主锚 + （#N）引用全部，可切换）
// → 变更文件统计 + 着色 unified diff（200KB 截断提示）。未提交行无 hash 无入口；demo 模式无 git 事实源同样无入口
const DIFF_LIMIT_TIP = 'diff 过大，仅展示前 200KB（完整内容请用 git show 查看）';
function diffLineClass(l) {
  if (/^(diff --git|index |--- |\+\+\+ |old mode|new mode|new file|deleted file|rename |similarity |Binary files)\b/.test(l)) return 'dl-meta';
  if (l.startsWith('@@')) return 'dl-hunk';
  if (l.startsWith('+')) return 'dl-add';
  if (l.startsWith('-')) return 'dl-del';
  return '';
}
// #90 改造详情：主区视图替换（不弹抽屉）。detailPid 非空即详情占据主区；
// SSE 刷新同项目时保持详情不踢回，项目切换/删除则自动恢复清单
let detailPid = null;
let detailCtx = null; // 详情数据上下文 { pid, n, data, sel }：sel 为当前选中的变更文件路径（空串=全部）
const DETAIL_HIDE_SEL = ['#board-title', '.board-head', '#track-bar', '#add-form', '.table-wrap', '#task-panel', '#table-sticky-head'];
function showDetailView(on) {
  for (const sel of DETAIL_HIDE_SEL) {
    const el = document.querySelector(sel);
    if (el) el.hidden = on;
  }
  $('#detail-view').hidden = !on;
}
function closeCommitDetail() {
  detailPid = null;
  detailCtx = null;
  showDetailView(false);
  renderBoard(); // 恢复 track-bar 等由 renderBoard 管理的显隐
  renderTasks(); // #90：showDetailView(false) 无条件显示 #task-panel，按真实任务数复位，避免空面板残留
}
async function openCommitDetail(hash, n, anchor) {
  // anchor = 行主锚（首次从行徽标打开时即 hash）：chip 切换时透传，保证服务端分级基准不随查看对象漂移
  const pid = decodeURIComponent(activeUrl().split('/').pop() || '');
  const proj = activeProject();
  if (!detailEnabledFor(proj)) return; // 项目已关闭「查看改造详情」
  detailPid = pid;
  showDetailView(true);
  $('#detail-title').textContent = `${proj ? proj.name + ' · ' : ''}改造详情 #${n}`;
  $('#detail-body').innerHTML = '<div class="cd-loading">加载 commit 详情…</div>';
  const dv = $('#detail-view');
  dv.scrollTop = 0;
  if (dv.scrollIntoView) try { dv.scrollIntoView({ block: 'start' }); } catch (_) { /* 旧内核无 smooth 选项 */ }
  let r;
  try {
    r = await api(`/api/commit-detail/${encodeURIComponent(pid)}?hash=${encodeURIComponent(hash)}&n=${encodeURIComponent(n)}${anchor ? `&anchor=${encodeURIComponent(anchor)}` : ''}`);
  } catch (err) {
    $('#detail-body').innerHTML = `<div class="cd-error">加载失败：${esc(String((err && err.message) || err))}</div>`;
    return;
  }
  if (detailPid !== pid) return; // 等待期间已返回清单或切换项目，丢弃过期响应
  if (!r || !r.ok) {
    $('#detail-body').innerHTML = `<div class="cd-error">${esc((r && r.error) || 'commit 详情不可得')}</div>`;
    return;
  }
  detailCtx = { pid, n, data: r, sel: '', anchor: anchor || hash };
  renderDetailBody();
}

// #90 多文件分片：按 diff --git 头把整份 patch 切成 路径→分节 文本，点文件 chip 只渲染对应分节
function splitPatchSections(patch) {
  const out = {};
  let curPath = null, buf = [];
  for (const l of String(patch || '').split('\n')) {
    const m = l.match(/^diff --git a\/(.*) b\/(.*)$/);
    if (m) {
      if (curPath !== null) out[curPath] = buf.join('\n');
      curPath = m[2]; buf = [l];
    } else if (curPath !== null) buf.push(l);
  }
  if (curPath !== null) out[curPath] = buf.join('\n');
  return out;
}
function renderDetailBody() {
  const r = detailCtx.data;
  const n = detailCtx.n;
  const m = r.meta || {};
  const sibs = r.siblings || [];
  const files = r.files || [];
  const cur = h => String(h).toLowerCase() === String(m.hash || '').toLowerCase();
  const sections = splitPatchSections(r.patch);
  // 关联提交 chip（主/次两组共用）；主锚高亮由 cur 判定
  const sibChip = s => `
      <button type="button" class="cd-sib mono${cur(s.hash) ? ' cur' : ''}" data-hash="${esc(s.hash)}" data-n="${esc(n)}" title="${esc(s.subject)}">
        <span>${esc(String(s.hash).slice(0, 10))}</span><span class="cd-sib-sub">${esc(s.subject)}</span>
      </button>`;
  // 选中文件：chip 与 numstat 路径同键（quotePath=false 保证中文原样）；重命名等差异键命不中时提示替代
  const selText = detailCtx.sel
    ? (sections[detailCtx.sel] !== undefined
      ? sections[detailCtx.sel]
      : `<div class="cd-empty">该文件无文本 diff（二进制或重命名路径），点「全部」回完整 diff</div>`)
    : r.patch;
  $('#detail-body').innerHTML = `
    ${r.cross ? `<div class="cd-cross">跨仓：该 commit 属于其他仓库「${esc(String(r.cross))}」，留痕真实、内容如下</div>` : ''}
    <div class="cd-commit">
      <div class="cd-subject">${esc(m.subject || '')}</div>
      <div class="cd-where mono">${esc(String(m.hash || '').slice(0, 10))} · ${esc(m.author || '')} · ${esc(m.date || '')}${sibs.length && cur(detailCtx.anchor) ? ' · 主锚' : ''}</div>
    </div>
    ${sibs.length > 1 ? `<div class="cd-sib-group">主要改造</div>
    <div class="cd-siblings">${sibs.filter(s => (s.level || 'primary') === 'primary').map(sibChip).join('')}</div>${sibs.some(s => s.level === 'secondary') ? `
    <div class="cd-sib-group sub">次要引用 · 仅正文提及</div>
    <div class="cd-siblings">${sibs.filter(s => s.level === 'secondary').map(sibChip).join('')}</div>` : ''}` : ''}
    <div class="cd-sec">变更文件（${files.length}）${files.length > 1 ? ' · 点击文件查看对应变更' : ''}</div>
    <div class="cd-files">${files.length > 1 ? `<button type="button" class="cd-file mono${!detailCtx.sel ? ' cur' : ''}" data-cdfile="" title="显示全部文件变更">全部</button>` : ''}${files.map(f => `<button type="button" class="cd-file mono${detailCtx.sel === f.path ? ' cur' : ''}" data-cdfile="${esc(f.path)}" title="点击查看该文件变更（再点「全部」还原）"><span class="mono">${esc(f.path)}</span><span class="cd-fa">+${esc(f.add)}</span><span class="cd-fd">-${esc(f.del)}</span></button>`).join('') || '<span class="cd-empty">无文件变更（空提交）</span>'}</div>
    <div class="cd-sec">Diff${detailCtx.sel ? ` · ${esc(detailCtx.sel)}` : ' · 全部文件'}</div>
    ${r.truncated ? `<div class="cd-trunc">${DIFF_LIMIT_TIP}</div>` : ''}
    <pre class="cd-diff mono">${String(selText || '').split('\n').map(l => {
      const c = diffLineClass(l);
      return `<span${c ? ` class="${c}"` : ''}>${esc(l) || ' '}</span>`;
    }).join('')}</pre>`;
}

async function saveConfig(next, msg, keepOpen) {
  try {
    await api('/api/config', 'PUT', { config: next });
    if (!keepOpen) closeDrawer();
    await loadState();
    toast(msg);
    return true;
  } catch (e) {
    toast(e.message, 'err');
    return false;
  }
}

function openTrackForm() {
  const cfg = S.config;
  const box = (key, label, desc) => `<label class="ck">
    <input type="checkbox" data-flag="${key}" ${cfg[key] !== false ? 'checked' : ''}>
    <span><b>${label}</b><small>${desc}</small></span></label>`;
  const warnings = S.track?.warnings?.length
    ? '；告警：' + S.track.warnings.map(w => esc(w)).join(' / ') : '';
  $('#drawer-title').textContent = '跟踪设置';
  $('#drawer-body').innerHTML = `<form id="form-track" class="form">
    ${box('autoWatch', '自动感知', '监听各项目记忆目录，Agent 改动清单后看板通过 SSE 自动刷新；关闭后只能手动点「刷新」。')}
    ${box('autoCalibrate', '自动校准', 'Agent 直接改清单时，自动幂等校准 MEMORY.md 状态镜像并往当天日志追加一行。依赖「记忆同步」开关；关闭后看板只提示「待校准」。')}
    ${box('autoAudit', '自动稽核', '周期比对 note 留痕表述与 git 事实并警示（#72~#83），含滞后自动回填（会写清单文件补「已推送」）；关闭后仅项目行 ⟳ 手动重测。')}
    <div class="ck ck-num"><input type="checkbox" class="ck-ghost" aria-hidden="true" tabindex="-1"><span><div class="ck-num-row"><b>稽核周期（秒）</b><input type="number" data-num="auditIntervalSec" min="30" max="600" step="10" value="${cfg.auditIntervalSec ?? 60}"></div><small>范围 30~600 秒，默认 60；下限对齐服务端判定缓存节奏，更小只会重复拿缓存。</small></span></div>
    ${box('autoTask', '生成任务卡', '新增改造项或状态转为「进行中」时生成一张 pending 任务卡，供手动复制指令派发；不会自动唤起 Agent。')}
    <div class="hint">当前监听 ${S.track?.watchDirs?.length ?? 0} 个记忆目录${warnings}。项目可单独用同名配置字段覆盖全局开关。约定见各项目记忆目录的「改造清单协作约定.md」。</div>
    <div class="form-actions"><button type="submit" class="btn primary">保存</button></div>
  </form>`;
  openDrawer();
  $('#form-track').addEventListener('submit', async e => {
    e.preventDefault();
    const next = { ...cfg };
    for (const el of document.querySelectorAll('[data-flag]')) next[el.dataset.flag] = el.checked;
    for (const el of document.querySelectorAll('[data-num]')) { // #84 稽核周期：钳制 30~600，非法回退默认 60
      const v = Number(el.value);
      next[el.dataset.num] = Number.isFinite(v) && v >= 30 ? Math.min(600, Math.round(v)) : AUDIT_INTERVAL_DEF;
    }
    const ok = await saveConfig(next, '跟踪设置已保存');
    if (ok) { connectEvents(); setupAuditLoop(); } // 周期/开关变更立即生效
  });
}

// 项目卡「派发命令」展示行与「自动派发」开关行：适配器不支持派发（dispatchCommand 为空）时
// 两行均整行隐藏，Agent 适配器 select 切换时由 change 委托重渲染
function dispatchRow(cmd) {
  return `<label data-dispatch-row ${cmd ? '' : 'hidden'}>派发命令 dispatchCommand（适配器级，在「Agent 适配器」配置）<input readonly value="${esc(cmd || '— 未配置，该适配器不支持自动派发 —')}">
    <small>${cmd
      ? '派发即在工作台生成任务卡后自动执行此命令（headless 模式），进程输出在任务卡「派发日志」查看；占位符说明见「Agent 适配器」配置。'
      : '该适配器未配置派发命令，任务卡仅生成待手动复制；如需自动派发，请在「Agent 适配器」为它配置 dispatchCommand 命令模板。'}</small>
  </label>`;
}

function autoDispatchRow(d, supported) {
  return `<label class="ck" data-autodispatch-row ${supported ? '' : 'hidden'}>
    <input type="checkbox" data-f="autoDispatch" ${d.autoDispatch ? 'checked' : ''} ${supported ? '' : 'disabled'}>
    <span><b>自动派发 autoDispatch</b><small>${supported
      ? '生成任务卡后自动启动该适配器的 Agent 执行；派发进程日志在任务卡「派发日志」查看。默认关闭：开启即授权 Agent 无人值守改代码。'
      : '该适配器未配置 dispatchCommand，不支持自动派发；请先在「Agent 适配器」为它配置派发命令。'}</small></span>
  </label>`;
}

// 项目卡「记忆根 memoryRoot」的 label 行：适配器带 memoryHint（记忆目录在用户级或无固定路径、
// 配 memoryRoot 需要该说明）时在行右侧渲染 ⓘ 悬浮提示，与 Agent 配置卡 skillDir 的 tip 同款；
// 无 memoryHint 的适配器不渲染图标；随适配器切换整体重渲染
function memRootLbl(agentKey) {
  const hint = (S.config.agents[agentKey]?.memoryHint || '').trim();
  const tip = hint ? `<span class="tip" data-mem-tip><svg class="tip-i" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6.6" stroke="currentColor" stroke-width="1.3"/><rect x="7.35" y="7.1" width="1.3" height="4.1" rx="0.65" fill="currentColor"/><circle cx="8" cy="4.9" r="0.95" fill="currentColor"/></svg><span class="tip-box">${esc(hint)}</span></span>` : '';
  return `<span class="lbl-row" data-mem-lbl>记忆根 memoryRoot${tip}</span>`;
}

// 项目配置卡片：复用 agent-card 的卡片样式与收起/展开交互，每个项目独立编辑、独立保存
function projectCard(p, isNew) {
  const d = p || { name: '', projectRoot: '', memoryRoot: '', agent: Object.keys(S.config.agents)[0] };
  const agents = Object.entries(S.config.agents).map(([k, a]) =>
    `<option value="${esc(k)}" ${k === d.agent ? 'selected' : ''}>${esc(a.label || k)}</option>`).join('');
  const cmd = (S.config.agents[d.agent]?.dispatchCommand || '').trim();
  const supported = !!cmd;
  return `<div class="agent-card ${p && !isNew ? 'collapsed' : ''}" data-id="${esc(p?.id || '')}">
    <div class="agent-head"><b>${esc(d.name || '新项目')}</b><code>${esc(p?.id || '未保存')}</code>
      <span class="tw">▾</span>
      <button class="btn ghost" data-save-project="${esc(p?.id || '')}" title="仅保存该项目">保存</button>
      ${p ? `<button class="op hard" data-del-project="${esc(p.id)}" title="删除项目">×</button>` : ''}
    </div>
    <div class="agent-body">
      <label>项目 ID<input data-f="id" value="${esc(p?.id || '')}" ${p ? 'readonly' : ''} placeholder="英文标识，如 flea-game"></label>
      <label>显示名称<input data-f="name" value="${esc(d.name)}"></label>
      <label>代码根 projectRoot<input data-f="projectRoot" value="${esc(d.projectRoot)}" placeholder="项目目录绝对路径或 ~/..."></label>
      <label>${memRootLbl(d.agent)}<input data-f="memoryRoot" value="${esc(d.memoryRoot)}" placeholder="可与代码根不同"></label>
      <label>Agent 适配器<select data-f="agent">${agents}</select></label>
      ${dispatchRow(cmd)}
      ${autoDispatchRow(d, supported)}
      <label class="ck" data-detail-row>
        <input type="checkbox" data-f="detailEnabled" ${d.detailEnabled === false ? '' : 'checked'}>
        <span><b>查看改造详情</b><small>开启后有 commit 留痕的徽标可点击查看真实 diff；关闭后徽标不可点，且快照构建不含该项目真实 diff（分享快照给他人又不想暴露改造内容时关闭）。</small></span>
      </label>
    </div>
  </div>`;
}

function openProjectsForm(openId) {
  $('#drawer-title').textContent = '项目';
  $('#drawer-actions').innerHTML = '<button type="button" class="btn" id="btn-add-project">添加项目</button>';
  $('#drawer-body').innerHTML = `
    <div class="hint" style="margin-bottom:14px">projectRoot 是代码位置；memoryRoot 才是读取与写回记忆的位置，主题类子项目通常指向父仓。修改配置不会删除任何记忆文件。</div>
    <div id="proj-cards">${S.config.projects.map(p => projectCard(p)).join('')}</div>
    <div class="hint">每个项目独立保存：点卡片头部的「保存」只提交该卡片的修改，抽屉保持打开；点头部空白处收起/展开。</div>`;
  if (openId) {
    const card = $('#proj-cards').querySelector(`.agent-card[data-id="${CSS.escape(openId)}"]`);
    if (card) card.classList.remove('collapsed');
  }
  openDrawer();
  $('#btn-add-project').addEventListener('click', () => {
    $('#proj-cards').insertAdjacentHTML('beforeend', projectCard(null, true));
  });
  // 首次使用零门槛：还没有任何项目时直接展开新增项目区块；已有项目则默认收起，点「添加项目」追加
  if (!S.config.projects.length) $('#btn-add-project').click();
}

function agentCard(key, a, isNew) {
  const field = (name, value, label) =>
    `<label>${label}<input data-f="${name}" value="${esc(value)}"></label>`;
  return `<div class="agent-card ${!isNew ? 'collapsed' : ''}" data-key="${esc(key)}">
    <div class="agent-head"><b>${esc(a.label || key)}</b><code>${esc(key)}</code>
      <span class="tw">▾</span>
      <button class="btn ghost" data-save-agent="${esc(key)}" title="仅保存该适配器">保存</button>
      <button class="op hard" data-del-agent="${esc(key)}" title="删除适配器">×</button></div>
    <div class="agent-body">
    ${field('label', a.label || '', '显示名称')}
    ${field('memoryDir', a.memoryDir || '', '记忆目录 memoryDir（留空 = 即项目记忆根）')}
    <label><span class="lbl-row">技能根目录 skillDir（留空 = 不支持 skill 安装）<span class="tip"><svg class="tip-i" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6.6" stroke="currentColor" stroke-width="1.3"/><rect x="7.35" y="7.1" width="1.3" height="4.1" rx="0.65" fill="currentColor"/><circle cx="8" cy="4.9" r="0.95" fill="currentColor"/></svg><span class="tip-box">该 Agent 技能根目录的目录名（单个目录名，如 <code>.claude</code> / <code>.trae-cn</code>）。配置后可用 <code>bdesk skill --agent &lt;名字&gt;</code> 安装「改造清单协作约定」skill：项目级装 <code>&lt;项目根&gt;/&lt;skillDir&gt;/skills/</code>，用户级（--global）装 <code>~&lt;/skillDir&gt;/skills/</code>。留空 = 不支持 skill 安装。</span></span></span><input data-f="skillDir" value="${esc(a.skillDir || '')}" placeholder="如 .claude，须为单个目录名"></label>
    ${field('backlogFile', a.backlogFile || '', '清单文件名 backlogFile')}
    ${field('contextFiles', (a.contextFiles || []).join(','), '长期笔记 contextFiles（逗号分隔）')}
    ${field('syncFile', a.syncFile || '', '状态镜像 syncFile（留空取上面第一个）')}
    ${field('dailyPattern', a.dailyPattern || '', '日志匹配正则 dailyPattern')}
    ${field('dailyFile', a.dailyFile || '', '日志文件模板 dailyFile（{date} 占位）')}
    <label><span class="lbl-row">派发命令 dispatchCommand（留空 = 不支持自动派发）<span class="tip"><svg class="tip-i" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6.6" stroke="currentColor" stroke-width="1.3"/><rect x="7.35" y="7.1" width="1.3" height="4.1" rx="0.65" fill="currentColor"/><circle cx="8" cy="4.9" r="0.95" fill="currentColor"/></svg><span class="tip-box">任务卡派发给该 Agent 的命令模板：<code>{{PROMPT_FILE}}</code> 必含，会替换为 prompt 临时文件路径（<code>{{PROJECT_ROOT}}</code> / <code>{{MEMORY_DIR}}</code> 可选）；命令须用该 Agent 的 headless 非交互模式，如 <code>claude -p &lt; {{PROMPT_FILE}}</code>。留空 = 该适配器不支持派发，任务卡仅生成待手动复制。</span></span></span><input data-f="dispatchCommand" value="${esc(a.dispatchCommand || '')}" placeholder="命令模板，须含 {{PROMPT_FILE}} 占位符"></label>
    </div>
  </div>`;
}

function openAgentForm() {
  const cfg = S.config;
  $('#drawer-title').textContent = 'Agent 适配器';
  $('#drawer-actions').innerHTML = '<button type="button" class="btn" id="btn-add-agent">新增适配器</button>';
  $('#drawer-body').innerHTML = `
    <div class="hint" style="margin-bottom:14px">不同 Agent 只是记忆目录与文件名不同。新增适配器后，在项目配置里选它即可。<code>syncFile</code> 是状态镜像写入的长期笔记（留空取 contextFiles 第一个）；<code>dailyFile</code> 是当天日志文件名模板，<code>{date}</code> 会替换为本地日期；<code>skillDir</code> 配置后可用 <code>bdesk skill --agent &lt;名字&gt;</code> 安装协作约定 skill（留空 = 不支持安装）；<code>dispatchCommand</code> 是任务卡派发给该 Agent 的命令模板：<code>{{PROMPT_FILE}}</code> 会替换为 prompt 临时文件路径（<code>{{PROJECT_ROOT}}</code> / <code>{{MEMORY_DIR}}</code> 可选），留空表示该适配器不支持自动派发。其他 Agent 的目录约定请以其实际文档 / 磁盘目录为准。</div>
    <div id="agent-cards">${Object.entries(cfg.agents).map(([k, a]) => agentCard(k, a)).join('')}</div>
    <div class="hint">每个适配器独立保存：点卡片头部的「保存」只提交该卡片的修改，抽屉保持打开。</div>`;
  openDrawer();

  $('#btn-add-agent').addEventListener('click', () => {
    const key = prompt('输入适配器标识（英文，如 claude）：');
    if (!key || !/^[a-zA-Z0-9_-]+$/.test(key) || S.config.agents[key]) {
      toast('标识为空、格式不符或已存在', 'err');
      return;
    }
    $('#agent-cards').insertAdjacentHTML('beforeend', agentCard(key, {
      label: key, memoryDir: '.', backlogFile: '改造清单.md',
      contextFiles: [], syncFile: '', dailyPattern: '^\\d{4}-\\d{2}-\\d{2}\\.md$',
      dailyFile: '{date}.md', skillDir: ''
    }, true));
  });
}

$('#project-list').addEventListener('click', e => {
  // #82 手动稽核入口：项目行 ⟳ 按钮，清缓存重测该项目 git 事实
  const au = e.target.closest('[data-audit-project]');
  if (au) { forceAudit(au.dataset.auditProject); return; }
  // 显式编辑入口：点卡片右上角 ✎ 打开配置抽屉并展开该项目卡片
  const ed = e.target.closest('[data-edit-project]');
  if (ed) { openProjectsForm(ed.dataset.editProject); return; }
  const b = e.target.closest('.proj');
  if (!b) return;
  S.active = b.dataset.id;
  localStorage.setItem(PROJ_KEY, S.active);
  attachFilter(); // 切项目：载入该项目自己的筛选（#48），与全局互不污染
  renderAll();
  loadMemory();
});

$('#project-list').addEventListener('dblclick', e => {
  const b = e.target.closest('.proj');
  if (b) openProjectsForm(b.dataset.id);
});

// 项目侧栏搜索（#69）：「项目」标题右侧放大镜触发，展开后按钮隐去、搜索框从图标位置
// 向左铺满整行、放大镜收进输入框内左侧；收起（Esc 或空词失焦）时清空词并还原列表；
// 有词失焦保持展开以保留过滤结果；输入实时过滤（renderProjects 不触碰搜索框本身，焦点不丢）
$('#btn-proj-search').addEventListener('click', () => {
  const searching = $('#rail-title').classList.toggle('searching');
  const inp = $('#proj-q');
  if (searching) inp.focus();
  else {
    S.projQ = '';
    inp.value = '';
    renderProjects();
  }
});
$('#proj-q').addEventListener('input', e => {
  S.projQ = e.target.value;
  renderProjects();
});
$('#proj-q').addEventListener('keydown', e => {
  if (e.key === 'Escape') $('#btn-proj-search').click();
});
$('#proj-q').addEventListener('blur', () => {
  if ($('#rail-title').classList.contains('searching') && !$('#proj-q').value) $('#btn-proj-search').click();
});

// note 编辑入口稽核：保存前比对留痕表述与 git 事实——虚报（写已推送但未在远端）需确认才放行；
// 滞后（hash 已在远端未写已推送）提示并回填修正为「已推送」；接口不可达 / 非仓库 hash 不阻断保存
async function auditNoteDraft(draft) {
  const m = String(draft).match(/\bcommit\s+([0-9a-f]{7,40})\b/i);
  if (!m || window.__mockApi) return null; // demo 模式无 git 事实，稽核关闭
  const h = m[1].toLowerCase();
  // #83 词间矛盾先行（纯文本判定，不依赖 git 事实）：互斥状态词并存需确认才放行
  const contra = noteContradiction({ note: draft });
  if (contra) return { type: 'contradict', hash: m[1], msg: contra };
  let v = auditVal(h);
  if (!v && !(S.audit.unusable[h] && Date.now() - S.audit.unusable[h] < AUDIT_RETRY_MS)) {
    try {
      const r = await api(`/api/verify-commits/${encodeURIComponent(S.active)}`, 'POST', { hashes: [h] });
      v = r.results && r.results[h];
      if (v) S.audit.map[h] = { at: Date.now(), ...v };
    } catch (_) { v = null; }
  }
  if (!v || v.usable === false || !v.exists) return null;
  const claimsPushed = /已推送|已在远端/.test(String(draft).slice(m.index + m[0].length, m.index + m[0].length + 80));
  if (claimsPushed && !v.pushed) return { type: 'claim', hash: m[1] };
  if (!claimsPushed && v.pushed) return { type: 'lag', hash: m[1] };
  return null;
}

$('#items-body').addEventListener('change', async e => {
  const t = e.target;
  const tr = t.closest('tr');
  if (!tr || !t.dataset.field) return;
  const field = t.dataset.field;
  if (field === 'note') {
    const warn = await auditNoteDraft(t.value);
    if (warn && warn.type === 'claim') {
      if (!confirm(`稽核提示：${warn.hash} 尚未在远端（origin 未包含），note 却写「已推送」。\n仍按此表述保存？`)) {
        t.value = t.defaultValue; return; // 取消则恢复编辑前原文
      }
    } else if (warn && warn.type === 'contradict') {
      // #83 词间矛盾：句内互斥状态词并存（残留句），确认才放行；清理后保存则无感通过
      if (!confirm(`稽核提示：note 留痕表述自相矛盾（${warn.msg}），疑推送后未清理旧表述。\n仍按此表述保存？`)) {
        t.value = t.defaultValue; return;
      }
    } else if (warn && warn.type === 'lag') {
      // 事实已推送而留痕滞后：按约定表述回填修正（「未推送」原位改「已推送」，无该字样则在 hash 后补写）
      const fixed = /未推送/.test(t.value)
        ? t.value.replace(/未推送/g, '已推送')
        : t.value.replace(new RegExp('\\bcommit\\s+' + warn.hash + '\\b', 'i'), s => s + ' 已推送');
      if (!confirm(`稽核提示：${warn.hash} 已在远端，note 留痕仍为「${/未推送/.test(t.value) ? '未推送' : '已提交'}」。\n将修正为「已推送」后保存？`)) {
        t.value = t.defaultValue; return;
      }
      t.value = fixed;
    }
  }
  if (field === 'priority') t.dataset.p = t.value;
  if (field === 'status') { t.dataset.s = t.value; tr.className = 's-' + t.value; }
  commit(`${activeUrl()}/${encodeURIComponent(tr.dataset.id)}`, 'PATCH',
    { [field]: t.value }, `已更新 #${tr.dataset.id} 的${field === 'title' ? '标题' : field === 'note' ? '说明' : field === 'priority' ? '优先级' : '状态'}`);
});

// 输入框内容超宽被裁剪时，悬浮 title 提示跟随编辑实时更新
$('#items-body').addEventListener('input', e => {
  const f = e.target.dataset && e.target.dataset.field;
  if (f === 'title' || f === 'note') e.target.title = e.target.value;
});

// #90 改造详情：提交态徽标（可点击按钮）打开详情视图；行内其余点击不受影响
$('#items-body').addEventListener('click', e => {
  const btn = e.target.closest('[data-act="detail"]');
  if (btn) openCommitDetail(btn.dataset.hash, btn.dataset.n);
});

// #90 详情视图（主区替换）：返回清单 + 关联提交切换 + 变更文件分片
$('#detail-view').addEventListener('click', e => {
  if (e.target.closest('#detail-back')) return closeCommitDetail();
  const cf = e.target.closest('[data-cdfile]');
  if (cf && detailCtx) { detailCtx.sel = cf.dataset.cdfile || ''; return renderDetailBody(); }
  const sib = e.target.closest('.cd-sib');
  if (sib && detailCtx) openCommitDetail(sib.dataset.hash, sib.dataset.n, detailCtx.anchor);
});

$('#items-body').addEventListener('focusout', e => {
  if (!boardDirty) return;
  if (e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('#items-body')) return;
  setTimeout(() => { if (boardDirty) renderBoard(); }, 0);
});

$('#items-body').addEventListener('click', e => {
  const b = e.target.closest('button[data-act]');
  if (!b || b.dataset.act === 'detail') return; // detail 归 #90 详情抽屉（上方独立委托），此处只管 remove/hard
  const id = b.closest('tr').dataset.id;
  const url = `${activeUrl()}/${encodeURIComponent(id)}`;
  if (b.dataset.act === 'remove') {
    if (!confirm(`移除 #${id}？\n将标记为「已移除」并保留记录，避免后续 Agent 重新列为待办。`)) return;
    commit(url, 'DELETE', {}, `已移除 #${id}`);
  } else {
    if (!confirm(`彻底删除 #${id}？\n该行将从清单文件消失（工作台 backups/ 目录有写前备份）。`)) return;
    commit(url, 'DELETE', { hard: true }, `已彻底删除 #${id}`);
  }
});

$('#task-list').addEventListener('click', async e => {
  const b = e.target.closest('button[data-task]');
  if (!b) return;
  const id = b.closest('.task-item')?.dataset.id;
  const t = S.tasks.find(x => x.id === id);
  if (!t) return;
  if (b.dataset.task === 'dispatch') {
    try {
      const r = await api('/api/tasks/' + encodeURIComponent(id) + '/dispatch', 'POST', {});
      await loadState(false);
      toast(r.queued ? '已加入派发队列（该项目有派发进行中）' : '已开始派发，可在「派发日志」看进程输出');
    } catch (err) { toast(err.message, 'err'); }
    return;
  }
  if (b.dataset.task === 'log') {
    const pre = $('#task-list').querySelector(`pre[data-log="${CSS.escape(id)}"]`);
    if (!pre) return;
    if (!pre.hidden) { pre.hidden = true; return; }
    try {
      const r = await api('/api/tasks/' + encodeURIComponent(id) + '/log');
      pre.textContent = r.log || '(暂无派发日志输出)';
      pre.hidden = false;
    } catch (err) { toast(err.message, 'err'); }
    return;
  }
  if (b.dataset.task === 'copy') {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(t.task.prompt);
        toast('Agent 指令已复制，粘贴到会话即可执行');
      } catch (_) { fallbackCopy(t.task.prompt); }
    } else {
      fallbackCopy(t.task.prompt);
    }
  } else {
    if (!confirm(`关闭并隐藏任务卡 #${t.task?.itemId ?? ''}？\n仅关闭这张卡，不影响清单条目状态；关闭后看板不再显示。`)) return;
    try {
      await api('/api/tasks/' + encodeURIComponent(id), 'POST', { status: 'done' });
      await loadState(false);
      toast('任务卡已关闭');
    } catch (err) { toast(err.message, 'err'); }
  }
});

$('#add-form').addEventListener('submit', async e => {
  e.preventDefault();
  const title = $('#new-title').value.trim();
  if (!title) return;
  await commit(activeUrl(), 'POST', {
    title,
    priority: $('#new-priority').value,
    note: $('#new-note').value.trim()
  }, `已添加「${title}」`);
  $('#new-title').value = '';
  $('#new-note').value = '';
});

$('#new-priority').addEventListener('change', e => { e.target.dataset.p = e.target.value; });
$('#q').addEventListener('input', e => { S.filter.q = e.target.value; saveFilters(); renderBoard(); });

// 多选筛选下拉：按钮 + 弹出复选面板，按钮外观与 select 一致；空选 = 全部（按钮显示
// allLabel），选中项以顿号串联回显；点面板外或 Esc 关闭，打开一个自动收起其他
function initMultiSelect(root, { allLabel, options, get, set }) {
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'msel-btn';
  btn.id = root.id.replace('ms-', 'f-');
  const pop = document.createElement('div');
  pop.className = 'msel-pop'; pop.hidden = true;
  pop.innerHTML = options.map(o =>
    `<label class="msel-opt"><input type="checkbox" value="${esc(o.v)}"><span>${esc(o.pl || o.l)}</span>${o.ico
      ? `<svg class="git-ico b-${esc(o.ico)}" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><title>${esc(o.tip || o.l)}</title>${GIT_ICONS[o.ico]}</svg>`
      : ''}</label>`).join('');
  root.append(btn, pop);
  // 箭头随面板开合翻转（#53）：监听 hidden 属性统一驱动——按钮点击/点外部/滚动收起/
  // 打开另一面板等任一路径收起都同步，不散落在各关闭分支
  new MutationObserver(() => btn.classList.toggle('open', !pop.hidden))
    .observe(pop, { attributes: true, attributeFilter: ['hidden'] });

  const sync = () => {
    const sel = get();
    pop.querySelectorAll('input').forEach(cb => { cb.checked = sel.includes(cb.value); });
    // 带图标的选项回显为「文案 + 同款图标」（与面板一致）；纯文字选项维持 esc 文本
    btn.innerHTML = sel.length
      ? options.filter(o => sel.includes(o.v)).map(o => o.ico
          ? `<span>${esc(o.pl || o.l)}</span><svg class="git-ico b-${esc(o.ico)}" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><title>${esc(o.tip || o.l)}</title>${GIT_ICONS[o.ico]}</svg>`
          : esc(o.l)).join('、')
      : esc(allLabel);
    btn.classList.toggle('active', sel.length > 0);
  };
  const closePop = () => { pop.hidden = true; };
  // 打开时以 fixed 定位精确落点（#50）：.board overflow-y:auto 会裁剪 absolute 面板
  // 伸出部分，矮视口下底部选项又会被视口截断——fixed 一次逃逸两个约束；
  // 下方放不下且上方更宽裕时向上翻转
  const openPop = () => {
    pop.hidden = false;
    pop.style.position = 'fixed';
    const r = btn.getBoundingClientRect();
    pop.style.left = r.left + 'px';
    pop.style.minWidth = Math.max(btn.offsetWidth, 100) + 'px'; // fixed 下原 min-width:100% 失效，改对齐按钮宽
    pop.style.bottom = 'auto';
    pop.style.top = 'auto';
    // 三态决策（#50）：下方够→向下；下方不够且上方更宽裕→向上；两边都不够→
    // 选空间大的一侧并动态收紧 max-height 内滚，面板任何视口下都不伸出屏幕
    const need = pop.scrollHeight + 12; // 内容高 + border/padding 余量
    const below = window.innerHeight - r.bottom;
    const above = r.top;
    if (below >= need || (above < need && below >= above)) {
      pop.style.top = (r.bottom + 4) + 'px';
      pop.style.maxHeight = Math.max(120, below - 8) + 'px';
      pop.classList.remove('up');
    } else {
      pop.style.bottom = (window.innerHeight - r.top + 4) + 'px';
      pop.style.maxHeight = Math.max(120, above - 8) + 'px';
      pop.classList.add('up');
    }
  };
  btn.addEventListener('click', e => {
    e.stopPropagation(); // 按钮点击不冒泡到 document 关闭监听，否则刚打开即被自身关闭
    const wasOpen = !pop.hidden;
    document.querySelectorAll('.msel-pop').forEach(p => { p.hidden = true; });
    if (!wasOpen) openPop();
  });
  // fixed 面板不随文档滚动，页面滚动/缩放窗口会与按钮错位——直接收起（#50）；
  // 面板自身内滚（max-height 兜底态）不收起
  window.addEventListener('scroll', e => { if (!pop.contains(e.target)) pop.hidden = true; }, { capture: true, passive: true });
  window.addEventListener('resize', closePop);
  pop.addEventListener('click', e => e.stopPropagation());
  pop.addEventListener('change', e => {
    if (!e.target.matches('input')) return;
    set([...pop.querySelectorAll('input')].filter(cb => cb.checked).map(cb => cb.value));
    sync();
  });
  document.addEventListener('click', () => { pop.hidden = true; });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') pop.hidden = true; });
  sync();
  root._sync = sync; // 供切项目/页面恢复时回填按钮回显与勾选态（attachFilter 调用）
}

initMultiSelect($('#ms-priority'), {
  allLabel: '全部优先级',
  options: PRIORITIES.map(v => ({ v, l: v })),
  get: () => S.filter.priority,
  set: v => { S.filter.priority = v; saveFilters(); renderBoard(); }
});
initMultiSelect($('#ms-status'), {
  allLabel: '全部状态',
  // 「已完成」拆为三档提交态伪状态（#45）：匹配逻辑见 renderBoard（done-' + badge[0]）
  options: [
    { v: 'open', l: '仅待处理' },
    { v: 'todo', l: '待办' },
    { v: 'doing', l: '进行中' },
    { v: 'done-uncommitted', l: '已完成·未提交', pl: '已完成', ico: 'uncommitted', tip: '未提交' },
    { v: 'done-committed', l: '已完成·已提交', pl: '已完成', ico: 'committed', tip: '已提交' },
    { v: 'done-pushed', l: '已完成·已推送', pl: '已完成', ico: 'pushed', tip: '已推送' },
    { v: 'removed', l: '已移除' }
  ],
  get: () => S.filter.status,
  set: v => { S.filter.status = v; saveFilters(); renderBoard(); }
});

// 已完成行降权（#42）：仅「已推送」行进入紧凑展示态（控件 pointer-events 已关闭），
// 桌面 hover 即恢复完整展示态；触屏无 hover，点行临时展开。展开为临时态（#46 修订）：
// 鼠标离行或点击行外即自动收起，不再锁定——避免误点后行卡在展开态
$('#items-body').addEventListener('click', e => {
  // 组头点击 = 折叠/展开该段（#55），与行编辑逻辑互斥（组头不是数据行）
  const gh = e.target.closest('tr.done-ghead');
  if (gh) {
    const seg = Number(gh.dataset.seg);
    const key = 'bdesk-done-fold:' + S.active;
    let ex = [];
    try { ex = JSON.parse(localStorage.getItem(key) || '[]'); } catch (_) {}
    ex = ex.includes(seg) ? ex.filter(x => x !== seg) : ex.concat(seg);
    localStorage.setItem(key, JSON.stringify(ex));
    renderBoard();
    return;
  }
  const tr = e.target.closest('tr.s-done.b-pushed');
  if (!tr || e.target.closest('select, input, button')) return;
  tr.classList.toggle('edit');
});
document.addEventListener('click', e => {
  if (e.target.closest('tr.s-done.b-pushed')) return;
  document.querySelectorAll('#items-body tr.s-done.b-pushed.edit')
    .forEach(tr => tr.classList.remove('edit'));
});
$('#items-body').addEventListener('mouseout', e => {
  const tr = e.target.closest('tr.s-done.b-pushed.edit');
  if (tr && !tr.contains(e.relatedTarget)) tr.classList.remove('edit');
});

$('#btn-refresh').addEventListener('click', () =>
  loadState().then(() => toast('已从磁盘重新读取')).catch(e => toast(e.message, 'err')));
$('#btn-resync').addEventListener('click', async () => {
  if (!S.active) return;
  try {
    const r = await api('/api/sync/' + encodeURIComponent(S.active), 'POST', {});
    await loadState(false);
    await loadMemory();
    const s = r.sync;
    if (s?.warning) toast('同步失败：' + s.warning, 'err');
    else if (!s?.enabled) toast('该项目已关闭记忆同步');
    else toast(`已按清单校准 · ${s.context ? '长期笔记 + ' : ''}当天日志（${r.items.length} 项）`);
  } catch (e) { toast(e.message, 'err'); }
});
$('#btn-project').addEventListener('click', () => openProjectsForm());
$('#btn-agent').addEventListener('click', openAgentForm);
$('#btn-track').addEventListener('click', openTrackForm);
$('#btn-theme').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('pbw-theme', next);
});
// #96/#97 面板收起/展开：交界把手（骑跨面板与清单区边界），类挂 .layout、状态落 localStorage
//（CSS 按 761px+ 生效，手机端把手不显示）
$('#btn-rail-handle').addEventListener('click', () => {
  const off = layoutEl.classList.toggle('rail-off');
  off ? localStorage.setItem(RAIL_KEY, '1') : localStorage.removeItem(RAIL_KEY);
});
$('#btn-mem-handle').addEventListener('click', () => {
  const off = layoutEl.classList.toggle('mem-off');
  off ? localStorage.setItem(MEM_KEY, '1') : localStorage.removeItem(MEM_KEY);
});
$('#drawer').addEventListener('click', async e => {
  if (e.target.closest('[data-close]')) return closeDrawer();
  // #90 关联提交切换：点列表里的其他 commit 重拉详情
  const sib = e.target.closest('.cd-sib');
  if (sib && detailCtx) return openCommitDetail(sib.dataset.hash, sib.dataset.n, detailCtx.anchor);
  // 卡片头部的「保存」：只提交该卡片的修改，抽屉保持打开
  const sv = e.target.closest('[data-save-agent]');
  if (sv) {
    const card = sv.closest('.agent-card');
    const key = card.dataset.key;
    const get = n => (card.querySelector(`[data-f="${n}"]`)?.value || '').trim();
    const agents = { ...S.config.agents };
    agents[key] = {
      ...(S.config.agents[key] || {}),
      label: get('label') || key,
      memoryDir: get('memoryDir'),
      backlogFile: get('backlogFile'),
      contextFiles: get('contextFiles').split(',').map(s => s.trim()).filter(Boolean),
      syncFile: get('syncFile'),
      dailyPattern: get('dailyPattern'),
      dailyFile: get('dailyFile'),
      skillDir: get('skillDir'),
      dispatchCommand: get('dispatchCommand')
    };
    saveConfig({ ...S.config, agents }, `适配器「${agents[key].label || key}」已保存`, true);
    return;
  }
  // 项目卡片「保存」：只提交该卡片的修改，抽屉保持打开；新卡保存成功后重渲染为已保存态
  const sp = e.target.closest('[data-save-project]');
  if (sp) {
    const card = sp.closest('.agent-card');
    const oldId = card.dataset.id;
    const get = n => (card.querySelector(`[data-f="${n}"]`)?.value || '').trim();
    const obj = {
      id: oldId || get('id'),
      name: get('name'),
      projectRoot: get('projectRoot'),
      memoryRoot: get('memoryRoot'),
      agent: card.querySelector('[data-f="agent"]')?.value || '',
      autoDispatch: card.querySelector('[data-f="autoDispatch"]')?.checked === true,
      detailEnabled: card.querySelector('[data-f="detailEnabled"]')?.checked !== false
    };
    if (!/^[a-zA-Z0-9_-]+$/.test(obj.id)) { toast('项目 ID 为空或格式不符（仅限字母数字-_）', 'err'); return; }
    if (!obj.name || !obj.projectRoot || !obj.memoryRoot) { toast('显示名称与两个路径均为必填', 'err'); return; }
    if (!S.config.agents[obj.agent]) { toast('Agent 适配器不存在', 'err'); return; }
    if (obj.autoDispatch && !(S.config.agents[obj.agent].dispatchCommand || '').trim()) {
      toast('该适配器未配置 dispatchCommand，不能开启自动派发', 'err'); return;
    }
    if (S.config.projects.some(p => p.id === obj.id && p.id !== oldId)) { toast('项目 ID 已存在', 'err'); return; }
    const projects = oldId
      ? S.config.projects.map(p => p.id === oldId ? { ...p, ...obj } : p)
      : [...S.config.projects, obj];
    const ok = await saveConfig({ ...S.config, projects }, `项目「${obj.name}」已保存`, true);
    if (ok) openProjectsForm(obj.id);
    return;
  }
  // 项目卡片「×」：从配置删除该项目（只移除配置，不动记忆文件）
  const dp = e.target.closest('[data-del-project]');
  if (dp) {
    const id = dp.dataset.delProject;
    if (!confirm(`删除项目「${id}」？\n只移除工作台配置，不删除任何记忆文件。`)) return;
    await saveConfig({ ...S.config, projects: S.config.projects.filter(p => p.id !== id) }, '项目已移除', true);
    openProjectsForm();
    return;
  }
  const del = e.target.closest('[data-del-agent]');
  if (del) {
    const key = del.dataset.delAgent;
    // 未保存的新增卡（data-key 不在已保存配置里）：纯 DOM 元素，直接移除，不走适配器校验
    if (!S.config.agents[key]) {
      del.closest('.agent-card').remove();
      return;
    }
    if (S.config.projects.some(p => p.agent === key)) {
      toast('仍有项目在使用该适配器，不能删除', 'err');
      return;
    }
    if (Object.keys(S.config.agents).length <= 1) {
      toast('最后一个适配器不允许删除', 'err');
      return;
    }
    if (!confirm(`删除适配器「${key}」？\n仅移除工作台配置，不影响任何项目记忆文件。`)) return;
    const agents = { ...S.config.agents };
    delete agents[key];
    await saveConfig({ ...S.config, agents }, `适配器「${S.config.agents[key].label || key}」已删除`, true);
    del.closest('.agent-card').remove();
    return;
  }
  // 点击适配器头部空白处切换收起/展开（按钮分支已在上方各自 return）
  const head = e.target.closest('.agent-head');
  if (head) head.closest('.agent-card').classList.toggle('collapsed');
});

// 项目卡 Agent 适配器切换：派发命令展示行与自动派发开关行跟随重渲染（不支持派发的适配器两行均隐藏，
// 开关同时取消勾选——该状态下勾选无效，避免行隐藏后保存仍报错）
$('#drawer').addEventListener('change', e => {
  const sel = e.target.closest('select[data-f="agent"]');
  if (!sel) return;
  const card = sel.closest('.agent-card');
  if (!card) return;
  const cmd = (S.config.agents[sel.value]?.dispatchCommand || '').trim();
  const row = card.querySelector('[data-dispatch-row]');
  if (row) row.outerHTML = dispatchRow(cmd);
  const ck = card.querySelector('[data-autodispatch-row]');
  if (ck) {
    const checked = !!cmd && card.querySelector('[data-f="autoDispatch"]')?.checked === true;
    ck.outerHTML = autoDispatchRow({ autoDispatch: checked }, !!cmd);
  }
  const ml = card.querySelector('[data-mem-lbl]');
  if (ml) ml.outerHTML = memRootLbl(sel.value); // 记忆目录位置 ⓘ 提示跟随适配器切换（带 memoryHint 的适配器才有）
});

document.documentElement.dataset.theme = localStorage.getItem('pbw-theme') || 'light';

// 顶栏自适应（#34）：JS 精确分配空间。flex 换行决策在收缩之前（收缩救不了断行），
// 且 order 会同时改变视觉序（徽标会被排到按钮右侧），故用计算代替 CSS 贪装：
// 优先单行——副标题按需 ellipsis 截断（下限 SUB_MIN，不硬隐藏）；单行实在塞不下时
// 才给 topbar 挂 .stats-drop 让徽标组整体退第二行居中（第一行 brand+演示/重置+按钮贴右）。
// 徽标视觉序始终保持在按钮左侧（不改动 DOM/order 的默认形态）。
(function () {
  const topbar = document.querySelector('.topbar');
  if (!topbar) return;
  const sub = topbar.querySelector('.brand .sub');
  const stats = topbar.querySelector('.stats');
  const brand = topbar.querySelector('.brand');
  const actions = topbar.querySelector('.top-actions');
  const SUB_MIN = 120; // 副标题可截断下限（px）：低于此不如让徽标退行
  function syncTopbar() {
    if (!sub || !stats) return;
    sub.style.maxWidth = '';
    topbar.classList.remove('stats-drop');
    topbar.classList.remove('actions-wrap');
    if (getComputedStyle(sub).display === 'none') return; // ≤760 手机版式不参与
    const cs = getComputedStyle(topbar);
    const avail = topbar.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const gap = parseFloat(cs.columnGap) || 0;
    const kids = [...topbar.children].filter(el => getComputedStyle(el).display !== 'none');
    const widths = kids.map(el => el.getBoundingClientRect().width);
    const subW = sub.getBoundingClientRect().width;
    const sumNoSub = widths.reduce((s, w) => s + w, 0) - subW;
    const gaps = gap * (kids.length - 1);
    if (sumNoSub + subW + gaps <= avail) return;            // 全量单行，副标题全显
    const slack = avail - sumNoSub - gaps;
    if (slack >= SUB_MIN) {                                  // 单行但需截断副标题
      sub.style.maxWidth = slack + 'px';
      return;
    }
    // 单行塞不下：徽标组退二行，但需保证第一行（其余子项、副标题全显）自身装得下，否则维持自然换行
    const si = kids.indexOf(stats);
    if (si < 0) return;
    const firstRow = widths.reduce((s, w, i) => s + (i === si ? 0 : w), 0) + gap * (kids.length - 2);
    if (firstRow <= avail) topbar.classList.add('stats-drop');
    // 按钮组换到第二行时挂 .actions-wrap：按钮组拉伸铺满第二行剩余宽度（垂直中心差判同行，
    // align-items:center 下同行元素 top 不同不能直接比）
    if (actions && brand) {
      const a = actions.getBoundingClientRect(), b = brand.getBoundingClientRect();
      const wrapped = Math.abs((a.top + a.height / 2) - (b.top + b.height / 2)) > 16;
      topbar.classList.toggle('actions-wrap', wrapped);
    }
  }
  window.__syncTopbar = syncTopbar; // 徽标数据渲染后需重算（首测时 stats 为空宽度失真）
  syncTopbar();
  window.addEventListener('resize', syncTopbar);
  window.addEventListener('load', syncTopbar); // 后到元素兜底
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(syncTopbar);
})();

loadState().then(() => { connectEvents(); startPulse(); setupAuditLoop(); window.__syncTopbar && window.__syncTopbar(); }).catch(e => toast('加载失败：' + e.message, 'err'));
