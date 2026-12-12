#!/usr/bin/env node
// 浏览器冒烟的静态服务，复用 h5box 的 scripts/serve.mjs（COOP/COEP、Range、ETag）：
//   /           本目录的 index.html、smoke.js；给了界面目录时是界面（web/dist），冒烟页挪到 /smoke/
//   /h5box/     h5box 的 dist/（先 engine/browser/build-h5box.sh）
//   /apps/      prepare-wasm 处理过的 sd-server.wasm、sd-cli.wasm 所在目录；/engine/ 同一个（界面用这个名字）
//   /models/    模型目录（界面加 ?models=/models/ 从这里下）
// 用法：node engine/browser/serve.mjs <apps 目录> <models 目录> [端口，默认 8390] [界面目录]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../h5box/scripts/serve.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const [apps, models, port = '8390', web] = process.argv.slice(2);
if (!apps || !models) {
  console.error('用法：serve.mjs <apps 目录> <models 目录> [端口] [界面目录]');
  process.exit(2);
}
const shared = { h5box: path.join(here, '../../h5box/dist'), apps, engine: apps, models };
const smoke = { 'index.html': path.join(here, 'index.html'), 'smoke.js': path.join(here, 'smoke.js'), ...shared };
const link = (dir, entries) => {
  for (const [name, target] of Object.entries(entries)) fs.symlinkSync(path.resolve(target), path.join(dir, name));
};
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vixbox-web-'));
if (web) {
  link(root, Object.fromEntries(fs.readdirSync(web).map((name) => [name, path.join(web, name)])));
  link(root, shared);
  fs.mkdirSync(path.join(root, 'smoke'));
  link(path.join(root, 'smoke'), smoke);
} else {
  link(root, smoke);
}
createServer(root).listen(Number(port), () => console.log(`vixbox ${web ? '界面' : '冒烟页'}：http://localhost:${port}/（${root}）`));
