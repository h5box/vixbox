#!/usr/bin/env node
// 浏览器冒烟的静态服务，复用 h5box 的 scripts/serve.mjs（COOP/COEP、Range、ETag）：
//   /           本目录的 index.html、smoke.js
//   /h5box/     h5box 的 dist/（先在 h5box 里 node scripts/build.mjs）
//   /apps/      prepare-wasm 处理过的 sd-cli.wasm 所在目录
//   /models/    模型目录
// 用法：node engine/browser/serve.mjs <apps 目录> <models 目录> [端口，默认 8390]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../h5box/scripts/serve.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const [apps, models, port = '8390'] = process.argv.slice(2);
if (!apps || !models) {
  console.error('用法：serve.mjs <apps 目录> <models 目录> [端口]');
  process.exit(2);
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vixbox-web-'));
const links = {
  'index.html': path.join(here, 'index.html'),
  'smoke.js': path.join(here, 'smoke.js'),
  h5box: path.join(here, '../../h5box/dist'),
  apps,
  models,
};
for (const [name, target] of Object.entries(links)) fs.symlinkSync(path.resolve(target), path.join(root, name));
createServer(root).listen(Number(port), () => console.log(`vixbox 冒烟页：http://localhost:${port}/（${root}）`));
