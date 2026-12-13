// 引擎：本地服务交一单、拿回一张 PNG。真的在 box.ts（h5box 里的 sd-server）；这里是接口和不要显卡的假引擎
// （界面开发、端到端测试用：照尺寸画一张渐变，带上提示词）。

export interface GenerateRequest {
  kind: "generate";
  prompt: string;
  width: number;
  height: number;
  seed: number;
  refs: Blob[];
  init?: Blob;          // 局部重绘：从这张起步，蒙版外每一步钉回它
  mask?: Blob;          // 白的是要重画的
  preview: boolean;     // 要不要采样预览
}

export interface UpscaleRequest {
  kind: "upscale";
  image: Blob;
  scale: number;
}

export type EngineRequest = GenerateRequest | UpscaleRequest;

/** 显存档：WebGPU 问不到显存多大，用户在模型文件面板里选；引擎据此定预算、权重放哪（box.ts） */
export const VRAM_TIERS = [
  { id: "8g", label: "8–12 GB", note: "编码、采样、解码各段跑完就放掉权重" },
  { id: "16g", label: "16 GB 及以上", note: "文本编码器和 DiT 常驻显存，接着出图每张快 2–3 秒" },
] as const;
export type VramTier = (typeof VRAM_TIERS)[number]["id"];
export const isVramTier = (v: unknown): v is VramTier => VRAM_TIERS.some((t) => t.id === v);

/** 跑到哪儿了：阶段名、进度（有的话）、最新一张预览（有的话） */
export interface Progress {
  stage: string;
  value?: number;
  max?: number;
  preview?: Blob;
}

export interface EngineState {
  ok: boolean;
  detail: string;         // 不能用时说为什么
  gpu: string | null;
}

export interface Engine {
  state(): EngineState;
  /** 跑一单；signal 取消时尽快以 AbortError 结束 */
  run(req: EngineRequest, on: (p: Progress) => void, signal: AbortSignal): Promise<Blob>;
}

export class Aborted extends Error {
  constructor() {
    super("已取消");
    this.name = "AbortError";
  }
}

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) return reject(new Aborted());
  const t = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => { clearTimeout(t); reject(new Aborted()); }, { once: true });
});

/** 假引擎：照尺寸画一张跟种子有关的渐变，8 步、每步 stepMs；放大就是把原图拉大 */
export function fakeEngine(stepMs = 150): Engine {
  const paint = async (w: number, h: number, seed: number, text: string) => {
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext("2d")!;
    const hue = seed % 360;
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, `hsl(${hue} 70% 55%)`);
    g.addColorStop(1, `hsl(${(hue + 120) % 360} 70% 35%)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#fff";
    ctx.font = `${Math.round(Math.min(w, h) / 16)}px sans-serif`;
    ctx.fillText(text.slice(0, 40), w / 20, h / 2, w * 0.9);
    return c.convertToBlob({ type: "image/png" });
  };
  return {
    state: () => ({ ok: true, detail: "", gpu: "假引擎" }),
    async run(req, on, signal) {
      if (req.kind === "upscale") {
        on({ stage: "放大" });
        await sleep(stepMs, signal);
        const bitmap = await createImageBitmap(req.image);
        const c = new OffscreenCanvas(bitmap.width * req.scale, bitmap.height * req.scale);
        c.getContext("2d")!.drawImage(bitmap, 0, 0, c.width, c.height);
        return c.convertToBlob({ type: "image/png" });
      }
      on({ stage: "编码提示词" });
      await sleep(stepMs, signal);
      for (let i = 1; i <= 8; i++) {
        await sleep(stepMs, signal);
        const preview = req.preview ? await paint(Math.max(1, req.width >> 3), Math.max(1, req.height >> 3), req.seed, "") : undefined;
        on({ stage: "采样", value: i, max: 8, preview });
      }
      on({ stage: "解码" });
      await sleep(stepMs, signal);
      return paint(req.width, req.height, req.seed, req.prompt);
    },
  };
}
