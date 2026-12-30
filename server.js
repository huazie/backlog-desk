'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFile, execFileSync, exec } = require('child_process');

const PKG_DIR = __dirname;
const PUBLIC_DIR = path.join(PKG_DIR, 'public');
const DEMO_DIR = path.join(PKG_DIR, 'demo');
const DEV_CONFIG = path.join(PKG_DIR, 'config', 'workbench.json');
const DEFAULT_CONFIG = path.join(PKG_DIR, 'config', 'default.json');
const USER_DATA_DIR = path.join(os.homedir(), '.backlog-desk');

// 包目录只读、数据目录可写：运行态产物（配置副本/事件流/备份）统一落 ctx.dataDir。
const ctx = { dataDir: null, configFile: null };
const historyFile = () => path.join(ctx.dataDir, 'history.jsonl');
const backupDirOf = id => path.join(ctx.dataDir, 'backups', id);
const pidFileOf = dataDir => path.join(dataDir, 'bdesk.pid');

const expandHome = v => {
  const s = String(v);
  // ~\ 只在 Windows 是分隔符；POSIX 下反斜杠是普通字符，不能当作家目录前缀
  const homeSep = s === '~' || s.startsWith('~/') || (path.sep === '\\' && s.startsWith('~\\'));
  if (!homeSep) return s;
  return path.join(os.homedir(), s === '~' ? '' : s.slice(2));
};

// 配置可能在 Windows 写、在 POSIX 读：两种平台的绝对路径写法都要识别
const isAbsoluteAny = v => path.isAbsolute(v) || path.win32.isAbsolute(v);

// 沿用目标文件原有的换行风格，避免 Windows 的 CRLF 记忆文件被写成混合换行
const eolOf = text => {
  const crlf = (text.match(/\r\n/g) || []).length;
  const lf = (text.match(/(?<!\r)\n/g) || []).length;
  return crlf > lf ? '\r\n' : '\n';
};

function resolvePaths(opts = {}) {
  ctx.dataDir = path.resolve(expandHome(opts.dataDir || process.env.BACKLOG_HOME ||
    (require.main === module ? PKG_DIR : USER_DATA_DIR)));
  ctx.configFile = opts.config ? path.resolve(expandHome(opts.config))
    : (ctx.dataDir === PKG_DIR && fs.existsSync(DEV_CONFIG)) ? DEV_CONFIG
    : path.join(ctx.dataDir, 'config.json');
}
resolvePaths();

const MARK_BEGIN = '<!-- backlog:begin -->';
const MARK_END = '<!-- backlog:end -->';
const SYNC_BEGIN = '<!-- backlog-sync:begin -->';
const SYNC_END = '<!-- backlog-sync:end -->';
const HEADER_DECL = '> 权威状态：本文件标记区块为改造清单唯一权威状态；长期笔记与日志中的历史清单描述仅为决策留痕，不作为当前待办依据。';
const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
const STATUSES = ['todo', 'doing', 'done', 'removed'];
const STATUS_LABEL = { todo: '待办', doing: '进行中', done: '已完成', removed: '已移除' };
const HEADERS = ['id', 'priority', 'status', 'title', 'note', 'updated'];
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

