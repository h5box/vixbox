// 解码、缩放、编码：浏览器里用 OffscreenCanvas（页面和 Worker 都有）；Node 测试换成假的（见 service.test.ts）。
import type { ImageDataLike, Mask } from "./edit";

export const THUMB_SIDE = 640;   // 缩略图长边（卡片、托盘、封面用；点开大图才要原图）

export interface Raster {
  /** RGBA 像素，按 EXIF 转正 */
  decode(blob: Blob): Promise<ImageDataLike>;
  encode(pixels: ImageDataLike): Promise<Blob>;           // PNG
  resize(pixels: ImageDataLike, width: number, height: number): Promise<ImageDataLike>;
  thumb(blob: Blob): Promise<Blob>;                       // WebP，长边 THUMB_SIDE
}

/** 灰度蒙版：取红色通道（编辑器画的是白底黑字或反过来，都只看亮度） */
export function toMask(p: ImageDataLike): Mask {
  const data = new Uint8Array(p.width * p.height);
  for (let i = 0; i < data.length; i++) data[i] = p.data[i * 4];
  return { width: p.width, height: p.height, data };
}

export function fromMask(m: Mask): ImageDataLike {
  const data = new Uint8ClampedArray(m.width * m.height * 4);
  for (let i = 0; i < m.data.length; i++) data.set([m.data[i], m.data[i], m.data[i], 255], i * 4);
  return { width: m.width, height: m.height, data };
}

/** 整张填成一种颜色（扩图补的灰边） */
export function filled(width: number, height: number, rgba: [number, number, number, number]): ImageDataLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { width, height, data };
}

/** 从一张图上裁一块 */
export function crop(p: ImageDataLike, x: number, y: number, width: number, height: number): ImageDataLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let j = 0; j < height; j++) data.set(p.data.subarray(((y + j) * p.width + x) * 4, ((y + j) * p.width + x + width) * 4), j * width * 4);
  return { width, height, data };
}

/** 把一张图原样贴到另一张上 (x, y) */
export function paste(dst: ImageDataLike, src: ImageDataLike, x: number, y: number): void {
  for (let j = 0; j < src.height; j++) dst.data.set(src.data.subarray(j * src.width * 4, (j + 1) * src.width * 4), ((y + j) * dst.width + x) * 4);
}

function canvas(width: number, height: number) {
  const c = new OffscreenCanvas(width, height);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("浏览器不给 2D 画布");
  return [c, ctx] as const;
}

function toImageData(p: ImageDataLike): ImageData {
  return p instanceof ImageData ? p : new ImageData(new Uint8ClampedArray(p.data), p.width, p.height);
}

export const canvasRaster: Raster = {
  async decode(blob) {
    const bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    const [, ctx] = canvas(bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    return ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
  },
  async encode(p) {
    const [c, ctx] = canvas(p.width, p.height);
    ctx.putImageData(toImageData(p), 0, 0);
    return c.convertToBlob({ type: "image/png" });
  },
  async resize(p, width, height) {
    if (p.width === width && p.height === height) return p;
    const bitmap = await createImageBitmap(toImageData(p), { premultiplyAlpha: "none", resizeWidth: width,
      resizeHeight: height, resizeQuality: "high" });
    const [, ctx] = canvas(width, height);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    return ctx.getImageData(0, 0, width, height);
  },
  async thumb(blob) {
    const probe = await createImageBitmap(blob);
    const k = Math.min(1, THUMB_SIDE / Math.max(probe.width, probe.height));
    const width = Math.max(1, Math.round(probe.width * k)), height = Math.max(1, Math.round(probe.height * k));
    probe.close();
    const bitmap = await createImageBitmap(blob, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" });
    const [c, ctx] = canvas(width, height);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    return c.convertToBlob({ type: "image/webp", quality: 0.85 });
  },
};
