// 模型管理：清单里的权重下到 OPFS 的 models/（盒里挂在 /models），在 Worker 里按 Range 断点续传、边下边算
// SHA-256（download.worker.ts）；对上了写一个 <文件>.ok 记哈希，扫描时大小和标记都对才算下好。
import type { WeightKey } from "./models";

export const DIRECTORY = "models";

export interface WeightFile {
  key: WeightKey;
  label: string;
  file: string;
  size: number;
  sha256: string;
  url: string | null;          // null：还没传到能直接下的地方
  license: string;
}

const hf = (repo: string, rev: string, file: string) => `https://huggingface.co/${repo}/resolve/${rev}/${file}`;

// 选型见 docs/2026-12/设计.md 第 3 节；文本编码器是去掉 output.weight 的重打包（models/strip_gguf.py），待传 HF
export const MANIFEST: WeightFile[] = [
  { key: "dit", label: "主模型（Turbo，Q4_K）", file: "Qwen-Image-2.1-Turbo-AD-Q4_K.gguf", size: 4201694944,
    sha256: "4bb73c53cbe284bbd6d69b9fdc59539c531f0389dd2aa567663d777f8130bc59",
    url: hf("AtomicChat/Qwen-Image-2.1-Turbo-GGUF", "cbcb9ff83b17e1eeef693479a8d34cea355a0ee4", "Qwen-Image-2.1-Turbo-AD-Q4_K.gguf"),
    license: "Qwen Research License（非商用）" },
  { key: "te", label: "文本编码器（Qwen3-VL-8B，Q4_K_M）", file: "Qwen3VL-8B-Instruct-Q4_K_M-noout.gguf", size: 4517279776,
    sha256: "9a7289937c7bdc930b8c8d278adeead61160887ed6d8ac689ed199fc5d4e052e", url: null, license: "Apache-2.0" },
  { key: "vae", label: "VAE（texture-fix）", file: "texture_fix_vae_for_qwen_image_2.1_bf16.safetensors", size: 675509688,
    sha256: "36f56608b02077a50a08ea3dbcdb88351298ceba49948f41f9f87186378e6908",
    url: hf("madebyollin/texture-fix-vae-for-qwen-image-2.1", "9a10df811f183323e4e94d255c18add1924ce340",
      "texture_fix_vae_for_qwen_image_2.1_bf16.safetensors"),
    license: "Qwen Research License（非商用）" },
  { key: "tae", label: "采样预览（TAEQI2.1）", file: "taeqi2_1.safetensors", size: 30591264,
    sha256: "6578b31cc5e336233a2c842eba61b56425bbcac97c7088705f7c7db93291887e",
    url: hf("madebyollin/taeqi2_1", "5d62f11fee0068b4df7bd699ddab685e32174010", "taeqi2_1.safetensors"), license: "MIT" },
  { key: "vision", label: "视觉编码器（改图用）", file: "mmproj-Qwen3VL-8B-Instruct-Q8_0.gguf", size: 752289728,
    sha256: "c6ba85508d82f42590e6eb77d5340369ab6fecf107a7561d809523d8aa5f3bfd",
    url: hf("Qwen/Qwen3-VL-8B-Instruct-GGUF", "f982a07559d4a2f6c8744d840bf6fccab30eea96", "mmproj-Qwen3VL-8B-Instruct-Q8_0.gguf"),
    license: "Apache-2.0" },
];

export interface WeightStatus {
  file: WeightFile;
  have: number;                // 已经在盘上的字节
  ready: boolean;
}

export interface WeightStore {
  readonly directory: string;
  ready(key: WeightKey): boolean;
  files(): Partial<Record<WeightKey, string>>;
  list(): WeightStatus[];
  onChange(listener: () => void): void;
  /** 下载（断点续传、核哈希）；on 报这个文件下了多少 */
  download(key: WeightKey, on: (done: number, total: number) => void, signal?: AbortSignal): Promise<void>;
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

  return {
    directory: DIRECTORY,
    ready: (key) => status.get(key)?.ready ?? false,
    files: () => Object.fromEntries([...status.values()].filter((s) => s.ready).map((s) => [s.file.key, s.file.file])),
    list: () => [...status.values()].map((s) => ({ ...s })),
    onChange: (l) => { listeners.push(l); },
    async download(key, on, signal) {
      const f = status.get(key)?.file;
      if (!f) throw new Error(`清单里没有 ${key}`);
      if (!f.url) throw new Error(`${f.label} 还没有下载地址`);
      if (!dir || status.get(key)!.ready) return;
      await navigator.storage.persist?.();
      const worker = new Worker(new URL("./download.worker.ts", import.meta.url), { type: "module" });
      try {
        await new Promise<void>((resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new DOMException("已取消", "AbortError")), { once: true });
          worker.onmessage = (e: MessageEvent<{ done?: number; ok?: true; error?: string }>) => {
            if (e.data.error) reject(new Error(e.data.error));
            else if (e.data.ok) resolve();
            else if (e.data.done !== undefined) on(e.data.done, f.size);
          };
          worker.onerror = (e) => reject(new Error(e.message || "下载出错"));
          worker.postMessage({ directory: DIRECTORY, file: f.file, url: f.url, size: f.size, sha256: f.sha256 });
        });
      } finally {
        worker.terminate();
        status.set(key, await scan(f));
        changed();
      }
    },
  };
}
