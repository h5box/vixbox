// 真引擎：页面里开一个 h5box，盒里常驻 sd-server（stable-diffusion.cpp + ggml-webgpu），经 box.fetch 发
// /sdcpp/v1/* 请求：交任务、轮询进度和采样预览、取消。放大另起 sd-cli -M upscale（sd-server 没有单独的放大接口）。
// 模型在 OPFS 的 models/ 下，盒里挂在 /models；用哪几个文件由模型管理给（weights.ts）。
import { Aborted, type Engine, type EngineRequest, type EngineState, type Progress, type VramTier } from "./engine";
import type { WeightKey } from "./models";

/** 用到的 h5box 接口（h5box 的 dist 运行时按地址加载，不打进包里） */
interface BoxProcess extends PromiseLike<number> {
  kill(): Promise<void>;
}
interface Box {
  installFiles(files: { path: string; url: string; size: number; mode: number }[]): Promise<void>;
  mount(path: string, source: { type: "opfs"; directory: string }): Promise<unknown>;
  unmount(path: string): Promise<void>;
  run(exe: string, args: string[], opts: { env?: Record<string, string>; cwd?: string;
    onStdout?: (d: Uint8Array) => void; onStderr?: (d: Uint8Array) => void }): BoxProcess;
  fetch(port: number, req: { method?: string; path: string; headers?: Record<string, string>; body?: string }):
    Promise<{ status: number; body: Uint8Array }>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  readFile(path: string): Promise<Uint8Array<ArrayBuffer>>;
  remove(path: string): Promise<void>;
}

export interface BoxConfig {
  h5box: string;                                     // h5box 的 dist/ 地址（有 h5box.js 和 worker）
  apps: string;                                      // sd-server.wasm、sd-cli.wasm 所在的地址
  models: string;                                    // OPFS 里放模型的目录
  files(): Partial<Record<WeightKey, string>>;       // 现在下好了哪些权重（键 → 文件名）
  vram(): VramTier;                                  // 显存档（用户在模型文件面板选）
  onChange(): void;                                  // 状态变了（起来了、挂了）
  log?(line: string): void;
}

const PORT = 7861;
const POLL_MS = 500;
const STAGES: Record<string, string> = {
  queued: "排队", waiting: "排队", preparing: "准备", loading: "载入模型", conditioning: "编码提示词",
  vae_encode: "编码原图", sampling: "采样", vae_decode: "解码", encoding: "保存", upscaling: "放大",
};
const REQUIRED: WeightKey[] = ["dit", "te", "vae"];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function base64(blob: Blob): Promise<string> {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return url.slice(url.indexOf(",") + 1);
}

const fromBase64 = (b64: string, type = "image/png") => new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type });

function lines(onLine: (line: string) => void) {
  const dec = new TextDecoder();
  let rest = "";
  return (data: Uint8Array) => {
    const parts = (rest + dec.decode(data, { stream: true })).split(/\r?\n|\r/);
    rest = parts.pop() ?? "";
    for (const line of parts) if (line) onLine(line);
  };
}

/** 各显存档给 sd.cpp 的显存预算（GGML_WEBGPU_MEMORY_MIB）和权重放法。8–12 GB：每段跑完放掉权重
 *  （--params-backend disk），预算只管一段能不能整块跑：5120 时带参考图改图每步分段重传 DiT，6144 只有第一步，
 *  8192 页面峰值 7.2 GB、8 GB 卡放不下。16 GB：权重留在显存，预算装得下文本编码器 + DiT，VAE 轮换。
 *  超出实际显存时驱动换页、不报错，解码慢 5 倍以上（设计 4.1） */
const TIERS: Record<VramTier, { mib: number; disk: boolean }> = {
  "8g": { mib: 6144, disk: true },
  "16g": { mib: 8192, disk: false },
};

export const tierEnv = (tier: VramTier) => ({ GGML_WEBGPU_MEMORY_MIB: String(TIERS[tier].mib) });

/** sd-server 的启动参数：Turbo 的步表、8 步、CFG 1 在这里定死；改图要视觉编码器 */
export function serverArgs(files: Partial<Record<WeightKey, string>>, tier: VramTier): string[] {
  const m = (k: WeightKey) => `/models/${files[k]}`;
  return [
    "--diffusion-model", m("dit"), "--llm", m("te"), "--vae", m("vae"),
    ...(files.vision ? ["--llm_vision", m("vision")] : []),
    "--sigmas", "qwen-image-2.1-turbo", "--steps", "8", "--cfg-scale", "1.0", "--sampling-method", "euler",
    ...(TIERS[tier].disk ? ["--params-backend", "disk"] : []), "--vae-tiling", "-t", "4",
    "--listen-ip", "127.0.0.1", "--listen-port", String(PORT), "--no-media-view", "--output-dir", "/tmp/sd-out",
  ];
}

export class BoxEngine implements Engine {
  private box: Promise<Box> | null = null;
  private server: { key: string; proc: BoxProcess; up: Promise<void> } | null = null;
  private mounted: string | null = null;              // 挂 /models 时已下好的文件
  private failed: string | null = null;

