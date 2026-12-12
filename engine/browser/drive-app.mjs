// 真显卡端到端：用 Windows 的 Chrome 开界面（serve.mjs 给了界面目录时的 /），照用户的路子走一遍：
// 模型面板勾许可、下载出图要的权重（?models=/models/ 从本地静态服务下）、写提示词出图、看大图、刷新后作品还在。
//   node.exe drive-app.mjs <界面地址> <Chrome 用户目录> <输出目录> [提示词]
// 输出目录：app.log（页面日志）、app.png（成品原图）、done.png / fail.png（截图）、result.json（各段耗时）。
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const [url, profile, outDir, given] = process.argv.slice(2);
// 包装脚本不给提示词时传进来的是空串
const prompt = given || '一家老式茶馆门口的木质招牌，上面用毛笔写着“清风茶舍”四个大字，傍晚暖光，街景摄影';
if (!outDir) {
  console.error('用法：drive-app.mjs <界面地址> <Chrome 用户目录> <输出目录> [提示词]');
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });
const logs = [];
const say = (line) => {
  console.log(line);
  logs.push(line);
};
const result = {};
const t0 = Date.now();
const lap = (name) => {
  result[name] = Date.now() - t0;
  say(`${name}: ${(result[name] / 1000).toFixed(1)} s`);
};

const ctx = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true, viewport: { width: 1280, height: 860 } });
const page = ctx.pages()[0] ?? (await ctx.newPage());
// 页面日志边跑边打（引擎的 [sd] 行是 debug 级），卡住时不用等到结束才看得到
page.on('console', (m) => say(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => say(`[pageerror] ${e.message}`));
/** 每 15 秒报一次 pred() 给的状态，直到 done() 为真或超时 */
async function until(what, done, pred, ms) {
  const end = Date.now() + ms;
  let last = '';
  while (Date.now() < end) {
    if (await done()) return;
    const now = await pred().catch(() => '');
    if (now !== last) say(`${what}: ${now}`);
    last = now;
    await page.waitForTimeout(15000);
  }
  throw new Error(`${what} 超时`);
}
const pill = () => page.locator('button.eng').innerText();
try {
  const page0 = new URL(url);
  page0.searchParams.set('models', '/models/');
  await page.goto(page0.href);
  await page.waitForSelector('#prompt', { timeout: 60000 });
  result.isolated = await page.evaluate(() => crossOriginIsolated);
  result.controlled = await page.evaluate(() => !!navigator.serviceWorker.controller);
  lap('page');
  if ((await pill()).trim() !== '本机') {
    // 出图要的权重没齐时界面自己开面板；没开再点顶栏
    await page.waitForSelector('.sheet.weights', { timeout: 5000 }).catch(() => page.click('button.eng'));
    await page.waitForSelector('.sheet.weights');
    const box = page.locator('.w-license input[type=checkbox]');
    const go = page.locator('.sheet-go.btn-primary');
    result.free = await page.locator('.sheet-name small').innerText();
    if (!(await box.isChecked())) {
      result.goDisabledBeforeLicense = await go.isDisabled();
      await page.screenshot({ path: path.join(outDir, 'weights.png') });
      await box.check();
    }
    if (await go.count()) await go.click();
    await until('权重', async () => (await pill()).trim() === '本机', pill, 60 * 60000);
    await page.keyboard.press('Escape');
  }
  lap('weights');
  await page.fill('#prompt', prompt);
  result.sendEnabled = await page.locator('button.send').isEnabled();
  await page.click('button.send');
  await page.waitForTimeout(3000);
  await page.screenshot({ path: path.join(outDir, 'sent.png') });
  say(`吐司：${(await page.locator('.toast').allInnerTexts()).join(' | ') || '无'}`);
  // 不用会自动等待的 locator 读法：卡片还没有时立刻返回
  const cardState = () => page.evaluate(() => {
    const el = document.querySelector('article.card');
    return el ? `${el.className} ${el.textContent.replace(/\s+/g, ' ').slice(0, 80)}` : '没有卡片';
  });
  await until('出图', async () => (await page.locator('article.card.is-done').count()) > 0, cardState, 30 * 60000);
  lap('job');
  const src = await page.locator('article.card.is-done img.card-img').first().getAttribute('src');
  const full = await page.evaluate(async (s) => {
    const r = await fetch(s.replace('/thumbs/', '/media/'));
    const b = new Uint8Array(await r.arrayBuffer());
    let bin = '';
    for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return { status: r.status, type: r.headers.get('content-type'), b64: btoa(bin) };
  }, src);
  fs.writeFileSync(path.join(outDir, 'app.png'), Buffer.from(full.b64, 'base64'));
  result.media = { status: full.status, type: full.type };
  await page.screenshot({ path: path.join(outDir, 'done.png') });
  await page.click('article.card.is-done .card-media');
  await page.waitForSelector('canvas.lb-canvas[data-missing="0"]', { timeout: 30000 });
  result.viewer = await page.locator('.lb-dock').innerText();
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForSelector('article.card.is-done img.card-img', { timeout: 60000 });
  result.cardsAfterReload = await page.locator('article.card.is-done').count();
  lap('reload');
  say(JSON.stringify(result));
} catch (e) {
  say(`FAIL ${e.message}`);
  await page.screenshot({ path: path.join(outDir, 'fail.png') }).catch(() => {});
} finally {
  fs.writeFileSync(path.join(outDir, 'app.log'), logs.join('\n'));
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 2));
  await ctx.close();
}
