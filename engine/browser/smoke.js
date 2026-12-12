// 引擎冒烟页（drive.mjs 驱动）：模型流式拷进 OPFS，h5box 里跑 apps/ 的程序（sd-cli 等，WebGPU），出图读回。
import { boot } from './h5box/h5box.js';

/** OPFS 下放模型的目录，盒里挂在 /models。 */
const MODELS = 'vixbox/models';
/** sd-cli 的 -o 写这里（盒内内存文件系统），run() 读回后删掉。 */
const OUT = '/tmp/out.png';

let box;

function say(line) {
  console.log(line);
  document.getElementById('log').textContent += `${line}\n`;
}

async function opfsDir(path) {
  let dir = await navigator.storage.getDirectory();
  for (const name of path.split('/')) dir = await dir.getDirectoryHandle(name, { create: true });
  return dir;
}

/** 页面拿到的 WebGPU 适配器（盒里进程经 GPU Worker 用同一块卡）与存储配额。 */
async function gpu() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  const quota = await navigator.storage.estimate();
  if (!adapter) return { adapter: null, quota };
  const limits = ['maxBufferSize', 'maxStorageBufferBindingSize', 'maxComputeWorkgroupStorageSize', 'maxComputeInvocationsPerWorkgroup'];
  const { vendor, architecture, device, description, isFallbackAdapter } = adapter.info;
  return {
    adapter: { vendor, architecture, device, description, isFallbackAdapter },
    features: [...adapter.features].sort(),
    limits: Object.fromEntries(limits.map((k) => [k, adapter.limits[k]])),
    quota,
  };
}

/** 把 models/<名> 流式拷进 OPFS，大小相同则跳过；返回各文件字节数与耗时。 */
async function stage(names) {
  const dir = await opfsDir(MODELS);
  const done = [];
  for (const name of names) {
    const res = await fetch(`models/${name}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`models/${name}: HTTP ${res.status}`);
    const size = Number(res.headers.get('content-length'));
    const handle = await dir.getFileHandle(name, { create: true });
    if ((await handle.getFile()).size === size) {
      await res.body.cancel();
      done.push({ name, size, ms: 0 });
      continue;
    }
    const t0 = performance.now();
    let got = 0;
    let next = 0;
    const count = new TransformStream({
      transform(chunk, ctl) {
        got += chunk.byteLength;
        if (got >= next) {
          say(`${name}: ${Math.floor((got / size) * 100)}%`);
          next += size / 10;
        }
        ctl.enqueue(chunk);
      },
    });
    await res.body.pipeThrough(count).pipeTo(await handle.createWritable());
    done.push({ name, size, ms: Math.round(performance.now() - t0) });
  }
  return done;
}

/** 开盒、把 apps/<名>.wasm 懒装成 /usr/bin/<名>、挂 OPFS 模型目录；返回耗时（毫秒）。 */
async function start(programs) {
  const t0 = performance.now();
  box = await boot({ baseUrl: new URL('h5box/', location.href) });
  const files = [];
  for (const name of programs) {
    const app = new URL(`apps/${name}.wasm`, location.href).href;
    const head = await fetch(app, { method: 'HEAD', cache: 'no-store' });
    if (!head.ok) throw new Error(`apps/${name}.wasm: HTTP ${head.status}`);
    const size = Number(head.headers.get('content-length'));
    // 换了构建就换地址：盒子按地址缓存懒装的文件。
    const version = (head.headers.get('etag') ?? '').replace(/\W/g, '');
    files.push({ path: `/usr/bin/${name}`, url: `${app}?v=${version}`, size, mode: 0o755 });
  }
  await box.installFiles(files);
  await box.mount('/models', { type: 'opfs', directory: MODELS });
  return Math.round(performance.now() - t0);
}

function lines(onLine) {
  const dec = new TextDecoder();
  let rest = '';
  return (data) => {
    const parts = (rest + dec.decode(data, { stream: true })).split(/\r?\n|\r/);
    rest = parts.pop();
    for (const line of parts) if (line) onLine(line);
  };
}

/** 跑一次 /usr/bin/<program>（出图写 /tmp/out.png）；返回退出码、耗时、日志与 base64 的出图。 */
async function run(program, args, env = {}) {
  const log = [];
  const take = lines((line) => {
    log.push(line);
    if (!/\|\s*\d+\/\d+ - /.test(line)) say(line);
  });
  const t0 = performance.now();
  const code = await box.run(`/usr/bin/${program}`, args, { env, cwd: '/models', onStdout: take, onStderr: take });
  const ms = Math.round(performance.now() - t0);
  let png = null;
  if (await box.exists(OUT)) {
    const bytes = await box.readFile(OUT);
    await box.remove(OUT);
    png = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
      reader.readAsDataURL(new Blob([bytes]));
    });
  }
  return { code, ms, log: log.join('\n'), png };
}

/** 盒里起着的服务：{ port, proc, log }。 */
let server = null;

async function call(path, body) {
  const req = body === undefined ? { path } : { method: 'POST', path, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  const res = await box.fetch(server.port, req);
  const text = new TextDecoder().decode(res.body);
  if (res.status >= 400) throw new Error(`${path}: HTTP ${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

/** 后台起 /usr/bin/<program>（sd-server），等 port 上的 /sdcpp/v1/capabilities 答应；返回耗时与能力表。 */
async function serve(program, args, env, port) {
  const log = [];
  const take = lines((line) => {
    log.push(line);
    say(line);
  });
  const t0 = performance.now();
  const proc = box.run(`/usr/bin/${program}`, args, { env, cwd: '/models', onStdout: take, onStderr: take });
  let exited = null;
  proc.then((code) => (exited = code), (err) => (exited = String(err)));
  server = { port, proc, log };
  for (;;) {
    if (exited !== null) throw new Error(`${program} 退出了（${exited}）：\n${log.slice(-20).join('\n')}`);
    try {
      const caps = await call('/sdcpp/v1/capabilities');
      return { ms: Math.round(performance.now() - t0), caps };
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

/** 提交一张图（POST /sdcpp/v1/img_gen），轮询到结束；返回耗时、各阶段耗时、出图（base64）与是否见过预览。 */
async function generate(body) {
  const t0 = performance.now();
  const { id } = await call('/sdcpp/v1/img_gen', body);
  const stages = [];
  let previews = 0;
  let lastPreview = '';
  for (;;) {
    const job = await call(`/sdcpp/v1/jobs/${id}`);
    const p = job.progress ?? {};
    const key = `${p.stage}/${p.detail}`;
    if (stages.at(-1)?.key !== key) stages.push({ key, at: Math.round(performance.now() - t0) });
    if (job.preview && `${job.preview.pass}/${job.preview.step}` !== lastPreview) {
      lastPreview = `${job.preview.pass}/${job.preview.step}`;
      previews++;
    }
    if (['completed', 'failed', 'cancelled'].includes(job.status)) {
      const ms = Math.round(performance.now() - t0);
      say(`${id} ${job.status} ${ms} ms ${stages.map((s) => `${s.key}@${s.at}`).join(' ')}`);
      return { status: job.status, error: job.error, ms, stages, previews, png: job.result?.images?.[0]?.b64_json ?? null };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** 停掉 serve() 起的服务，返回它的日志。 */
async function stop() {
  await server.proc.kill();
  await server.proc.then(() => {}, () => {});
  const log = server.log.join('\n');
  server = null;
  return log;
}

window.vix = { gpu, stage, start, run, serve, generate, stop };
say('ready');
