#!/usr/bin/env node
'use strict';

// 静态产物公共构建逻辑（build-demo / build-snapshot 共用）：
//   prepare(out)  —— 清空重建输出目录并全量拷贝 public/
//   finalize(out) —— 把 out/demo 内嵌为 __DEMO_DATA__（file:// 与静态托管零 fetch），
//                    并在 index.html 的 demo.js 锚点前注入演示态标记
// JSON 内的 < 转义为 \u003c，防止内容里的 </script> 提前闭合注入的 script 标签。

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PUB = path.join(ROOT, 'public');
const ANCHOR = '<script src="demo.js">';

function prepare(out) {
  fs.rmSync(out, { recursive: true, force: true });
  fs.cpSync(PUB, out, { recursive: true }); // public/ 全量拷贝，新增静态文件自动随包
}

function finalize(out, inject, details) {
  const demoRoot = path.join(out, 'demo');
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
  const filesMap = {};
  for (const f of walk(demoRoot)) {
    filesMap[path.relative(demoRoot, f).replace(/\\/g, '/')] = fs.readFileSync(f, 'utf8');
  }
  const EMBED = '<script>window.__DEMO_DATA__='
    + JSON.stringify({ generatedAt: new Date().toISOString(), files: filesMap }).replace(/</g, '\\u003c')
    + ';</script>\n';
  // 快照模式专用：构建期预抓取的真实 commit 详情（pid::hash → detail），file:// 离线展示真实 diff
  // 单独注入而非并进 __DEMO_DATA__，避免每次快照重算 dataVersion 指纹时把它当演示数据
  const DETAILS = details
    ? '<script>window.__SNAPSHOT_DETAILS__=' + JSON.stringify(details).replace(/</g, '\\u003c') + ';</script>\n'
    : '';
  const INJECT = '<script>' + (inject || 'window.__DEMO__=true') + ';</script>\n';
  const htmlPath = path.join(out, 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  if (!html.includes(ANCHOR)) {
    console.error('构建失败：index.html 中找不到 demo.js 注入锚点');
    process.exit(1);
  }
  // replacer 必须是函数：字符串替换会把注入内容里的 $`/$&/$' 当替换模式展开
  // （真实记忆日志含这类序列，曾把锚点前整段 HTML 插进 JSON 破坏内嵌脚本）
  fs.writeFileSync(htmlPath, html.replace(ANCHOR, () => INJECT + EMBED + DETAILS + ANCHOR), 'utf8');
  const kb = f => (fs.statSync(path.join(out, f)).size / 1024).toFixed(1);
  const files = fs.readdirSync(out);
  console.log(`构建完成 → ${path.relative(ROOT, out)}/（${files.map(n => `${n} ${kb(n)}KB`).join('，')}）`);
}

module.exports = { ROOT, prepare, finalize };