function localDate(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const today = () => localDate();
function nowText() {
  const d = new Date();
  return `${localDate(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
const hashText = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
const fingerprint = items =>
  hashText(items.map(i => HEADERS.map(k => String(i[k] == null ? '' : i[k])).join('\u0001')).join('\n'));

function json(res, code, data) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', c => {
      buf += c;
      if (buf.length > 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      try { resolve(buf ? JSON.parse(buf) : {}); } catch (e) { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

function loadConfig() {
  const f = ctx.configFile;
  const cfg = JSON.parse(fs.readFileSync(fs.existsSync(f) ? f : DEFAULT_CONFIG, 'utf8'));
  // 仓库内开发配置用相对路径登记兄弟项目，统一以包目录为基准解析，不依赖启动时的 cwd
  if (f === DEV_CONFIG) {
    for (const p of cfg.projects || []) {
      for (const k of ['projectRoot', 'memoryRoot']) {
        const v = String(p[k] == null ? '' : p[k]);
        if (v && !v.startsWith('~') && !isAbsoluteAny(v)) p[k] = path.resolve(PKG_DIR, v);
      }
    }
  }
  return cfg;
}

function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(ctx.configFile), { recursive: true });
  // 开发配置保持相对路径可移植：页面回写的绝对路径还原成相对包目录的写法
  if (ctx.configFile === DEV_CONFIG) {
    for (const p of cfg.projects || []) {
      for (const k of ['projectRoot', 'memoryRoot']) {
        const v = String(p[k] == null ? '' : p[k]);
        if (!v || v.startsWith('~') || !isAbsoluteAny(v)) continue;
        const rel = path.relative(PKG_DIR, v).replace(/\\/g, '/');
        if (rel && !isAbsoluteAny(rel)) p[k] = rel;
      }
    }
  }
  fs.writeFileSync(ctx.configFile, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
}

// 历史用户的 config.json 是安装 / bdesk init 时的内置配置快照：新版本在 default.json 新增内置
// Agent 后，老配置里不会有。启动时按内置配置补齐缺失的适配器——只增不改：已有条目可能是用户
// 改过的（label / dispatchCommand / memoryHint 等），一律保持原样；内置已移除的 Agent 也不删除。
function syncAgentsFromDefault(cfg) {
  if (!fs.existsSync(ctx.configFile)) return null; // 未落盘的配置直接读内置 default.json，无需补齐
  let def;
  try {
    def = JSON.parse(fs.readFileSync(DEFAULT_CONFIG, 'utf8'));
  } catch {
    return null; // 内置配置缺席 / 损坏时跳过同步，不阻塞启动
  }
  cfg.agents = cfg.agents || {};
  const added = Object.keys(def.agents || {}).filter(k => !cfg.agents[k]);
  if (!added.length) return null;
  for (const k of added) cfg.agents[k] = def.agents[k];
  saveConfig(cfg);
  return added;
}

function validateConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') throw new Error('配置格式不正确');
  if (!cfg.agents || typeof cfg.agents !== 'object' || !Object.keys(cfg.agents).length) {
    throw new Error('至少需要一个 Agent 适配器');
  }
  for (const [key, a] of Object.entries(cfg.agents)) {
    // memoryDir 允许空串 = 记忆目录即项目 memoryRoot（dsh 等记忆路径随记忆插件的适配器由项目配置指定）；null/undefined 仍拒绝
    if (a.memoryDir == null || !a.backlogFile) throw new Error(`Agent ${key} 缺少 memoryDir 或 backlogFile`);
    // skillDir 非空时必须是单个目录名（相对用户主目录或项目根的技能根目录，如 .claude）；留空 = 不支持 skill 安装
    if (a.skillDir != null && String(a.skillDir).trim()) {
      if (isAbsoluteAny(String(a.skillDir)) || /[\\/]/.test(String(a.skillDir)) || String(a.skillDir).split(/[\\/]/).includes('..')) {
        throw new Error(`Agent ${key} 的 skillDir 必须是单个目录名（如 .claude）`);
      }
    }
    for (const k of ['memoryDir', 'backlogFile', 'syncFile', 'dailyFile']) {
      if (!a[k]) continue;
      const v = String(a[k]);
      if (isAbsoluteAny(v) || v.split(/[\\/]/).includes('..')) {
        throw new Error(`Agent ${key} 的 ${k} 必须是记忆目录内的相对路径`);
      }
    }
    // dispatchCommand 为空 = 该适配器不支持派发；非空时 prompt 经临时文件传入，必须声明占位符
    const cmd = String(a.dispatchCommand == null ? '' : a.dispatchCommand).trim();
    if (cmd && !cmd.includes('{{PROMPT_FILE}}')) {
      throw new Error(`Agent ${key} 的 dispatchCommand 必须包含 {{PROMPT_FILE}} 占位符`);
    }
  }
  if (!Array.isArray(cfg.projects)) throw new Error('projects 必须是数组');
  const ids = new Set();
  for (const p of cfg.projects) {
    if (!p.id || !p.name || !p.projectRoot || !p.memoryRoot || !p.agent) {
      throw new Error('项目缺少必填字段：id / name / projectRoot / memoryRoot / agent');
    }
    if (ids.has(p.id)) throw new Error(`项目 id 重复：${p.id}`);
    ids.add(p.id);
    if (!cfg.agents[p.agent]) throw new Error(`项目 ${p.id} 引用了不存在的 Agent：${p.agent}`);
    // autoDispatch 默认 false：派发会启动 Agent 改代码，必须项目级显式 opt-in
    p.autoDispatch = p.autoDispatch === true;
    if (p.autoDispatch && !String(cfg.agents[p.agent].dispatchCommand || '').trim()) {
      throw new Error(`项目 ${p.id} 开启了 autoDispatch，但 Agent ${p.agent} 未配置 dispatchCommand`);
    }
    // detailEnabled 默认 true：关闭后该项目不提供「改造详情」入口，且快照构建不抓取/不内嵌真实 diff
    // （分享快照给他人又不想暴露改造内容时关闭）；显式 false 才关，其余一律视为开
    p.detailEnabled = p.detailEnabled !== false;
  }
  return cfg;
}

function agentOf(cfg, p) {
  const a = cfg.agents[p.agent];
  if (!a) throw new Error(`未找到 Agent 适配器：${p.agent}`);
  return a;
}

function projectOf(cfg, id) {
  const p = cfg.projects.find(x => x.id === id);
  if (!p) throw new Error(`项目不存在：${id}`);
  return p;
}

function memoryDirOf(cfg, p) {
  return path.resolve(expandHome(p.memoryRoot), agentOf(cfg, p).memoryDir);
}

function backlogFileOf(cfg, p) {
  return path.join(memoryDirOf(cfg, p), agentOf(cfg, p).backlogFile);
}

function assertInside(base, target) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('路径越界：目标文件不在允许的记忆目录内');
  }
  return path.resolve(target);
}

function escCell(v) {
  return String(v == null ? '' : v).replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

function unescCell(v) {
  return String(v).replace(/\\\|/g, '|').replace(/<br>/g, '\n');
}

function parseBacklog(text) {
  const s = text.indexOf(MARK_BEGIN);
  const e = text.indexOf(MARK_END);
  if (s === -1 || e === -1 || e < s) return { found: false, items: [] };
  const before = text.slice(0, s + MARK_BEGIN.length);
  const after = text.slice(e);
  const items = [];
  for (const line of text.slice(s + MARK_BEGIN.length, e).split(/\r?\n/)) {
    const row = line.trim();
    if (!row.startsWith('|')) continue;
    const cells = row.slice(1, -1).split(/(?<!\\)\|/).map(c => c.trim());
    if (cells.length < HEADERS.length) continue;
    if (cells[0] === 'id' || /^[-: ]+$/.test(cells[0])) continue;
    items.push({
      id: cells[0],
      priority: PRIORITIES.includes(cells[1]) ? cells[1] : 'P2',
      status: STATUSES.includes(cells[2]) ? cells[2] : 'todo',
      title: unescCell(cells[3]),
      note: unescCell(cells[4]),
      updated: cells[5]
    });
  }
  return { found: true, items, before, after };
}

function renderBlock(items) {
  const lines = [
    '',
    '| ' + HEADERS.join(' | ') + ' |',
    '| ' + HEADERS.map(() => '---').join(' | ') + ' |'
  ];
  for (const it of items) {
    lines.push('| ' + [
      it.id, it.priority, it.status,
      escCell(it.title), escCell(it.note), it.updated
    ].join(' | ') + ' |');
  }
  lines.push('');
  return lines.join('\n');
}

function loadItems(cfg, p) {
  const file = backlogFileOf(cfg, p);
  if (!fs.existsSync(file)) return [];
  return parseBacklog(fs.readFileSync(file, 'utf8')).items;
}

/* ---------- 双向事件总线（复用 history.jsonl，兼容旧行） ---------- */

let eventSeq = 0;
function appendEvent(projectId, action, detail, extra = {}) {
  const row = {
    id: `evt-${Date.now().toString(36)}-${(++eventSeq).toString(36)}`,
    time: new Date().toISOString(),
    localTime: nowText(),
    project: projectId,
    source: extra.source || 'workbench',
    action,
    status: extra.status || 'logged',
    item: extra.item || null,
    task: extra.task || null,
    detail
  };
  fs.appendFileSync(historyFile(), JSON.stringify(row) + '\n', 'utf8');
  return row;
}

function readEvents() {
  const histFile = historyFile();
  if (!fs.existsSync(histFile)) return [];
  return fs.readFileSync(histFile, 'utf8').split(/\r?\n/).filter(Boolean).flatMap(line => {
    try {
      const e = JSON.parse(line);
      return [{ ...e, source: e.source || 'workbench', status: e.status || 'logged', id: e.id || null }];
    } catch (_) { return []; }
  });
}

const pendingTasks = () => readEvents().filter(e => e.status === 'pending' && e.task);

// 条目不再满足派发前提（终态 done/removed，或由 doing 退回 todo）时，
// 自动关闭其 pending 任务卡，避免卡片滞留「待派发」
function closeTaskCards(projectId, match, reason) {
  if (typeof match !== 'function') return false;
  const events = readEvents();
  let changed = false;
  for (const e of events) {
    if (e.status === 'pending' && e.task && e.project === projectId && match(e.task)) {
      e.status = 'done';
      e.closedAt = nowText();
      e.closeReason = reason;
      changed = true;
    }
  }
  if (changed) fs.writeFileSync(historyFile(), events.map(e => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  return changed;
}

// 通用判定：按当前清单条目状态判断其 pending 卡是否已失效
// —— 条目不存在 / done / removed 任意一种，或卡片按「转 doing」生成而条目已退回 todo
const staleCardOf = items => {
  const byId = new Map(items.map(i => [String(i.id), i]));
  return task => {
    const it = byId.get(String(task.itemId));
    return !it || it.status === 'done' || it.status === 'removed' ||
      (task.status === 'doing' && it.status === 'todo');
  };
};

/* ---------- 工作台 → Agent 的手动任务卡（只生成，不自动执行） ---------- */

function buildTaskPrompt(cfg, p, it) {
  const a = agentOf(cfg, p);
  return [
    `请按《改造清单协作约定》推进以下改造项。`,
    ``,
    `- 项目：${p.id}`,
    `- 代码根：${p.projectRoot}`,
    `- 记忆根：${p.memoryRoot}`,
    `- 记忆目录：${memoryDirOf(cfg, p)}`,
    `- 改造项：#${it.id} ${it.priority} · ${STATUS_LABEL[it.status] || it.status} · 「${it.title}」`,
    it.note ? `- 说明：${it.note}` : '',
    ``,
    `执行要求：`,
    `1. 先读 记忆目录/改造清单协作约定.md 与 记忆目录/${a.backlogFile}。`,
    `2. 唯一权威源是 ${a.backlogFile} 的 ${MARK_BEGIN} / ${MARK_END} 标记区块；MEMORY.md 末尾状态镜像由工作台维护，不要手写。`,
    `3. 完成后只把该行 status 改为 done、updated 改为今天（本地日期 YYYY-MM-DD），不要删行、不要重排 ID。`,
    `4. 不要自动 commit / push；但代码经指示完成 commit 或 push 的同一轮，必须同步更新该行（commit 后按进度置 done / doing 并在 note 记 hash，push 后复核置 done），不留滞后。`,
    `5. 执行过程可在当天日志 append 一行留痕。`,
    `6. 工作台会自动感知清单变化并刷新看板。`
  ].filter(Boolean).join('\n');
}

function flagOn(cfg, p, key) {
  return cfg[key] !== false && p[key] !== false;
}

function taskFor(cfg, p, action, it, before) {
  if (!flagOn(cfg, p, 'autoTask')) return null;
  const hit = action === 'add' ||
    (action === 'edit' && it.status === 'doing' && (!before || before.status !== 'doing'));
  if (!hit) return null;
  return {
    itemId: String(it.id), title: it.title, priority: it.priority, status: it.status,
    projectRoot: p.projectRoot, memoryRoot: p.memoryRoot,
    memoryDir: memoryDirOf(cfg, p), backlogFile: agentOf(cfg, p).backlogFile,
    prompt: buildTaskPrompt(cfg, p, it)
  };
}

/* ---------- 任务卡派发引擎（spawn Agent CLI，单飞 + 超时 + 日志留痕） ---------- */

const runningDispatch = new Map(); // projectId → { eventId, child, startedAt }
const dispatchQueue = new Map();   // projectId → [eventId, ...] 顺序排队，每项目同时最多 1 个派发进程
const dispatchLogDir = () => path.join(ctx.dataDir, 'dispatch-logs');
const dispatchTimeoutMs = cfg => (Number(cfg.dispatchTimeout) > 0 ? Number(cfg.dispatchTimeout) : 30 * 60 * 1000);
const dispatchSupported = (cfg, p) => !!String(agentOf(cfg, p).dispatchCommand || '').trim();

function patchCard(eventId, patch) {
  const events = readEvents();
  const e = events.find(x => x.id === eventId);
  if (!e) return null;
  Object.assign(e, patch);
  fs.writeFileSync(historyFile(), events.map(x => JSON.stringify(x)).join('\n') + '\n', 'utf8');
  broadcast({ type: 'change', project: e.project, source: 'workbench', dispatch: true });
  return e;
}

