// 真显卡端到端：用 Windows 的 Chrome 开界面（serve.mjs 给了界面目录时的 /），照用户的路子走一遍：
// 模型面板勾许可、下载出图要的权重（?models=/models/ 从本地静态服务下）、写提示词出图、看大图；
// 面板里单独下视觉编码器和放大模型，把成品「当参考图」改一张，再把改出来的放大 2 倍；刷新后作品都在。
//   node.exe drive-app.mjs <界面地址> <Chrome 用户目录> <输出目录> [提示词] [显存档]
// 显存档写档名里的数字（8、16），在模型面板里点那一档；不给就用这个 Chrome 目录里记住的。
// 输出目录：app.log（页面日志）、app.png / edit.png / up.png（各段成品原图）、done.png / fail.png（截图）、
// preview.png（文生时带采样预览的卡片）、
// result.json（各段耗时与成品尺寸）。
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const [url, profile, outDir, given, vram] = process.argv.slice(2);
// 包装脚本不给提示词时传进来的是空串
const prompt = given || '一家老式茶馆门口的木质招牌，上面用毛笔写着“清风茶舍”四个大字，傍晚暖光，街景摄影';
const editPrompt = '把招牌换成深蓝底金字，其余不变';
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
const done = () => page.locator('article.card.is-done');
// 不用会自动等待的 locator 读法：卡片还没有时立刻返回
const cardState = () => page.evaluate(() => {
  const el = document.querySelector('article.card.is-live, article.card.is-queue') ?? document.querySelector('article.card');
  return el ? `${el.className} ${el.textContent.replace(/\s+/g, ' ').slice(0, 80)}` : '没有卡片';
});
const failed = () => page.locator('article.card.is-failed');
/** 等完成的卡片数到 n（新的排最前）；多出失败的卡就停 */
async function settle(what, n) {
  const bad = await failed().count();
  await until(what, async () => {
    if ((await failed().count()) > bad) throw new Error(`${what} 失败：${await failed().first().innerText()}`);
    return (await done().count()) >= n;
  }, cardState, 30 * 60000);
  lap(what);
}
/** 存最新一张成品原图，返回它的尺寸 */
async function keep(name) {
  const src = await done().first().locator('img.card-img').getAttribute('src');
  const full = await page.evaluate(async (s) => {
    const r = await fetch(s.replace('/thumbs/', '/media/'));
    const blob = await r.blob();
    const bmp = await createImageBitmap(blob);
    const b = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return { status: r.status, type: r.headers.get('content-type'), size: `${bmp.width}x${bmp.height}`, b64: btoa(bin) };
  }, src);
  fs.writeFileSync(path.join(outDir, name), Buffer.from(full.b64, 'base64'));
  const { b64, ...meta } = full;
  return meta;
}
/** 最新一张成品的「⋯」菜单里点一项 */
async function act(label) {
  const card = done().first();
  await card.hover();
  await card.locator('.card-more').click();
  await page.locator('.card-menu [role=menuitem]', { hasText: label }).click();
}
/** 托盘里上回留下的参考图清掉（托盘跨刷新保留），文生图就是纯文生 */
async function clearTray() {
  if (!(await page.locator('.ref-stack').count())) return 0;
  await page.click('.ref-stack');
  let n = 0;
  for (; await page.locator('.tray-x').count(); n++) await page.locator('.tray-x').first().click();
  await page.keyboard.press('Escape');
  return n;
}
/** 模型面板里单独下一组（改图、放大），等那一行下好 */
async function fetchGroup(title) {
  await page.click('button.eng');
  const group = page.locator('.w-group', { has: page.locator('.sheet-k', { hasText: title }) });
  await group.waitFor();
  const button = group.locator('button.btn', { hasText: '下载' });
  if (await button.count()) await button.click();
  const st = () => group.locator('.w-st').innerText();
  await until(title, async () => (await st()) === '已下好', st, 20 * 60000);
  await page.keyboard.press('Escape');
}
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
  if (vram) {
    await page.click('button.eng');
    const tier = page.locator('.sheet.weights [role=radio]', { has: page.locator('b', { hasText: vram }) });
    await tier.click();
    await page.waitForSelector('.sheet.weights [role=radio][aria-checked=true]');
    result.vram = await page.locator('.sheet.weights [role=radio][aria-checked=true] b').innerText();
    await page.keyboard.press('Escape');
  }
  result.trayCleared = await clearTray();
  await page.fill('#prompt', prompt);
  result.sendEnabled = await page.locator('button.send').isEnabled();
  await page.click('button.send');
  await page.waitForTimeout(3000);
  await page.screenshot({ path: path.join(outDir, 'sent.png') });
  say(`吐司：${(await page.locator('.toast').allInnerTexts()).join(' | ') || '无'}`);
  const before = await done().count();
  // 采样预览：在跑的卡片铺上引擎给的预览图时截下这张卡片，记预览图的像素尺寸
  const shown = await page.waitForSelector('article.card.is-live img.card-preview', { timeout: 120000 }).catch(() => null);
  result.preview = shown ? await shown.evaluate((img) => `${img.naturalWidth}x${img.naturalHeight}`) : null;
  if (shown) await page.locator('article.card.is-live').first().screenshot({ path: path.join(outDir, 'preview.png') });
  say(`预览：${result.preview ?? '没见到'}`);
  await settle('job', before + 1);
  result.media = await keep('app.png');
  await page.screenshot({ path: path.join(outDir, 'done.png') });
  await done().first().locator('.card-media').click();
  await page.waitForSelector('canvas.lb-canvas[data-missing="0"]', { timeout: 30000 });
  result.viewer = await page.locator('.lb-dock').innerText();
  await page.keyboard.press('Escape');

  await fetchGroup('改图');
  lap('vision');
  await act('当参考图');
  await page.fill('#prompt', editPrompt);
  await page.click('button.send');
  await settle('edit', before + 2);
  result.edit = await keep('edit.png');

  await fetchGroup('放大');
  lap('upscaler');
  await act('放大');
  await page.locator('.sheet .sheet-go').click();
  await settle('upscale', before + 3);
  result.up = await keep('up.png');
  await page.screenshot({ path: path.join(outDir, 'done.png') });

  await page.reload();
  await page.waitForSelector('article.card.is-done img.card-img', { timeout: 60000 });
  result.cardsAfterReload = await done().count();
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
