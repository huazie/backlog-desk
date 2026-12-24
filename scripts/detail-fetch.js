#!/usr/bin/env node
'use strict';

// 改造详情只读抓取（build:snapshot 构建期用）：与 server.js 的 commitShow/commitSiblings/
// crossRepoScope 同口径，但走独立 execFileSync（构建期一次性、同步、无 worker 坏态顾虑）。
// 产出 每个项目每个 commit hash 的真实详情，供快照离线展示真实 diff（file:// 无后端/git）。
// 契约与 server.js GET /api/commit-detail 一致：{meta:{hash,author,date,subject},files,patch,truncated,cross,siblings}。

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const DETAIL_PATCH_LIMIT = 64 * 1024; // 快照离线内嵌，patch 上限收紧到 64KB（服务端 200KB）；按行边界截断

function git(repoRoot, args, input) {
  try {
    const out = execFileSync('git', args, {
      cwd: repoRoot, encoding: 'utf8', timeout: 15000, windowsHide: true,
      maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
      ...(input ? { input } : {})
    });
    return { ok: true, code: 0, stdout: out };
  } catch (e) {
    return { ok: false, code: typeof e.status === 'number' ? e.status : 1, stdout: String(e.stdout || '') };
  }
}

// 父仓链 + 同级仓 + 配置内其他项目代码根（跨仓探测范围，与 server.js crossRepoScope 同口径）
function repoScope(cur, cfg) {
  const seen = new Set([path.resolve(cur)]);
  const repos = [];
  const add = (r, label) => { const a = path.resolve(r); if (a && !seen.has(a)) { seen.add(a); repos.push([a, label]); } };
  for (const p of (cfg.projects || [])) {
    try { add(expandHome(p.projectRoot), p.id); } catch (_) {}
  }
  for (let up = path.dirname(cur), i = 0; i < 4 && up !== path.parse(up).root; i++, up = path.dirname(up)) {
    if (fs.existsSync(path.join(up, '.git'))) { add(up, path.basename(up)); break; }
  }
  const sib = path.dirname(cur);
  try {
    for (const f of fs.readdirSync(sib)) {
      const r = path.join(sib, f);
      try { if (fs.statSync(r).isDirectory()) add(r, f); } catch (_) {}
    }
  } catch (_) {}
  return repos;
}

function expandHome(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function commitShow(repoRoot, hash) {
  const r = git(repoRoot, ['-c', 'core.quotePath=false', 'show', '--format=%H%x1f%an%x1f%ci%x1f%s', '--numstat', hash]);
  if (!r.ok) return { code: r.code, usable: false };
  const lines = r.stdout.split('\n');
  const head = (lines[0] || '').split('\x1f');
  if (head.length < 4 || !/^[0-9a-f]{40}$/.test(head[0])) return { code: 1, usable: false };
  const files = [];
  for (const l of lines.slice(1)) {
    const m = l.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
    if (m) files.push({ add: m[1], del: m[2], path: m[3] });
  }
  const p = git(repoRoot, ['-c', 'core.quotePath=false', 'show', '--format=', '--patch', '--unified=2', hash]);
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

function commitSiblings(repoRoot, n, anchorHash) {
  // 与 server.js 同口径：标题匹配或主锚 = primary（主要改造）；仅正文提及 = secondary（次要引用）
  if (!n) return [];
  const g = git(repoRoot, ['log', '--format=%H%x1f%s%x1f%ci%x1f%B%x1e', '-30', '--extended-regexp', '--grep', `[（(]#${n}[）)]`]);
  if (!g.ok) return [];
  const anchor = String(anchorHash || '').toLowerCase();
  const subjRe = new RegExp(`[（(]#${n}[）)]`);
  return g.stdout.split('\x1e').map(b => b.trim()).filter(Boolean).map(b => {
    const [hash, subject, date] = b.split('\x1f');
    return { hash, subject, date };
  }).filter(s => /^[0-9a-f]{40}$/.test(s.hash))
    .map(s => ({ ...s, level: s.hash === anchor || subjRe.test(s.subject) ? 'primary' : 'secondary' }));
}

// 抓单个 hash：本项目查无 → 跨仓范围找一圈；返回 {detail, cross, repo}
function fetchOne(hash, n, curRoot, cfg) {
  let r = commitShow(curRoot, hash);
  let cross = null, repo = curRoot;
  if (!r.usable && r.code === 128) {
    for (const [rr, label] of repoScope(curRoot, cfg)) {
      const c = commitShow(rr, hash);
      if (c.usable) { r = c; cross = label; repo = rr; break; }
    }
  }
  if (!r.usable) return null;
  const siblings = commitSiblings(repo, n, hash);
  return { ok: true, ...r, cross, siblings };
}

// 提取清单里每条改造项的 commit hash + 改造项 id（注：note 格式 commit <hash>）
function hashesOf(mdText) {
  const out = [];
  for (const line of mdText.split(/\r?\n/)) {
    if (!line.startsWith('|')) continue;
    const cells = line.slice(1, -1).split('|').map(c => c.trim());
    if (cells.length < 6 || cells[0] === 'id' || /^[-: ]+$/.test(cells[0])) continue;
    const id = cells[0], note = cells[4];
    const m = note.match(/\bcommit\s+([0-9a-f]{7,40})\b/i);
    if (m) out.push({ id, hash: m[1].toLowerCase() });
  }
  return out;
}

module.exports = { fetchOne, hashesOf, expandHome, DETAIL_PATCH_LIMIT };