function killTree(child) {
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else if (child.pid) {
      process.kill(-child.pid, 'SIGKILL'); // POSIX detached 建立的进程组，整树终止
    }
  } catch (_) { /* 进程可能已自行退出 */ }
}

function runDispatch(projectId, eventId) {
  const cfg = loadConfig();
  const p = projectOf(cfg, projectId);
  const event = readEvents().find(x => x.id === eventId);
  if (!event || !event.task || event.dispatchState === 'dispatching') {
    return { skipped: true };
  }
  const promptFile = path.join(dispatchLogDir(), `${eventId}.prompt.md`);
  fs.mkdirSync(dispatchLogDir(), { recursive: true });
  fs.writeFileSync(promptFile, String(event.task.prompt || ''), 'utf8');
  const cmd = String(agentOf(cfg, p).dispatchCommand).trim()
    .replace(/\{\{PROMPT_FILE\}\}/g, promptFile)
    .replace(/\{\{PROJECT_ROOT\}\}/g, p.projectRoot)
    .replace(/\{\{MEMORY_DIR\}\}/g, memoryDirOf(cfg, p));
  const logFile = path.join(dispatchLogDir(), `${eventId}.log`);
  const startedAt = Date.now();
  // POSIX detached + 进程组：超时可整树击杀；Windows 走 taskkill /T /F
  const child = spawn(cmd, {
    shell: true, cwd: p.projectRoot,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const out = fs.createWriteStream(logFile);
  child.stdout.pipe(out);
  child.stderr.pipe(out);
  runningDispatch.set(projectId, { eventId, child, startedAt });
  patchCard(eventId, { dispatchState: 'dispatching', startedAt: new Date(startedAt).toISOString(), logFile, dispatchError: null });
  appendEvent(projectId, 'dispatch-start', { itemId: event.task.itemId, cmd }, { status: 'logged' });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; killTree(child); }, dispatchTimeoutMs(cfg));
  child.on('close', (code, signal) => {
    clearTimeout(timer);
    out.end();
    runningDispatch.delete(projectId);
    const duration = Math.round((Date.now() - startedAt) / 1000);
    if (!timedOut && code === 0) {
      patchCard(eventId, { status: 'dispatched', dispatchState: 'dispatched', exitCode: 0, duration, closedAt: nowText() });
      appendEvent(projectId, 'dispatch-done', { itemId: event.task.itemId, exitCode: 0, duration, logFile }, { status: 'logged' });
    } else {
      const tmo = dispatchTimeoutMs(cfg);
      const tmoText = tmo >= 60000 ? `${Math.round(tmo / 60000)} 分钟` : `${Math.round(tmo / 1000)} 秒`;
      const error = timedOut
        ? `派发超时（超过 ${tmoText}），已强杀进程树，可重试`
        : `派发进程异常退出（退出码 ${code}${signal ? `，信号 ${signal}` : ''}），详见派发日志，可重试`;
      patchCard(eventId, { status: 'pending', dispatchState: 'failed', exitCode: code, duration, dispatchError: error });
      appendEvent(projectId, 'dispatch-failed', { itemId: event.task.itemId, exitCode: code, duration, error, logFile }, { status: 'logged' });
    }
    // 单飞排空：该项目下一个排队卡
    const q = dispatchQueue.get(projectId);
    if (q && q.length) {
      const next = q.shift();
      if (!q.length) dispatchQueue.delete(projectId);
      const e = readEvents().find(x => x.id === next);
      if (e && e.status === 'pending' && e.task) runDispatch(projectId, next);
    }
  });
  return { queued: false };
}

function dispatchTaskCard(projectId, eventId) {
  if (runningDispatch.has(projectId)) {
    const q = dispatchQueue.get(projectId) || [];
    if (!q.includes(eventId)) q.push(eventId);
    dispatchQueue.set(projectId, q);
    patchCard(eventId, { dispatchState: 'queued', dispatchError: null });
    return { queued: true };
  }
  return runDispatch(projectId, eventId);
}

function maybeAutoDispatch(cfg, p, row) {
  if (!row || !row.task || p.autoDispatch !== true || !dispatchSupported(cfg, p)) return;
  dispatchTaskCard(p.id, row.id);
}

/* ---------- 写回与记忆同步 ---------- */

const selfWrites = new Map();
function markSelfWrite(file) {
  try { selfWrites.set(path.resolve(file), hashText(fs.readFileSync(file))); } catch (_) { /* 文件不存在则跳过 */ }
}
function isSelfWrite(file) {
  const expected = selfWrites.get(path.resolve(file));
  if (!expected) return false;
  try { return hashText(fs.readFileSync(file)) === expected; } catch (_) { return false; }
}

let backupSeq = 0;
function backupFile(file, p, tag) {
  // 首次建立镜像时源文件可能尚不存在（如新项目的 MEMORY.md），无内容可备份则跳过
  if (!fs.existsSync(file)) return;
  const bakDir = backupDirOf(p.id);
  fs.mkdirSync(bakDir, { recursive: true });
  // 同毫秒连续写盘会撞名，加序号保证每次写前备份都独立留存
  const name = `${Date.now()}-${String(++backupSeq).padStart(3, '0')}_${tag}_${path.basename(file)}`;
  fs.copyFileSync(file, path.join(bakDir, name));
  const baks = fs.readdirSync(bakDir).filter(n => n.endsWith('.md')).sort();
  while (baks.length > 30) fs.unlinkSync(path.join(bakDir, baks.shift()));
}

function backlogMtime(cfg, p) {
  const f = backlogFileOf(cfg, p);
  return fs.existsSync(f) ? fs.statSync(f).mtimeMs : null;
}

function atomicWrite(file, text) {
  const tmp = file + '.tmp';
  const eol = fs.existsSync(file) ? eolOf(fs.readFileSync(file, 'utf8')) : '\n';
  fs.writeFileSync(tmp, eol === '\r\n' ? text.replace(/\r?\n/g, '\r\n') : text, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    if (fs.existsSync(tmp)) {
      fs.writeFileSync(file, fs.readFileSync(tmp));
      fs.unlinkSync(tmp);
    } else {
      throw e;
    }
  }
  markSelfWrite(file);
}

function syncEnabled(cfg, p) {
  return cfg.syncToMemory !== false && p.syncToMemory !== false;
}

function syncTargets(cfg, p) {
  const a = agentOf(cfg, p);
  const dir = memoryDirOf(cfg, p);
  const ctxName = a.syncFile || (a.contextFiles || [])[0] || null;
  const dailyName = String(a.dailyFile || '{date}.md').replace('{date}', today());
  return {
    context: ctxName ? assertInside(dir, path.join(dir, ctxName)) : null,
    daily: assertInside(dir, path.join(dir, dailyName)),
    ctxName,
    backlogName: a.backlogFile
  };
}

function ensureBacklogHeader(cfg, p) {
  const file = assertInside(memoryDirOf(cfg, p), backlogFileOf(cfg, p));
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  if (text.includes(HEADER_DECL)) return;
  const at = text.indexOf('> 最近同步：');
  let next;
  if (at !== -1) {
    const lineEnd = text.indexOf('\n', at);
    next = text.slice(0, lineEnd + 1) + HEADER_DECL + '\n' + text.slice(lineEnd + 1);
  } else {
    next = HEADER_DECL + '\n' + text;
  }
  backupFile(file, p, 'header');
  atomicWrite(file, next);
}

function renderMirror(cfg, p, items) {
  const count = s => items.filter(i => i.status === s).length;
  const lines = [
    SYNC_BEGIN,
    '## 改造清单 · 当前状态镜像（工作台自动维护）',
    '',
    `> 最后同步：${nowText()} ｜ 唯一权威源：同目录 \`${agentOf(cfg, p).backlogFile}\` 的 \`${MARK_BEGIN}\` / \`${MARK_END}\` 区块。`,
    '> 本文件上方所有历史清单条目（含降级、移除等决策）仅为当时的留痕；其中优先级与待办状态一律以本区块及权威源为准，不得据此重新列为待办。',
    `> 汇总：共 ${items.length} 项 ｜ 待办 ${count('todo')} ｜ 进行中 ${count('doing')} ｜ 已完成 ${count('done')} ｜ 已移除 ${count('removed')}。`,
    `> 清单指纹：\`${fingerprint(items)}\`（工作台自动维护，用于检测外部改动后镜像是否滞后）。`,
    '',
    '| # | 优先级 | 状态 | 改造项 |',
    '| --- | --- | --- | --- |'
  ];
  for (const it of items) {
    lines.push(`| ${it.id} | ${it.priority} | ${STATUS_LABEL[it.status] || it.status} | ${escCell(it.title)} |`);
  }
  lines.push('', SYNC_END, '');
  return lines.join('\n');
}

