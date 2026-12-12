// 单测用的假编解码和假引擎（Node 里没有 canvas）：「PNG」只有真的文件头（probe 认得），后面直接跟 RGBA；
// 缩放是最近邻。只给 *.test.ts 用。
import type { ImageDataLike } from "./edit";
import { Aborted, type Engine, type EngineRequest, type Progress } from "./engine";
import type { Raster } from "./raster";

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function fakePng(p: ImageDataLike): Blob {
  const head = new Uint8Array(33);
  head.set(SIGNATURE);
  const view = new DataView(head.buffer);
  view.setUint32(8, 13);
  head.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, p.width);
  view.setUint32(20, p.height);
  head.set([8, 6, 0, 0, 0], 24);
  return new Blob([head, new Uint8Array(p.data)], { type: "image/png" });
}

export async function readFake(blob: Blob): Promise<ImageDataLike> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const width = view.getUint32(16), height = view.getUint32(20);
  return { width, height, data: new Uint8ClampedArray(bytes.slice(33, 33 + width * height * 4)) };
}

export function solid(width: number, height: number, rgba: [number, number, number, number]): ImageDataLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { width, height, data };
}

export const fakeRaster: Raster = {
  decode: readFake,
  encode: async (p) => fakePng(p),
  async resize(p, width, height) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const sx = Math.min(p.width - 1, Math.floor((x * p.width) / width)), sy = Math.min(p.height - 1, Math.floor((y * p.height) / height));
        data.set(p.data.subarray((sy * p.width + sx) * 4, (sy * p.width + sx) * 4 + 4), (y * width + x) * 4);
      }
    }
    return { width, height, data };
  },
  thumb: async (blob) => new Blob([blob], { type: "image/webp" }),
};

/** 假引擎：出一张纯色图（生成是红的，放大照原图拉大）；gate 给了就每步等它放行，测取消 */
export function testEngine(opts: { ok?: boolean; gate?: () => Promise<void>; fail?: string } = {}) {
  const requests: EngineRequest[] = [];
  const engine: Engine & { requests: EngineRequest[]; ok: boolean } = {
    requests,
    ok: opts.ok ?? true,
    state() { return { ok: this.ok, detail: this.ok ? "" : "模型还没下载", gpu: "测试" }; },
    async run(req, on: (p: Progress) => void, signal) {
      requests.push(req);
      for (let i = 1; i <= 2; i++) {
        if (opts.gate) await opts.gate();
        if (signal.aborted) throw new Aborted();
        on({ stage: "采样", value: i, max: 2, preview: req.kind === "generate" && req.preview ? fakePng(solid(2, 2, [0, 0, 0, 255])) : undefined });
      }
      if (opts.fail) throw new Error(opts.fail);
      if (req.kind === "upscale") {
        const src = await readFake(req.image);
        return fakePng(await fakeRaster.resize(src, src.width * req.scale, src.height * req.scale));
      }
      return fakePng(solid(req.width, req.height, [255, 0, 0, 255]));
    },
  };
  return engine;
}