  constructor(private readonly cfg: BoxConfig) {}

  state(): EngineState {
    const files = this.cfg.files();
    const missing = REQUIRED.filter((k) => !files[k]);
    if (missing.length) return { ok: false, detail: "模型还没下载", gpu: null };
    if (this.failed) return { ok: false, detail: this.failed, gpu: null };
    return { ok: true, detail: "", gpu: null };
  }

  /** 失败过的再试一次（用户点重试、下好了新权重） */
  reset(): void {
    this.failed = null;
    this.cfg.onChange();
  }

  private open(): Promise<Box> {
    this.box ??= (async () => {
      const { boot } = await import(/* @vite-ignore */ new URL("h5box.js", this.cfg.h5box).href);
      const box = (await boot({ baseUrl: this.cfg.h5box })) as Box;
      const files = [];
      for (const name of ["sd-server", "sd-cli"]) {
        const url = new URL(`${name}.wasm`, this.cfg.apps).href;
        const head = await fetch(url, { method: "HEAD", cache: "no-store" });
        if (!head.ok) throw new Error(`${name}.wasm 取不到（HTTP ${head.status}）`);
        // 换了构建就换地址：盒子按地址缓存懒装的文件
        const version = (head.headers.get("etag") ?? "").replace(/\W/g, "");
        files.push({ path: `/usr/bin/${name}`, url: `${url}?v=${version}`, size: Number(head.headers.get("content-length")), mode: 0o755 });
      }
      await box.installFiles(files);
      return box;
    })();
    return this.box;
  }