function writeMirror(cfg, p, items, file) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : `# 项目长期笔记（${p.name}）\n`;
  const block = renderMirror(cfg, p, items);
  const s = text.indexOf(SYNC_BEGIN);
  const e = text.indexOf(SYNC_END);
  const next = (s !== -1 && e !== -1 && e > s)
    ? text.slice(0, s) + block.trimEnd() + text.slice(e + SYNC_END.length)
    : text.replace(/\s*$/, '') + '\n\n' + block;
  backupFile(file, p, 'context');
  atomicWrite(file, next);
}

function driftOf(cfg, p, items) {
  try {
    const t = syncTargets(cfg, p);
    if (!t.context || !fs.existsSync(t.context)) return 'missing';
    const m = fs.readFileSync(t.context, 'utf8').match(/^> 清单指纹：`([0-9a-f]{16})`/m);
    if (!m) return 'unknown';
    return m[1] === fingerprint(items) ? false : true;
  } catch (_) { return 'unknown'; }
}

function describeChange(change) {
  const { action, item, before } = change;
  const label = it => `#${it.id}「${it.title}」`;
  if (action === 'add') return `新增 ${label(item)}（${item.priority} · ${STATUS_LABEL[item.status]}）`;
  if (action === 'resync') return `按 \`${change.backlogName}\` 校准状态镜像（共 ${change.total} 项）`;
  if (action === 'external') return `检测到 Agent 或手工直接改动 \`${change.backlogName}\`（共 ${change.total} 项），工作台已按唯一权威源自动校准状态镜像`;
  if (action === 'hard-delete') return `${label(item)} **彻底删除**`;
  if (action === 'soft-delete') return `${label(item)} 标记为**已移除**（${item.priority}）`;
  if (action === 'edit' && change.tag === 'audit-lag')
    return `稽核滞后回填：${label(item)} 说明按 git 事实补写「已推送」（${change.tagHash || 'hash'} 已在远端）`;
  if (action === 'edit' && change.tag === 'audit-contradict')
    return `稽核矛盾清理：${label(item)} 说明删窗口内陈旧态词（${change.tagHash || 'hash'} 事实已推送）`;
  const parts = [];
  for (const k of ['priority', 'status', 'title', 'note']) {
    if (!before || before[k] === item[k]) continue;
    if (k === 'priority') parts.push(`优先级 ${before[k]} → ${item[k]}`);
    else if (k === 'status') parts.push(`状态 ${STATUS_LABEL[before[k]] || before[k]} → ${STATUS_LABEL[item[k]] || item[k]}`);
    else parts.push(k === 'title' ? '标题更新' : '说明更新');
  }
  return `${label(item)} ${parts.length ? parts.join('、') : '内容更新'}`;
}

function appendDailyLog(file, line) {
  let prefix = '';
  let eol = '\n';
  if (!fs.existsSync(file)) prefix = `# ${today()}\n\n`;
  else {
    const text = fs.readFileSync(file, 'utf8');
    eol = eolOf(text);
    if (text.length && !text.endsWith('\n')) prefix = '\n';
  }
  fs.appendFileSync(file, (prefix + line + '\n').replace(/\n/g, eol), 'utf8');
  markSelfWrite(file);
}

function syncMemory(cfg, p, items, change) {
  const out = { enabled: false, context: false, daily: false, files: [], warning: null };
  if (!syncEnabled(cfg, p)) return out;
  out.enabled = true;
  try {
    const t = syncTargets(cfg, p);
    ensureBacklogHeader(cfg, p);
    const note = t.context
      ? `当前状态以 \`${t.backlogName}\` 与 \`${t.ctxName}\` 末尾的「改造清单 · 当前状态镜像」为准；本文件上方历史条目中的优先级与待办描述不再作为依据。`
      : `当前状态以 \`${t.backlogName}\` 为准；本文件上方历史条目中的优先级与待办描述不再作为依据。`;
    const line = `- [工作台 ${nowText()}] 改造清单变更：${describeChange(change)}。${note}`;
    if (t.context) {
      writeMirror(cfg, p, items, t.context);
      out.context = true;
      out.files.push(t.context);
    }
    appendDailyLog(t.daily, line);
    out.daily = true;
    out.files.push(t.daily);
  } catch (e) {
    out.warning = e.message;
  }
  return out;
}

function writeBacklog(cfg, p, items, expectedMtime) {
  const file = assertInside(memoryDirOf(cfg, p), backlogFileOf(cfg, p));
  const exists = fs.existsSync(file);
  let text;

  if (exists) {
    const stat = fs.statSync(file);
    if (expectedMtime != null && Math.abs(stat.mtimeMs - Number(expectedMtime)) > 2) {
      const err = new Error('清单文件已被外部修改，请先点「刷新」重新读取再编辑');
      err.code = 'CONFLICT';
      throw err;
    }
    text = fs.readFileSync(file, 'utf8');
    backupFile(file, p, 'backlog');
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    text = `# 改造清单 · ${p.name}\n\n> 由「改造清单台 · Backlog Desk」维护；标记区块内请勿手工改格式。\n> 最近同步：${today()}\n\n${MARK_BEGIN}\n${MARK_END}\n`;
  }

  const parsed = parseBacklog(text);
  const before = parsed.found ? parsed.before : text.trimEnd() + '\n\n' + MARK_BEGIN;
  const after = parsed.found ? parsed.after : MARK_END + '\n';
  const next = before + renderBlock(items) + after;

  atomicWrite(file, next);
  return fs.statSync(file).mtimeMs;
}

/* ---------- 文件监听：区分「工作台自写」与「Agent 外部写」 ---------- */

const watchers = new Map();
const debounceTimers = new Map();
const lastExternalFp = new Map();
const sseClients = new Set();
const watchWarnings = [];

function baselineForDir(cfg, dir) {
  for (const p of cfg.projects) {
    let d;
    try { d = path.resolve(memoryDirOf(cfg, p)); } catch (_) { continue; }
    if (d !== path.resolve(dir)) continue;
    const file = backlogFileOf(cfg, p);
    if (fs.existsSync(file)) markSelfWrite(file);
    try {
      const t = syncTargets(cfg, p);
      if (t.context && fs.existsSync(t.context)) markSelfWrite(t.context);
      if (t.daily && fs.existsSync(t.daily)) markSelfWrite(t.daily);
    } catch (_) { /* 配置异常由校验层处理 */ }
    lastExternalFp.set(p.id, fingerprint(loadItems(cfg, p)));
  }
}

function setupWatchers(cfg) {
  const dirs = new Set();
  for (const p of cfg.projects) {
    try {
      const d = memoryDirOf(cfg, p);
      if (fs.existsSync(d)) dirs.add(path.resolve(d));
    } catch (_) { /* 跳过配置异常的项目 */ }
  }
  for (const [dir, w] of watchers) {
    if (!dirs.has(dir)) {
      try { w.close(); } catch (_) { /* 已关闭 */ }
      watchers.delete(dir);
    }
  }
  if (cfg.autoWatch === false) {
    for (const [dir, w] of watchers) {
      try { w.close(); } catch (_) { /* 已关闭 */ }
      watchers.delete(dir);
    }
    return;
  }
  for (const dir of dirs) {
    if (watchers.has(dir)) continue;
    baselineForDir(cfg, dir);
    try {
      const w = fs.watch(dir, { persistent: false }, () => scheduleCheck(dir));
      w.on('error', e => watchWarnings.push(`${dir}: ${e.message}`));
      watchers.set(dir, w);
    } catch (e) {
      watchWarnings.push(`${dir}: ${e.message}`);
    }
  }
}

function broadcast(payload) {
  const chunk = `data: ${JSON.stringify(payload)}\n\n`;
  for (const c of sseClients) {
    try { c.write(chunk); } catch (_) { sseClients.delete(c); }
  }
}

function scheduleCheck(dir) {
  clearTimeout(debounceTimers.get(dir));
  debounceTimers.set(dir, setTimeout(() => {
    try { checkDir(dir); } catch (e) { watchWarnings.push(`检查失败 ${dir}: ${e.message}`); }
  }, 500));
}

