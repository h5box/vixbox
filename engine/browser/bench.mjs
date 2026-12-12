// 用 Windows 的 Chrome（真显卡 WebGPU）打开一个基准页，等 window.result，结果写成 JSON。Windows 的 node.exe 执行。
//   node.exe bench.mjs <页面地址> <Chrome 用户目录> <输出 JSON>
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const [url, profile, out] = process.argv.slice(2);
if (!out) {
  console.error('用法：bench.mjs <页面地址> <Chrome 用户目录> <输出 JSON>');
  process.exit(2);
}
const ctx = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true });
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('console', (m) => console.log(`[page] ${m.text()}`));
page.on('pageerror', (e) => console.log(`[pageerror] ${e.message}`));
try {
  await page.goto(url);
  await page.waitForFunction(() => window.result, null, { timeout: 60_000 });
  const result = await page.evaluate(() => window.result);
  fs.writeFileSync(out, JSON.stringify(result, null, 1));
  console.log(JSON.stringify(result.error ?? 'ok'));
} finally {
  await ctx.close();
}