  private async call<T>(path: string, body?: unknown): Promise<T> {
    const box = await this.open();
    const res = await box.fetch(PORT, body === undefined ? { path }
      : { method: "POST", path, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const text = new TextDecoder().decode(res.body);
    if (res.status >= 400) throw new Error(`引擎 ${path}：HTTP ${res.status} ${text.slice(0, 300)}`);
    return JSON.parse(text) as T;
  }

  private async stop(): Promise<void> {
    if (!this.server) return;
    await this.server.proc.kill();
    await this.server.proc.then(() => {}, () => {});
    this.server = null;
  }

  /** 盒里的 /models 跟上已下好的权重：h5box 只在挂载时读一遍 OPFS 目录，之后页面里下好的文件盒里看不到，
   *  所以组合变了就重挂（先停掉开着权重的 sd-server） */
  private async models(): Promise<Box> {
    const box = await this.open();
    const key = Object.values(this.cfg.files()).sort().join("\n");
    if (this.mounted === key) return box;
    await this.stop();
    if (this.mounted !== null) await box.unmount("/models");
    this.mounted = null;
    await box.mount("/models", { type: "opfs", directory: this.cfg.models });
    this.mounted = key;
    return box;
  }

  /** 起好 sd-server：权重组合变了（新下了视觉编码器）、换了显存档就重起 */
  private async ready(): Promise<void> {
    const box = await this.models();
    const tier = this.cfg.vram();
    const args = serverArgs(this.cfg.files(), tier), env = tierEnv(tier);
    const key = [...args, env.GGML_WEBGPU_MEMORY_MIB].join(" ");
    if (this.server?.key === key) return this.server.up;
    await this.stop();
    const tail: string[] = [];
    const take = lines((line) => {
      tail.push(line);
      if (tail.length > 40) tail.shift();
      this.cfg.log?.(line);
    });
    const proc = box.run("/usr/bin/sd-server", args, { env, cwd: "/models", onStdout: take, onStderr: take });
    let exited: string | null = null;
    proc.then((code) => { exited = `退出码 ${code}`; }, (e) => { exited = String(e); });
    const up = (async () => {
      for (;;) {
        if (exited !== null) {
          if (this.server?.proc === proc) this.server = null;
          throw new Error(`sd-server 退出了（${exited}）：${tail.slice(-5).join(" / ")}`);
        }
        try {
          await this.call("/sdcpp/v1/capabilities");
          return;
        } catch {
          await sleep(500);
        }
      }
    })();
    this.server = { key, proc, up };
    return up;
  }

  async run(req: EngineRequest, on: (p: Progress) => void, signal: AbortSignal): Promise<Blob> {
    try {
      return req.kind === "upscale" ? await this.upscale(req.image, req.scale, on, signal) : await this.generate(req, on, signal);
    } catch (e) {
      if ((e as Error).name !== "AbortError" && /退出了|取不到|boot/.test((e as Error).message)) {
        this.failed = (e as Error).message;
        this.cfg.onChange();
      }
      throw e;
    }
  }

  private async generate(req: Extract<EngineRequest, { kind: "generate" }>, on: (p: Progress) => void, signal: AbortSignal) {
    on({ stage: "启动引擎" });
    await this.ready();
    if (signal.aborted) throw new Aborted();
    const { id } = await this.call<{ id: string }>("/sdcpp/v1/img_gen", {
      prompt: req.prompt, width: req.width, height: req.height, seed: req.seed,
      ref_images: await Promise.all(req.refs.map(base64)),
      init_image: req.init ? await base64(req.init) : null,
      mask_image: req.mask ? await base64(req.mask) : null,
      ...(req.init ? { strength: 1 } : {}),
      // 预览用潜空间到 RGB 的线性投影（CPU 上算，1/16 分辨率）：TAE 要占显存，会把 DiT 权重挤出去、每步重传
      preview: req.preview ? "proj" : "none", preview_interval: 1,
      output_format: "png", embed_image_metadata: false,
    });
    let shown = "";
    let seen: Steps | null = null;
    for (;;) {
      if (signal.aborted) {
        // 请求取消就回去：引擎到下一个检查点自己停，后面交的排在它后面
        await this.call(`/sdcpp/v1/jobs/${id}/cancel`, {}).catch(() => {});
        throw new Aborted();
      }
      const job = await this.call<SdJob>(`/sdcpp/v1/jobs/${id}`);
      const read = readProgress(job, seen);
      seen = read.seen;
      let preview: Blob | undefined;
      if (job.preview?.b64_json && `${job.preview.pass}/${job.preview.step}` !== shown) {
        shown = `${job.preview.pass}/${job.preview.step}`;
        preview = fromBase64(job.preview.b64_json);
      }
      if (read.stage) on({ stage: read.stage, ...read.steps, preview });
      if (job.status === "completed") {
        const b64 = job.result?.images?.[0]?.b64_json;
        if (!b64) throw new Error("引擎跑完了但没有出图");
        return fromBase64(b64);
      }
      if (job.status === "failed") throw new Error(`引擎出错：${job.error?.message ?? JSON.stringify(job.error)}`);
      if (job.status === "cancelled") throw new Aborted();
      await sleep(POLL_MS);
    }
  }

  /** 放大：sd-cli -M upscale（模型原生 4 倍；×2 再缩一半） */
  private async upscale(image: Blob, scale: number, on: (p: Progress) => void, signal: AbortSignal): Promise<Blob> {
    const model = this.cfg.files().upscaler;
    if (!model) throw new Error("放大模型还没下载");
    const box = await this.models();
    const input = `/tmp/up-${Date.now()}.png`, output = `${input}.out.png`;
    await box.writeFile(input, new Uint8Array(await image.arrayBuffer()));
    on({ stage: "放大" });
    const take = lines((line) => this.cfg.log?.(line));
    const proc = box.run("/usr/bin/sd-cli", ["-M", "upscale", "--upscale-model", `/models/${model}`, "-i", input, "-o", output],
      { env: tierEnv(this.cfg.vram()), cwd: "/models", onStdout: take, onStderr: take });
    const stop = () => { proc.kill().catch(() => {}); };
    signal.addEventListener("abort", stop, { once: true });
    try {
      const code = await proc;
      if (signal.aborted) throw new Aborted();
      if (code !== 0) throw new Error(`放大失败（退出码 ${code}）`);
      const out = new Blob([await box.readFile(output)], { type: "image/png" });
      return scale === 4 ? out : half(out);
    } finally {
      signal.removeEventListener("abort", stop);
      await box.remove(input).catch(() => {});
      await box.remove(output).catch(() => {});
    }
  }
}

async function half(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  const w = Math.round(bitmap.width / 2), h = Math.round(bitmap.height / 2);
  const small = await createImageBitmap(bitmap, { resizeWidth: w, resizeHeight: h, resizeQuality: "high" });
  bitmap.close();
  const c = new OffscreenCanvas(w, h);
  c.getContext("2d")!.drawImage(small, 0, 0);
  small.close();
  return c.convertToBlob({ type: "image/png" });
}

export interface SdJob {
  status: "queued" | "generating" | "completed" | "failed" | "cancelled";
  error: { message?: string } | null;
  progress?: { stage: string; completed: number | null; total: number | null; unit: string | null };
  preview?: { pass: number; step: number; total_steps?: number; b64_json: string } | null;
  result?: { images?: { b64_json: string }[] } | null;
}

type Steps = { value: number; max: number };

/** sd-server 的进度换成卡片上的阶段和步数。`--params-backend disk` 下每步都从模型文件重载权重，轮询多半赶上
 *  loading：见过采样步数（进度或每步的预览）之后的 loading 算采样，步数走满后的 loading 是在载入 VAE，算解码。
 *  seen 是上一次读到的采样步数，返回新的 */
export function readProgress(job: Pick<SdJob, "progress" | "preview">, seen: Steps | null) {
  const p = job.progress;
  let next = seen;
  if (p?.stage === "sampling" && p.unit === "steps" && p.total) next = { value: p.completed ?? 0, max: p.total };
  const pv = job.preview;
  if (pv?.total_steps && pv.step > (next?.value ?? -1)) next = { value: pv.step, max: pv.total_steps };
  let stage = p?.stage ?? null;
  if (stage === "loading" && next) stage = next.value >= next.max ? "vae_decode" : "sampling";
  // 分块进度：采样前是在编码原图、参考图，采样后是解码
  if (stage === "tiling") stage = next ? "vae_decode" : "vae_encode";
  return { stage: stage && (STAGES[stage] ?? stage), steps: stage === "sampling" ? next : null, seen: next };
}