function handleExternalChange(cfg, p, items, fp) {
  const shouldCalibrate = flagOn(cfg, p, 'autoCalibrate') && syncEnabled(cfg, p);
  let sync = null;
  if (shouldCalibrate) {
    sync = syncMemory(cfg, p, items, {
      action: 'external', total: items.length, backlogName: agentOf(cfg, p).backlogFile
    });
    markSelfWrite(backlogFileOf(cfg, p));
    try {
      const t = syncTargets(cfg, p);
      if (t.context) markSelfWrite(t.context);
      if (t.daily) markSelfWrite(t.daily);
    } catch (_) { /* 已由 sync 返回 warning */ }
  }
  closeTaskCards(p.id, staleCardOf(items), 'item-not-doing');
  appendEvent(p.id, 'external-change', {
    count: items.length, fingerprint: fp, files: sync ? sync.files.length : 0
  }, { source: 'agent' });
  broadcast({
    type: 'change', project: p.id, source: 'agent', items: items.length,
    calibrated: !!(shouldCalibrate && sync && sync.context && sync.daily),
    warning: sync && sync.warning || null,
    drift: driftOf(cfg, p, items)
  });
}

function checkDir(dir) {
  const cfg = loadConfig();
  if (cfg.autoWatch === false) return;
  for (const p of cfg.projects) {
    if (p.autoWatch === false) continue;
    let d;
    try { d = path.resolve(memoryDirOf(cfg, p)); } catch (_) { continue; }
    if (d !== path.resolve(dir)) continue;
    const file = backlogFileOf(cfg, p);
    if (!fs.existsSync(file) || isSelfWrite(file)) continue;
    const parsed = parseBacklog(fs.readFileSync(file, 'utf8'));
    if (!parsed.found) {
      markSelfWrite(file);
      broadcast({ type: 'warning', project: p.id, message: '清单标记区块解析失败，已跳过自动校准' });
      continue;
    }
    markSelfWrite(file);
    const fp = fingerprint(parsed.items);
    if (lastExternalFp.get(p.id) === fp) continue;
    lastExternalFp.set(p.id, fp);
    handleExternalChange(cfg, p, parsed.items, fp);
  }
}

/* ---------- 状态与视图 ---------- */

function projectState(cfg, p) {
  const memDir = memoryDirOf(cfg, p);
  const file = path.join(memDir, agentOf(cfg, p).backlogFile);
  // 视图层路径统一为原生绝对路径（与 backlogPath 的 path.join 形态一致，展示与磁盘实物一致）；
  // 配置串中的 ~/ 占位符仅在此展开展示，编辑表单走 config 原串不受影响
  const projRootAbs = path.resolve(expandHome(p.projectRoot));
  const memRootAbs = path.resolve(expandHome(p.memoryRoot));
  const state = {
    id: p.id,
    name: p.name,
    projectRoot: projRootAbs,
    memoryRoot: memRootAbs,
    agent: p.agent,
    agentLabel: agentOf(cfg, p).label || p.agent,
    detailEnabled: p.detailEnabled !== false, // 「查看改造详情」开关透传给前端徽标渲染
    backlogPath: file,
    health: {
      projectRoot: fs.existsSync(projRootAbs),
      memoryRoot: fs.existsSync(memRootAbs),
      memoryDir: fs.existsSync(memDir),
      backlogFile: fs.existsSync(file)
    },
    mtime: null,
    items: [],
    sync: { enabled: syncEnabled(cfg, p), context: null, daily: null, lastSync: null, error: null },
    track: { watch: flagOn(cfg, p, 'autoWatch'), calibrate: flagOn(cfg, p, 'autoCalibrate'), drift: 'unknown', fingerprint: null },
    dispatch: { supported: dispatchSupported(cfg, p), auto: p.autoDispatch === true }
  };
  try {
    const t = syncTargets(cfg, p);
    state.sync.context = t.context;
    state.sync.daily = t.daily;
    if (t.context && fs.existsSync(t.context)) {
      const m = fs.readFileSync(t.context, 'utf8').match(/^> 最后同步：(.+?) ｜/m);
      if (m) state.sync.lastSync = m[1];
    }
  } catch (e) {
    state.sync.error = e.message;
  }
  if (fs.existsSync(file)) {
    state.mtime = fs.statSync(file).mtimeMs;
    state.items = parseBacklog(fs.readFileSync(file, 'utf8')).items;
  }
  state.track.fingerprint = fingerprint(state.items);
  state.track.drift = driftOf(cfg, p, state.items);
  return state;
}

function memoryView(cfg, p) {
  const a = agentOf(cfg, p);
  const dir = memoryDirOf(cfg, p);
  const view = { project: p.id, memoryDir: dir, contextFiles: [], dailyLogs: [] };
  if (!fs.existsSync(dir)) return view;

  for (const name of (a.contextFiles || [])) {
    const fp = assertInside(dir, path.join(dir, name));
    if (fs.existsSync(fp)) {
      view.contextFiles.push({ name, content: fs.readFileSync(fp, 'utf8') });
    }
  }

  let pattern;
  try {
    pattern = new RegExp(a.dailyPattern || '^\\d{4}-\\d{2}-\\d{2}\\.md$');
  } catch (e) {
    pattern = /^\d{4}-\d{2}-\d{2}\.md$/;
  }
  const logs = fs.readdirSync(dir).filter(n => pattern.test(n)).sort().reverse().slice(0, 5);
  for (const name of logs) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    const lines = text.split(/\r?\n/).filter(Boolean);
    view.dailyLogs.push({
      name,
      headings: lines.filter(l => /^##\s+/.test(l)).map(l => l.replace(/^##\s+/, '')),
      lines: lines.length,
      excerpt: text.slice(0, 500),
      tail: lines.slice(-5).join('\n')
    });
  }
  return view;
}

function serveStatic(pathname, res) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  // demo/** → 包内 demo/ 脱敏示例（只读）：演示态前端运行时 fetch 源文件，无预生成数据
  let base = PUBLIC_DIR, sub = rel;
  if (rel === 'demo' || rel.startsWith('demo/')) {
    base = DEMO_DIR;
    sub = rel === 'demo' ? '' : rel.slice('demo/'.length);
  }
  const file = path.resolve(base, sub);
  if (!file.startsWith(base + path.sep)) return json(res, 403, { ok: false, error: '禁止访问' });
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return json(res, 404, { ok: false, error: '文件不存在' });
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-store'
  });
  res.end(fs.readFileSync(file));
}

/* ---------- 留痕稽核（页面自稽核）：note commit 留痕表述 vs git 事实 ---------- */
// git spawn 在 Windows 上有宿主进程级坏态：node 进程会随机进入「spawn 子进程永久失败（exit 5）」
// 且不可恢复（与 spawn 次数/并发/时长无关，根因在系统层）。故 server 自身不 spawn git，全部 git
// 调用经专职 worker 子进程（git-verify-worker.js，stdio 行协议）隔离执行；worker 连续失败自杀、
// server 检测 exit 自动重生——新进程链 spawn 能力天然恢复，坏态自愈闭环。
// 批量校验每轮仅 3 次 spawn：exists 用 cat-file --batch-check 一次进程判定全部；pushed 全集与
// #N 引用映射（#73）用 branch -r + git log（%H+%s）一次取得后内存比对。
const verifyCache = new Map(); // 判定结果短 TTL 缓存：git 事实查询成本高（每 hash 2~3 次子进程），30s 内复用；push 后本地 origin/* 即时前进，TTL 过期后下次查询即反映新事实。key: <codeRoot>::<hash小写> → { at, v }；仅缓存可信结论（usable:true）
const VERIFY_TTL = 30 * 1000;
const revSetCache = new Map(); // key: <codeRoot> → { at, set: Set<全hash>, refs: {N: hash} } 远端可达全集与 #N 引用映射

const WORKER_FILE = path.join(__dirname, 'git-verify-worker.js');
let verifyWorker = null;
const workerPending = new Map(); // id → { resolve, reject, timer }
let workerSeq = 0;

