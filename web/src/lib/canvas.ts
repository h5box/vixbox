// 改图编辑器用的画布：蒙版在工作尺寸上涂，导出成黑底白色的灰度图（白的是要改的地方）；
// 外扩、羽化、贴回都在服务端做。扩图不传图，只传四边各扩原图的几成。参考图太大的，传之前在这里缩。

export const BUDGET = 1328 * 1328;   // 工作尺寸上限：qwen21 大档实测过的像素量
export const THUMB = 256 * 256;      // 托盘缩略图
export const REF_BUDGET = 2048 * 2048;   // 参考图传之前缩到这么多像素以内：模型用的时候最多缩到 ~1632²
const REF_BYTES = 3 * 1024 * 1024;       // 像素没超、文件也不到这么大的原样传
const MULTIPLE = 16;                 // VAE 8 倍下采样 × patch 2
const MIN_SIDE = 256;
const OUTPAINT_CAP = 4096 * 4096;    // 跟 server/models/common.py 一致：扩图成品超了先把原图缩小

export interface Size { w: number; h: number }
export interface Pads { left: number; right: number; top: number; bottom: number }

/** 大图缩到像素预算以内，太小的图放到短边 256；比例不变，边长对齐到 16 */
export function workSize(w: number, h: number, budget = BUDGET): Size {
  const k = Math.min(Math.sqrt(budget / (w * h)), Math.max(1, MIN_SIDE / Math.min(w, h)));
  const snap = (n: number) => Math.max(MULTIPLE, Math.floor((n * k) / MULTIPLE) * MULTIPLE);
  return { w: snap(w), h: snap(h) };
}

/** 扩图成品多大，算法同服务端：每边按原图的几成、向下取整到 8 */
export function outpaintSize(w: number, h: number, pads: Pads): Size {
  const area = w * (1 + pads.left + pads.right) * h * (1 + pads.top + pads.bottom);
  if (area > OUTPAINT_CAP) {
    const k = Math.sqrt(OUTPAINT_CAP / area);
    w = Math.floor(w * k);
    h = Math.floor(h * k);
  }
  const px = (n: number, f: number) => Math.floor(Math.floor(n * f) / 8) * 8;
  return { w: w + px(w, pads.left) + px(w, pads.right), h: h + px(h, pads.top) + px(h, pads.bottom) };
}

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((done, fail) => {
    const im = new Image();
    im.onload = () => done(im);
    im.onerror = () => fail(new Error("图片读不出来"));
    im.src = url;
  });
}

export function canvas(size: Size): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = size.w;
  c.height = size.h;
  return [c, c.getContext("2d", { willReadFrequently: true })!];
}

export function toBlob(c: HTMLCanvasElement, type = "image/png", quality?: number): Promise<Blob> {
  return new Promise((done, fail) => c.toBlob((b) => (b ? done(b) : fail(new Error("导出失败"))), type, quality));
}

/** 大参考图先在浏览器里缩小再传：十几 MB 的原图上传、再转给远端都慢，模型用的时候本来就会缩。
 *  像素超了或文件太大才动：比例不变，有透明的存 PNG，其余 JPEG 0.92。读不出来就原样传，交给服务端报错。 */
export async function shrinkRef(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const area = img.naturalWidth * img.naturalHeight;
    if (area <= REF_BUDGET && file.size <= REF_BYTES) return file;
    const k = Math.min(1, Math.sqrt(REF_BUDGET / area));
    const [out, ctx] = canvas({ w: Math.max(1, Math.round(img.naturalWidth * k)),
                                h: Math.max(1, Math.round(img.naturalHeight * k)) });
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, out.width, out.height);
    const alpha = file.type !== "image/jpeg" && translucent(ctx.getImageData(0, 0, out.width, out.height).data);
    return await toBlob(out, alpha ? "image/png" : "image/jpeg", 0.92);
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function translucent(px: Uint8ClampedArray): boolean {
  for (let i = 3; i < px.length; i += 4) if (px[i] < 255) return true;
  return false;
}

/** 涂过的地方（alpha > 0）→ 灰度蒙版：涂得越实越白，没涂的全黑 */
export function maskPng(mask: HTMLCanvasElement): Promise<Blob> {
  const size = { w: mask.width, h: mask.height };
  const [out, ctx] = canvas(size);
  const src = mask.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, size.w, size.h).data;
  const px = ctx.createImageData(size.w, size.h);
  for (let i = 0; i < src.length; i += 4) {
    px.data[i] = px.data[i + 1] = px.data[i + 2] = src[i + 3];
    px.data[i + 3] = 255;
  }
  ctx.putImageData(px, 0, 0);
  return toBlob(out);
}

/** 托盘缩略图：原图叠上涂的红色（局部重绘），或者摆进补了灰边的画布里（扩图，跟模型看到的一样） */
export function thumbnail(img: HTMLImageElement, over: { mask?: HTMLCanvasElement; pads?: Pads }): Promise<Blob> {
  const w0 = img.naturalWidth;
  const h0 = img.naturalHeight;
  const p = over.pads ?? { left: 0, right: 0, top: 0, bottom: 0 };
  const full = { w: w0 * (1 + p.left + p.right), h: h0 * (1 + p.top + p.bottom) };
  const k = Math.min(1, Math.sqrt(THUMB / (full.w * full.h)));
  const [out, ctx] = canvas({ w: Math.round(full.w * k), h: Math.round(full.h * k) });
  ctx.fillStyle = "#808080";
  ctx.fillRect(0, 0, out.width, out.height);
  const dest = [w0 * p.left * k, h0 * p.top * k, w0 * k, h0 * k] as const;
  ctx.drawImage(img, ...dest);
  if (over.mask) {
    ctx.globalAlpha = 0.6;
    ctx.drawImage(over.mask, ...dest);
  }
  return toBlob(out);
}
