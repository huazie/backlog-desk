#!/usr/bin/env node
'use strict';

// 静态 demo 打包入口：npm run build:demo
// 产出一个纯静态、可直接被任何静态托管使用、也可 file:// 双击直开的目录 build-demo/：
//   1. 全量拷贝 public/（index.html / app.js / style.css / demo.js / favicon）
//   2. 拷贝 demo/ 源文件（内嵌数据来源，同时随包保留以便查阅）
//   3. 在 index.html 注入 window.__DEMO__=true——产物无需 URL 参数即进入演示态
// demo/ 源文件全程只读；产物目录不进 npm 包（package.json files 白名单不含）、不入库（.gitignore）。

const fs = require('fs');
const path = require('path');
const { ROOT, prepare, finalize } = require('./static-build.js');

const OUT = path.join(ROOT, 'build-demo');

prepare(OUT);
fs.cpSync(path.join(ROOT, 'demo'), path.join(OUT, 'demo'), { recursive: true });
finalize(OUT);

console.log('产物为纯静态目录，可直接部署到任意静态托管（如 GitHub Pages 子路径），也可双击 build-demo/index.html 直接打开。');