function spawnVerifyWorker() {
  const proc = spawn(process.execPath, [WORKER_FILE], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const w = { proc, buf: '' };
  proc.stdout.on('data', chunk => {
    w.buf += chunk;
    let idx;
    while ((idx = w.buf.indexOf('\n')) >= 0) {
      const line = w.buf.slice(0, idx);
      w.buf = w.buf.slice(idx + 1);
      let msg;
      try { msg = JSON.parse(line); } catch (_) { continue; }
      const p = workerPending.get(msg.id);
      if (p) { workerPending.delete(msg.id); clearTimeout(p.timer); p.resolve(msg); }
    }
  });
  proc.on('exit', () => {
    for (const [, p] of workerPending) { clearTimeout(p.timer); p.reject(new Error('worker exited')); }
    workerPending.clear();
    if (verifyWorker === w) verifyWorker = null; // 下次调用自动重生
  });
  verifyWorker = w;
  return w;
}

function workerRun(root, args, input) {
  return new Promise((resolve, reject) => {
    if (!verifyWorker || verifyWorker.proc.exitCode !== null) spawnVerifyWorker();
    const id = ++workerSeq;
    const timer = setTimeout(() => {
      if (workerPending.delete(id)) { try { verifyWorker.proc.kill(); } catch (_) {} reject(new Error('worker timeout')); }
    }, 25000);
    workerPending.set(id, { resolve, reject, timer });
    verifyWorker.proc.stdin.write(JSON.stringify({ id, root, args, input: input || '' }) + '\n');
  });
}

async function gitRun(root, args, input) {
  // worker 偶发单次失败（128 以外）重试一次；worker 退出/超时（坏态自杀）→ respawn 后重试一次
  try {
    const r = await workerRun(root, args, input);
    if (r.ok || r.code === 128) return r;
    return await workerRun(root, args, input);
  } catch (_) {
    try { return await workerRun(root, args, input); } catch (_) { return { ok: false, code: 1, stdout: '' }; }
  }
}

// 远端可达 commit 全集 + #N 引用映射（#73，与 hash 无关，30s TTL）——branch -r + git log 共 2 次 spawn；
// log 一次同时产出全集（%H）与 subject（%s），替代原 rev-list 省一次进程
async function remoteCommitInfo(root) {
  const key = path.resolve(root);
  const hit = revSetCache.get(key);
  if (hit && Date.now() - hit.at < VERIFY_TTL) return hit;
  const tips = await gitRun(root, ['branch', '-r', '--format=%(objectname)']);
  if (!tips.ok) throw new Error('branch -r 失败');
  const tipHashes = tips.stdout.split('\n').map(s => s.trim()).filter(s => /^[0-9a-f]{40}$/.test(s));
  const set = new Set();
  const refs = {}; // #N → 首个引用该编号的远端 commit 全 hash（log 新在前，即最新引用）
  if (tipHashes.length) {
    const rl = await gitRun(root, ['log', ...tipHashes, '--format=%H%x1f%s']);
    if (!rl.ok) throw new Error('git log 失败');
    for (const line of rl.stdout.split('\n')) {
      const i = line.indexOf('\x1f');
      if (i <= 0) continue;
      const h = line.slice(0, i);
      if (!/^[0-9a-f]{40}$/.test(h)) continue;
      set.add(h);
      const m = line.slice(i + 1).match(/[（(]#(\d+)[）)]/); // （#N）引用：全角/半角括号两种历史格式
      if (m && !refs[m[1]]) refs[m[1]] = h;
    }
  }
  const info = { at: Date.now(), set, refs };
  revSetCache.set(key, info);
  return info;
}

async function verifyBatch(root, hashes) {
  const rootKey = path.resolve(root);
  const out = {};
  const todo = [];
  for (const h of hashes) {
    const hl = h.toLowerCase();
    const hit = verifyCache.get(rootKey + '::' + hl);
    if (hit && Date.now() - hit.at < VERIFY_TTL) out[hl] = hit.v;
    else todo.push(hl);
  }
  // 远端全集与 #N 引用映射：即使 hash 全部命中缓存也需返回 refs（#73 引用稽核依赖），服务端缓存兜底成本低
  let remote = null;
  try { remote = await remoteCommitInfo(root); } catch (_) {}
  const refs = remote ? remote.refs : null;
  if (!todo.length) return { results: out, refs };
  const uniq = [...new Set(todo)];
  const unusable = { usable: false, exists: false, pushed: false };
  // 1) exists：batch-check 一次进程判定全部（输入 `<hash>\n`，输出 `<hash> <type> <size>` / `<hash> missing`），
  //    兼作仓库可用性探测——整体失败即 git 不可用
  const bc = await gitRun(root, ['cat-file', '--batch-check'], uniq.join('\n') + '\n');
  if (!bc.ok) return { results: Object.fromEntries(uniq.map(h => [h, unusable])), refs }; // 结果不可信，不缓存（前端重试自愈）
  const existsMap = {}; // 键为全 hash（batch-check 对可解析的缩写输入回显 40 位全 hash；无法解析的对象原样回显）
  for (const line of bc.stdout.split('\n')) {
    const m = line.match(/^(\S+)\s+(missing|\S+)(?:\s+\d+)?\s*$/);
    if (m) existsMap[m[1].toLowerCase()] = m[2] !== 'missing';
  }
  // 2) pushed：远端可达全集比对（短 hash 前缀匹配）；refs 已随上方查询取得
  for (const h of uniq) {
    let exists = false;
    for (const k of Object.keys(existsMap)) if (k.startsWith(h)) { exists = existsMap[k]; break; }
    let v;
    if (!exists) v = { usable: true, exists: false, pushed: false };
    else if (!remote) v = { usable: false, exists: true, pushed: false };
    else {
      let pushed = false;
      for (const x of remote.set) if (x.startsWith(h)) { pushed = true; break; }
      v = { usable: true, exists: true, pushed };
    }
    if (v.usable) verifyCache.set(rootKey + '::' + h, { at: Date.now(), v });
    out[h] = v;
  }
  return { results: out, refs }; // refs 无 hash 时也返回（#73 引用稽核依赖），远端不可得时为 null
}

// #76 跨仓留痕探测：hash 在本项目代码根查无但存在于其他 git 仓 → 结果标注 cross（留痕真实、
// 只是 commit 落在其他仓库，前端降级为中性提示而非失实警示）。探测范围：其他已登记项目代码根
// （标注 pid）、当前根的父仓链（如 themes/diversity → huazie.github.io）、同级 git 仓
// （如 backlog-desk → huazie.github.io，标注目录名）；探测结论 30s 缓存
const crossCache = new Map(); // repoRoot::hash → { at, label|null }
function crossRepoScope(cur, cfg) {
  const seen = new Set([cur]);
  const repos = []; // [repoRoot, label]
  const add = (r, label) => { if (r && !seen.has(r)) { seen.add(r); repos.push([r, label]); } };
  for (const p of (cfg.projects || [])) {
    try { add(path.resolve(expandHome(p.projectRoot)), p.id); } catch (_) {}
  }
  for (let up = path.dirname(cur), i = 0; i < 4 && up !== path.parse(up).root; i++, up = path.dirname(up)) {
    if (fs.existsSync(path.join(up, '.git'))) { add(up, path.basename(up)); break; } // 最近 enclosing 仓
  }
  const sibDir = path.dirname(cur);
  try {
    for (const f of fs.readdirSync(sibDir)) {
      const r = path.join(sibDir, f);
      try { if (fs.statSync(r).isDirectory()) add(r, f); } catch (_) {}
    }
  } catch (_) {}
  return repos;
}
async function crossRepoProbe(missing, currentRoot, cfg) {
  const cross = {};
  for (const h of missing) {
    for (const [r, label] of crossRepoScope(path.resolve(currentRoot), cfg)) {
      const key = r + '::' + h;
      const c = crossCache.get(key);
      if (c && Date.now() - c.at < VERIFY_TTL) { if (c.pid) { cross[h] = c.pid; break; } continue; }
      const bc = await gitRun(r, ['cat-file', '--batch-check'], h + '\n');
      let found = false;
      if (bc.ok) {
        for (const line of bc.stdout.split('\n')) {
          const m = line.match(/^(\S+)\s+(missing|\S+)(?:\s+\d+)?\s*$/);
          if (m && m[1].startsWith(h) && m[2] !== 'missing') { found = true; break; }
        }
      }
      crossCache.set(key, { at: Date.now(), pid: found ? label : null });
      if (found) { cross[h] = label; break; }
    }
  }
  return cross;
}

// #90 改造详情：只读 git show（经 worker 隔离），供前端「改造详情」抽屉展示真实 diff。
// hash 白名单校验在路由层；patch 200KB 截断（行边界对齐），二进制文件由 numstat 的 -/- 标记、
// patch 内 "Binary files ... differ" 行前端按元信息着色；查无时复用 #76 跨仓范围找一圈（cross 标注）
const DETAIL_PATCH_LIMIT = 200 * 1024;
async function commitShow(repoRoot, hash) {
  // core.quotePath=false：中文等非 ASCII 路径保持原样输出，numstat 文件名与 diff --git 头才能对上（前端按文件切片依赖）
  const r = await gitRun(repoRoot, ['-c', 'core.quotePath=false', 'show', '--format=%H%x1f%an%x1f%ci%x1f%s', '--numstat', hash]);
  if (!r.ok) return { code: r.code, usable: false };
  const lines = r.stdout.split('\n');
  const head = (lines[0] || '').split('\x1f');
  if (head.length < 4 || !/^[0-9a-f]{40}$/.test(head[0])) return { code: 1, usable: false };
  const files = [];
  for (const l of lines.slice(1)) {
    const m = l.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
    if (m) files.push({ add: m[1], del: m[2], path: m[3] });
  }
  const p = await gitRun(repoRoot, ['-c', 'core.quotePath=false', 'show', '--format=', '--patch', '--unified=2', hash]);
  let patch = p.ok ? p.stdout : '';
  let truncated = false;
  if (patch.length > DETAIL_PATCH_LIMIT) {
    patch = patch.slice(0, DETAIL_PATCH_LIMIT);
    const nl = patch.lastIndexOf('\n');
    if (nl > 0) patch = patch.slice(0, nl + 1);
    truncated = true;
  }
  return { usable: true, meta: { hash: head[0], author: head[1], date: head[2], subject: head[3] }, files, patch, truncated };
}
async function commitSiblings(repoRoot, n, anchorHash) {
  // 本次改造关联提交：commit message 带 （#N）/（#N）两种历史括号格式（与 refs 映射同口径），新在前，30 条封顶。
  // level 分级：标题匹配或主锚 = primary（主要改造）；仅正文提及 = secondary（次要引用）
  if (!n) return [];
  const g = await gitRun(repoRoot, ['log', '--format=%H%x1f%s%x1f%ci%x1f%B%x1e', '-30', '--extended-regexp', '--grep', `[（(]#${n}[）)]`]);
  if (!g.ok) return [];
  const anchor = String(anchorHash || '').toLowerCase();
  const subjRe = new RegExp(`[（(]#${n}[）)]`);
  return g.stdout.split('\x1e').map(b => b.trim()).filter(Boolean).map(b => {
    const [hash, subject, date] = b.split('\x1f');
    return { hash, subject, date };
  }).filter(s => /^[0-9a-f]{40}$/.test(s.hash))
    .map(s => ({ ...s, level: s.hash.startsWith(anchor) || subjRe.test(s.subject) ? 'primary' : 'secondary' }));
}

/* ---------- HTTP ---------- */

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const seg = u.pathname.split('/').filter(Boolean);
  try {
    if (seg[0] !== 'api') return serveStatic(u.pathname, res);

    if (seg[1] === 'events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive'
      });
      req.socket.setTimeout(0);
      res.write(': connected\n\n');
      sseClients.add(res);
      const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch (_) { /* 连接已断 */ } }, 25000);
      res.on('close', () => { clearInterval(hb); sseClients.delete(res); });
      return;
    }

    const cfg = loadConfig();

    if (seg[1] === 'state' && req.method === 'GET') {
      return json(res, 200, {
        ok: true,
        dataDir: ctx.dataDir, // 运行态数据目录（history/备份/派发日志），本机验收测试动态取用
        config: cfg,
        projects: cfg.projects.map(p => projectState(cfg, p)),
        tasks: pendingTasks(),
        track: {
          autoWatch: cfg.autoWatch !== false,
          watchDirs: [...watchers.keys()],
          warnings: watchWarnings.slice(-5)
        },
        serverTime: new Date().toISOString()
      });
    }

    if (seg[1] === 'config' && req.method === 'PUT') {
      const body = await readBody(req);
      const next = validateConfig(body.config || body);
      saveConfig(next);
      setupWatchers(next);
      return json(res, 200, {
        ok: true,
        config: next,
        projects: next.projects.map(p => projectState(next, p))
      });
    }

    if (seg[1] === 'tasks' && seg[2] && seg[3] === 'dispatch' && req.method === 'POST') {
      const e = readEvents().find(x => x.id === seg[2]);
      if (!e || !e.task) throw new Error('任务卡不存在');
      if (e.status === 'dispatched' || e.status === 'done') throw new Error('任务卡已完成派发或已关闭');
      const p = projectOf(cfg, e.project);
      if (!dispatchSupported(cfg, p)) throw new Error(`Agent ${p.agent} 未配置 dispatchCommand，不支持派发`);
      const result = dispatchTaskCard(p.id, e.id);
      return json(res, 200, { ok: true, ...result, tasks: pendingTasks() });
    }

    if (seg[1] === 'tasks' && seg[2] && seg[3] === 'log' && req.method === 'GET') {
      const e = readEvents().find(x => x.id === seg[2]);
      if (!e || !e.task) throw new Error('任务卡不存在');
      const logFile = path.join(dispatchLogDir(), `${seg[2]}.log`);
      return json(res, 200, {
        ok: true,
        log: fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '',
        dispatchState: e.dispatchState || null,
        dispatchError: e.dispatchError || null
      });
    }

    if (seg[1] === 'tasks' && seg[2] && req.method === 'POST') {
      const body = await readBody(req);
      const events = readEvents();
      const idx = events.findIndex(e => e.id === seg[2]);
      if (idx < 0) throw new Error('任务卡不存在');
      events[idx].status = body.status === 'done' ? 'done' : 'dispatched';
      events[idx].closedAt = nowText();
      fs.writeFileSync(historyFile(), events.map(e => JSON.stringify(e)).join('\n') + '\n', 'utf8');
      return json(res, 200, { ok: true, tasks: pendingTasks() });
    }

    if (seg[1] === 'verify-commits' && seg[2] && req.method === 'POST') {
      const p = projectOf(cfg, seg[2]);
      const body = await readBody(req);
      const hashes = [...new Set((Array.isArray(body.hashes) ? body.hashes : [])
        .map(h => String(h || '').trim())
        .filter(h => /^[0-9a-f]{7,40}$/i.test(h)))].slice(0, 200);
      const root = path.resolve(expandHome(p.projectRoot));
      // #82 手动稽核 force：清该项目代码根的全部稽核缓存（判定 / 远端全集 / 跨仓探测），
      // 强制 spawn git 重测——运行中出现差异（如另一端 push、远端被重写）时不等 TTL 立即出结论
      if (body.force) {
        for (const k of [...verifyCache.keys()]) if (k.startsWith(root + '::')) verifyCache.delete(k);
        revSetCache.delete(root);
        const hs = hashes.map(h => h.toLowerCase());
        for (const k of [...crossCache.keys()]) if (hs.some(h => k.endsWith('::' + h))) crossCache.delete(k);
      }
      const { results, refs } = await verifyBatch(root, hashes);
      // #76：本项目查无的 hash 到其他项目代码根找一圈，找到则标注 cross: pid（留痕真实、跨仓）
      const missing = Object.entries(results)
        .filter(([, v]) => v && v.usable && v.exists === false).map(([h]) => h);
      if (missing.length) {
        try {
          const cross = await crossRepoProbe(missing, root, cfg);
          for (const [h, pid] of Object.entries(cross)) results[h] = { ...results[h], cross: pid };
        } catch (_) {}
      }
      return json(res, 200, { ok: true, results, refs });
    }

    if (seg[1] === 'commit-detail' && seg[2] && req.method === 'GET') {
      // #90 改造详情：只读 git show（exists/pushed 判定同源的 worker 通道），无写操作
      const p = projectOf(cfg, seg[2]);
      // 项目关闭「查看改造详情」：不提供真实 diff（防绕过 UI 直接调接口）
      if (p.detailEnabled === false) return json(res, 200, { ok: false, error: '该项目已关闭「查看改造详情」' });
      const hash = String(u.searchParams.get('hash') || '').trim();
      if (!/^[0-9a-f]{7,40}$/i.test(hash)) return json(res, 400, { ok: false, error: 'hash 格式非法' });
      // 分级基准 = 行主锚（anchor 缺省回落为 hash）：chip 切换查看次要提交时，primary/secondary 归属不随当前查看对象漂移
      const anchor = String(u.searchParams.get('anchor') || hash).trim().toLowerCase();
      if (!/^[0-9a-f]{7,40}$/.test(anchor)) return json(res, 400, { ok: false, error: 'anchor 格式非法' });
      const n = parseInt(u.searchParams.get('n'), 10) || 0;
      const root = path.resolve(expandHome(p.projectRoot));
      let r = await commitShow(root, hash);
      let cross = null, repo = root;
      if (!r.usable && r.code === 128) {
        // 本项目查无 → 复用 #76 跨仓范围（其他项目代码根 / 父仓链 / 同级仓）找一圈
        for (const [rr, label] of crossRepoScope(root, cfg)) {
          const c = await commitShow(rr, hash);
          if (c.usable) { r = c; cross = label; repo = rr; break; }
        }
      }
      if (!r.usable) {
        return json(res, 200, { ok: false, error: r.code === 128
          ? `commit ${hash} 在本项目与其他关联仓库中均不存在（或代码根不是 git 仓库）`
          : '代码根不可用，无法读取 commit' });
      }
      const siblings = await commitSiblings(repo, n, anchor);
      return json(res, 200, { ok: true, ...r, cross, siblings });
    }

    if (seg[1] === 'memory' && seg[2] && req.method === 'GET') {
      return json(res, 200, { ok: true, ...memoryView(cfg, projectOf(cfg, seg[2])) });
    }

    if (seg[1] === 'sync' && seg[2] && req.method === 'POST') {
      const p = projectOf(cfg, seg[2]);
      const st = projectState(cfg, p);
      const sync = syncMemory(cfg, p, st.items, {
        action: 'resync', total: st.items.length, backlogName: agentOf(cfg, p).backlogFile
      });
      markSelfWrite(backlogFileOf(cfg, p));
      try {
        const t = syncTargets(cfg, p);
        if (t.context) markSelfWrite(t.context);
        if (t.daily) markSelfWrite(t.daily);
      } catch (_) { /* 已由 sync.warning 体现 */ }
      lastExternalFp.set(p.id, fingerprint(st.items));
      closeTaskCards(p.id, staleCardOf(st.items), 'item-not-doing');
      appendEvent(p.id, 'resync', { count: st.items.length, files: sync.files.length });
      const file = backlogFileOf(cfg, p);
      return json(res, 200, {
        ok: true,
        items: st.items,
        mtime: fs.existsSync(file) ? fs.statSync(file).mtimeMs : null,
        sync
      });
    }

    if (seg[1] === 'items' && seg[2]) {
      const p = projectOf(cfg, seg[2]);
      const body = await readBody(req);
      const items = loadItems(cfg, p);

      if (req.method === 'POST') {
        const title = String(body.title || '').trim();
        if (!title) throw new Error('改造项标题不能为空');
        const id = String(Math.max(0, ...items.map(i => Number(i.id) || 0)) + 1);
        const created = {
          id,
          priority: PRIORITIES.includes(body.priority) ? body.priority : 'P2',
          status: STATUSES.includes(body.status) ? body.status : 'todo',
          title,
          note: String(body.note || ''),
          updated: today()
        };
        items.push(created);
        writeBacklog(cfg, p, items, body.expectedMtime);
        const sync = syncMemory(cfg, p, items, { action: 'add', item: created });
        markSelfWrite(backlogFileOf(cfg, p));
        const task = taskFor(cfg, p, 'add', created);
        const row = appendEvent(p.id, 'add', { id, title, sync: sync.files.length },
          { item: { ...created }, task, status: task ? 'pending' : 'logged' });
        maybeAutoDispatch(cfg, p, row);
        lastExternalFp.set(p.id, fingerprint(items));
        return json(res, 200, { ok: true, mtime: backlogMtime(cfg, p), items, sync, task: !!task });
      }

      if (req.method === 'PATCH' && seg[3]) {
        const it = items.find(i => i.id === seg[3]);
        if (!it) throw new Error(`改造项不存在：#${seg[3]}`);
        const before = { ...it };
        for (const k of ['priority', 'status', 'title', 'note']) {
          if (body[k] !== undefined) it[k] = String(body[k]);
        }
        if (!PRIORITIES.includes(it.priority)) throw new Error('优先级不合法');
        if (!STATUSES.includes(it.status)) throw new Error('状态不合法');
        if (!String(it.title).trim()) throw new Error('改造项标题不能为空');
        it.updated = today();
        writeBacklog(cfg, p, items, body.expectedMtime);
        // src=audit-lag：稽核滞后回填（#77）经此落盘，日志写专属留痕文案而非泛化「说明更新」
        const sync = syncMemory(cfg, p, items, { action: 'edit', item: it, before, tag: body.src, tagHash: body.srcHash });
        markSelfWrite(backlogFileOf(cfg, p));
        const task = taskFor(cfg, p, 'edit', it, before);
        if (it.status === 'done' || it.status === 'removed') {
          closeTaskCards(p.id, t => t.itemId === String(it.id), 'item-done');
        } else if (before.status === 'doing' && it.status === 'todo') {
          closeTaskCards(p.id, t => t.itemId === String(it.id), 'item-not-doing');
        }
        const row = appendEvent(p.id, 'edit', { id: it.id, changed: Object.keys(body).filter(k => !['expectedMtime', 'src', 'srcHash'].includes(k)), sync: sync.files.length },
          { item: { ...it }, task, status: task ? 'pending' : 'logged' });
        maybeAutoDispatch(cfg, p, row);
        lastExternalFp.set(p.id, fingerprint(items));
        return json(res, 200, { ok: true, mtime: backlogMtime(cfg, p), items, sync, task: !!task });
      }

      if (req.method === 'DELETE' && seg[3]) {
        const idx = items.findIndex(i => i.id === seg[3]);
        if (idx < 0) throw new Error(`改造项不存在：#${seg[3]}`);
        const it = items[idx];
        if (body.hard) items.splice(idx, 1);
        else { it.status = 'removed'; it.updated = today(); }
        closeTaskCards(p.id, t => t.itemId === String(it.id), 'item-done');
        writeBacklog(cfg, p, items, body.expectedMtime);
        const sync = syncMemory(cfg, p, items, { action: body.hard ? 'hard-delete' : 'soft-delete', item: it });
        markSelfWrite(backlogFileOf(cfg, p));
        appendEvent(p.id, body.hard ? 'hard-delete' : 'soft-delete',
          { id: it.id, sync: sync.files.length }, { item: { ...it } });
        lastExternalFp.set(p.id, fingerprint(items));
        return json(res, 200, { ok: true, mtime: backlogMtime(cfg, p), items, sync });
      }
    }

    return json(res, 404, { ok: false, error: '接口不存在' });
  } catch (err) {
    return json(res, err.code === 'CONFLICT' ? 409 : 400, { ok: false, error: err.message });
  }
});

