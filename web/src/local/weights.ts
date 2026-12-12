// 模型管理：清单里的权重下到 OPFS 的 models/（盒里挂在 /models），在 Worker 里按 Range 断点续传、边下边算
// SHA-256（download.worker.ts）；对上了写一个 <文件>.ok 记哈希，扫描时大小和标记都对才算下好。
import type { WeightKey } from "./models";

export const DIRECTORY = "models";

/** 下了能干什么：出图必需的、改图才要的、放大才要的、只是看采样预览的 */
export type WeightUse = "出图" | "改图" | "放大" | "预览";

export interface WeightFile {
  key: WeightKey;
  use: WeightUse;
  label: string;
  file: string;
  size: number;
  sha256: string;
  url: string | null;          // null：还没传到能直接下的地方
  license: string;
}

const hf = (repo: string, rev: string, file: string) => `https://huggingface.co/${repo}/resolve/${rev}/${file}`;

// 选型见 docs/2026-12/设计.md 第 3.1 节；文本编码器是 unsloth IQ4_XS 去掉 output.weight 的重打包
// （models/strip_gguf.py），放大是 RealESRGAN_x4plus 转的 f16 safetensors，这两个待传 HF
export const MANIFEST: WeightFile[] = [
  { key: "dit", use: "出图", label: "主模型（Turbo，Q4_K）", file: "Qwen-Image-2.1-Turbo-AD-Q4_K.gguf", size: 4201694944,
    sha256: "4bb73c53cbe284bbd6d69b9fdc59539c531f0389dd2aa567663d777f8130bc59",
    url: hf("AtomicChat/Qwen-Image-2.1-Turbo-GGUF", "cbcb9ff83b17e1eeef693479a8d34cea355a0ee4", "Qwen-Image-2.1-Turbo-AD-Q4_K.gguf"),
    license: "Qwen Research License（非商用）" },
  { key: "te", use: "出图", label: "文本编码器（Qwen3-VL-8B，IQ4_XS）", file: "Qwen3-VL-8B-Instruct-IQ4_XS-noout.gguf",
    size: 4070783776, sha256: "08ca62bfdb1487ef9b55f8f7647d490d0e6bf2ea752d06b103a3e0aa06ab571e", url: null,
    license: "Apache-2.0" },
  { key: "vae", use: "出图", label: "VAE（texture-fix）", file: "texture_fix_vae_for_qwen_image_2.1_bf16.safetensors", size: 675509688,
    sha256: "36f56608b02077a50a08ea3dbcdb88351298ceba49948f41f9f87186378e6908",
    url: hf("madebyollin/texture-fix-vae-for-qwen-image-2.1", "9a10df811f183323e4e94d255c18add1924ce340",
      "texture_fix_vae_for_qwen_image_2.1_bf16.safetensors"),
    license: "Qwen Research License（非商用）" },
  { key: "tae", use: "预览", label: "采样预览（TAEQI2.1）", file: "taeqi2_1.safetensors", size: 30591264,
    sha256: "6578b31cc5e336233a2c842eba61b56425bbcac97c7088705f7c7db93291887e",
    url: hf("madebyollin/taeqi2_1", "5d62f11fee0068b4df7bd699ddab685e32174010", "taeqi2_1.safetensors"), license: "MIT" },
  { key: "vision", use: "改图", label: "视觉编码器（改图用）", file: "mmproj-Qwen3VL-8B-Instruct-Q8_0.gguf", size: 752289728,
    sha256: "c6ba85508d82f42590e6eb77d5340369ab6fecf107a7561d809523d8aa5f3bfd",
    url: hf("Qwen/Qwen3-VL-8B-Instruct-GGUF", "f982a07559d4a2f6c8744d840bf6fccab30eea96", "mmproj-Qwen3VL-8B-Instruct-Q8_0.gguf"),
    license: "Apache-2.0" },
  { key: "upscaler", use: "放大", label: "放大（RealESRGAN x4plus）", file: "RealESRGAN_x4plus-f16.safetensors", size: 33461622,
    sha256: "c861d1daff1890b23cf8ad967a6dacfbb80df17beb755d9b60246c22f79d45b2", url: null, license: "BSD-3-Clause" },
];

export interface WeightStatus {
  file: WeightFile;
  have: number;                // 已经在盘上的字节
  ready: boolean;
}

/** 界面上的一行：queued 排着、loading 在下、failed 上回没下成（error 写原因） */
export interface WeightView {
  key: WeightKey;
  use: WeightUse;
  label: string;
  file: string;
  size: number;
  have: number;
  license: string;
  available: boolean;          // 有下载地址
  state: "ready" | "missing" | "queued" | "loading" | "failed";
  error: string | null;
}

type Download = (key: WeightKey, on: (done: number) => void, signal: AbortSignal) => Promise<void>;

