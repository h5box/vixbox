// 用 Windows 的 Chrome（真显卡 WebGPU）驱动 smoke.js，由 Windows 的 node.exe 执行；页面由 WSL 里的 serve.mjs 提供。
//   node.exe drive.mjs <页面地址> <Chrome 用户目录> <输出目录> <用例 JSON>
// 用例 JSON：{ models: [文件名...], env: {...}, headless?: true, chromeArgs?: [...], programs?: ['sd-cli'],
//             runs: [{ name, program?: 'sd-cli', args: [参数，出图用 -o /tmp/out.png] }],
//             server?: { name, program, args, port }, requests?: [{ name, body: img_gen 请求体 }] }
// 输出目录：<name>.log、<name>.png、result.json（适配器、拷贝耗时、开盒耗时、各次退出码与耗时；
//           服务的起动耗时与各请求的阶段耗时）。
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const [url, profile, outDir, casePath] = process.argv.slice(2);
if (!casePath) {
  console.error('用法：drive.mjs <页面地址> <Chrome 用户目录> <输出目录> <用例 JSON>');
  process.exit(2);
}
const spec = JSON.parse(fs.readFileSync(casePath, 'utf8'));
fs.mkdirSync(outDir, { recursive: true });

const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chrome',
  headless: spec.headless ?? true,
  args: spec.chromeArgs ?? [],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('console', (m) => console.log(`[page] ${m.text()}`));
page.on('pageerror', (e) => console.log(`[pageerror] ${e.message}`));
try {
  await page.goto(url);
  await page.waitForFunction(() => window.vix);
  const gpu = await page.evaluate(() => window.vix.gpu());
  console.log(JSON.stringify(gpu));
  const staged = await page.evaluate((m) => window.vix.stage(m), spec.models ?? []);
  console.log(JSON.stringify(staged));
  const bootMs = await page.evaluate((p) => window.vix.start(p), spec.programs ?? ['sd-cli']);
  const results = [];
  for (const r of spec.runs ?? []) {
    const res = await page.evaluate(([program, args, env]) => window.vix.run(program, args, env), [r.program ?? 'sd-cli', r.args, spec.env ?? {}]);
    fs.writeFileSync(path.join(outDir, `${r.name}.log`), res.log);
    if (res.png) fs.writeFileSync(path.join(outDir, `${r.name}.png`), Buffer.from(res.png, 'base64'));
    results.push({ name: r.name, code: res.code, ms: res.ms });
    console.log(JSON.stringify(results.at(-1)));
  }
  let served = null;
  if (spec.server) {
    const { name, program, args, port } = spec.server;
    served = await page.evaluate(([p, a, e, n]) => window.vix.serve(p, a, e, n), [program, args, spec.env ?? {}, port]);
    console.log(JSON.stringify({ server: name, ms: served.ms }));
    served.requests = [];
    for (const r of spec.requests ?? []) {
      const res = await page.evaluate((b) => window.vix.generate(b), r.body);
      if (res.png) fs.writeFileSync(path.join(outDir, `${r.name}.png`), Buffer.from(res.png, 'base64'));
      delete res.png;
      served.requests.push({ name: r.name, ...res });
      console.log(JSON.stringify(served.requests.at(-1)));
    }
    fs.writeFileSync(path.join(outDir, `${name}.log`), await page.evaluate(() => window.vix.stop()));
  }
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify({ gpu, staged, bootMs, results, served }, null, 2));
} finally {
  await ctx.close();
}