server.requestTimeout = 0;

let ownedPidFile = null;
let shuttingDown = false;

function writePidFile(port, host) {
  try {
    fs.mkdirSync(ctx.dataDir, { recursive: true });
    const file = pidFileOf(ctx.dataDir);
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, port, host, startedAt: new Date().toISOString() }) + '\n', 'utf8');
    ownedPidFile = file;
  } catch (e) {
    console.error(`写入 PID 文件失败（不影响服务运行）：${e.message}`);
  }
}

function cleanupPidFile() {
  if (!ownedPidFile) return;
  try {
    const info = JSON.parse(fs.readFileSync(ownedPidFile, 'utf8'));
    if (Number(info.pid) === process.pid) fs.unlinkSync(ownedPidFile);
  } catch (_) { /* 已被清理或覆盖 */ }
  ownedPidFile = null;
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  cleanupPidFile();
  for (const { child } of runningDispatch.values()) killTree(child);
  server.close(() => process.exit(0));
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  setTimeout(() => process.exit(0), 500).unref();
}

function start(opts = {}) {
  resolvePaths(opts);
  const cfg = loadConfig();
  // 新版本新增内置 Agent 时自动补齐老用户配置（只增不改），避免历史安装停留在旧适配器清单
  const addedAgents = syncAgentsFromDefault(cfg);
  if (addedAgents) console.log(`已按内置配置补齐新增 Agent 适配器：${addedAgents.join('、')}（已有配置未改动）`);
  setupWatchers(cfg);
  // 服务重启时派发进程已不存在：把滞留「派发中」的卡复位为失败待重试，避免永久卡死
  for (const e of readEvents()) {
    if (e.dispatchState === 'dispatching' && e.status === 'pending') {
      patchCard(e.id, { dispatchState: 'failed', dispatchError: '服务重启，派发进程中断，可重试' });
    }
  }
  const port = Number(opts.port || process.env.PORT || cfg.port) || 8787;
  // 只有端口来自 PORT 环境变量（容器部署）才默认对外绑定；显式 --port / demo 一律只监听回环
  const envPort = !opts.port && !!process.env.PORT;
  const host = opts.host || (envPort ? '0.0.0.0' : '127.0.0.1');
  server.on('error', e => {
    console.error(`服务启动失败（${host}:${port}）：${e.message}`);
    process.exitCode = 1;
  });
  // keep-alive 闲置窗须长于前端 10s 轮询间隔：默认 5s 会导致客户端复用刚被服务端关闭的连接（fetch ECONNRESET）
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 70000;
  server.listen(port, host, () => {
    const show = host === '0.0.0.0' ? '127.0.0.1' : host;
    console.log(`改造清单台（Backlog Desk）已启动：http://${show}:${port}`);
    writePidFile(port, host);
    process.once('exit', cleanupPidFile);
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    // 启动时只在数据目录写 bdesk.pid；其余运行态文件仍等首次写操作或 bdesk init 才落盘
    const dirReady = fs.existsSync(ctx.dataDir);
    console.log(`数据目录：${ctx.dataDir}${dirReady ? '' : '（尚未创建：运行 bdesk init 或在页面保存配置后生成）'}`);
    console.log(`自动跟踪 ${watchers.size} 个记忆目录`);
  });
  return server;
}

if (require.main === module) start();

module.exports = { start, loadConfig, saveConfig, validateConfig, resolvePaths, expandHome, pidFileOf, _ctx: ctx };