/** 一次下一个：排进来的按顺序下，取消清掉排着的并停下在下的 */
export class DownloadQueue {
  private pending: WeightKey[] = [];
  private active: { key: WeightKey; abort: AbortController } | null = null;
  private errors = new Map<WeightKey, string>();
  private running: Promise<void> | null = null;

  constructor(private download: Download, private changed: () => void) {}

  add(keys: WeightKey[]): void {
    for (const key of keys) {
      if (this.active?.key === key || this.pending.includes(key)) continue;
      this.errors.delete(key);
      this.pending.push(key);
    }
    this.changed();
    this.running ??= this.pump().finally(() => { this.running = null; });
  }

  cancel(): void {
    this.pending = [];
    this.active?.abort.abort();
    this.changed();
  }

  state(key: WeightKey): { state: "queued" | "loading" | "failed" | null; error: string | null } {
    if (this.active?.key === key) return { state: "loading", error: null };
    if (this.pending.includes(key)) return { state: "queued", error: null };
    const error = this.errors.get(key) ?? null;
    return { state: error ? "failed" : null, error };
  }

  /** 测试用：排着的都下完 */
  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private async pump(): Promise<void> {
    let key: WeightKey | undefined;
    while ((key = this.pending.shift())) {
      const abort = new AbortController();
      this.active = { key, abort };
      this.changed();
      try {
        await this.download(key, () => this.changed(), abort.signal);
      } catch (err) {
        if (!abort.signal.aborted) this.errors.set(key, (err as Error).message || "下载出错");
      } finally {
        this.active = null;
        this.changed();
      }
    }
  }
}

export interface WeightStore {
  readonly directory: string;
  ready(key: WeightKey): boolean;
  files(): Partial<Record<WeightKey, string>>;
  view(): WeightView[];
  onChange(listener: () => void): void;
  /** 排进下载（断点续传、核哈希），一次下一个 */
  fetch(keys: WeightKey[]): void;
  cancel(): void;
}

/** fake：假引擎用，什么都当下好了 */
export async function weightStore(fake = false): Promise<WeightStore> {
  const listeners: (() => void)[] = [];
  const status = new Map<WeightKey, WeightStatus>();
  // 开发时 ?models=/models/ 从本地静态服务下（engine/browser/serve.mjs 的 /models/）
  const base = new URLSearchParams(location.search).get("models");
  const manifest = MANIFEST.map((f) => ({ ...f, url: base ? new URL(f.file, new URL(base, location.href)).href : f.url }));
  const dir = fake ? null : await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY, { create: true });

  async function scan(f: WeightFile): Promise<WeightStatus> {
    if (!dir) return { file: f, have: f.size, ready: true };
    const read = async (name: string) => {
      try {
        return await (await dir.getFileHandle(name)).getFile();
      } catch {
        return null;
      }
    };
    const data = await read(f.file);
    const mark = await read(`${f.file}.ok`);
    const have = data?.size ?? 0;
    return { file: f, have, ready: have === f.size && (await mark?.text())?.trim() === f.sha256 };
  }

  for (const f of manifest) status.set(f.key, await scan(f));
  const changed = () => listeners.forEach((l) => l());

  async function download(key: WeightKey, on: (done: number) => void, signal: AbortSignal): Promise<void> {
    const st = status.get(key);
    if (!st) throw new Error(`清单里没有 ${key}`);
    const f = st.file;
    if (!f.url) throw new Error("还没有下载地址");
    if (!dir || st.ready) return;
    await navigator.storage.persist?.();
    const worker = new Worker(new URL("./download.worker.ts", import.meta.url), { type: "module" });
    try {
      await new Promise<void>((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("已取消", "AbortError")), { once: true });
        worker.onmessage = (e: MessageEvent<{ done?: number; ok?: true; error?: string }>) => {
          if (e.data.error) reject(new Error(e.data.error));
          else if (e.data.ok) resolve();
          else if (e.data.done !== undefined) {
            st.have = e.data.done;
            on(e.data.done);
          }
        };
        worker.onerror = (e) => reject(new Error(e.message || "下载出错"));
        worker.postMessage({ directory: DIRECTORY, file: f.file, url: f.url, size: f.size, sha256: f.sha256 });
      });
    } finally {
      worker.terminate();
      status.set(key, await scan(f));
    }
  }

  const queue = new DownloadQueue(download, changed);
  return {
    directory: DIRECTORY,
    ready: (key) => status.get(key)?.ready ?? false,
    files: () => Object.fromEntries([...status.values()].filter((s) => s.ready).map((s) => [s.file.key, s.file.file])),
    view: () => [...status.values()].map(({ file: f, have, ready }) => {
      const q = queue.state(f.key);
      return { key: f.key, use: f.use, label: f.label, file: f.file, size: f.size, have, license: f.license,
        available: Boolean(f.url), state: ready ? "ready" : q.state ?? "missing", error: q.error };
    }),
    onChange: (l) => { listeners.push(l); },
    fetch: (keys) => queue.add(keys),
    cancel: () => queue.cancel(),
  };
}
