// 改图（局部重绘 / 扩图）在页面里做的那部分：裁哪块、在多大的画布上画、蒙版怎么扩成格子、贴回时怎么羽化。
// 照 imagine server/models/common.py（原来是 ComfyUI 节点），这里只有几何和像素运算，不碰 canvas（见 raster.ts）。
// 交给 sd.cpp 的约定（src/api/templates/image_inpaint.dgl）：参考图缩到跟输出同面积、边对齐 32；蒙版灰度过 0.5
// 算要画，按 latent 格子（16px）取最大——一格里涂到一点就整格重画，格子外每一步钉回原图。
import { RequestError } from "./errors";
import { outpaintPrompt } from "./models";
import { EDIT_PIXELS } from "./params";
import { crop, filled, fromMask, paste, type Raster, toMask } from "./raster";

export const EDIT_SIDE = 1024;          // 改图画布约 1024²：小块放大了画、细节清楚，大图缩小画；浏览器里不再往上加
export const OUTPAINT_CAP = 4096 * 4096; // 扩图成品的像素上限，超了先把原图缩小再补边
export const CROP_CONTEXT = 2;          // 局部重绘裁的一块是涂的外框的几倍：四周各留出半个外框给模型看
export const CROP_MIN = 512;            // 裁的一块边长至少这么多原图像素（原图没这么大就是整张）
export const CROP_ASPECT = 3;           // 太细长的往短边补，长宽比不超过 3
export const CELL = 16;                 // latent 格子
export const GROW = 16;                 // 涂的地方往外扩多少（画布像素）再定格子：边上一圈也重画，笔刷没涂满也不留残边
export const FEATHER = 8;               // 贴回时格子边界两侧各羽化这么多（画布像素），圆掉格子的台阶

export interface Box { x: number; y: number; width: number; height: number }

/** 面积约 side²、比例不变、边取整到 32；特别细长的长边不超过 2·side（面积跟着变小） */
export function canvasSize(width: number, height: number, side = EDIT_SIDE): [number, number] {
  const ratio = width / height;
  const k = Math.min(1, (2 * side) / Math.max(Math.sqrt(side * side * ratio), Math.sqrt((side * side) / ratio)));
  const edge = (v: number) => Math.max(32, Math.round((v * k) / 32) * 32);
  return [edge(Math.sqrt(side * side * ratio)), edge(Math.sqrt((side * side) / ratio))];
}

/** 局部重绘在原图上裁哪一块：涂的外框（蒙版像素）换算到原图，放大 CROP_CONTEXT 倍、至少 CROP_MIN、
 *  长宽比不超过 CROP_ASPECT，以外框为中心，碰到原图的边就往里挪 */
export function cropBox(size: [number, number], maskSize: [number, number], painted: [number, number, number, number]): Box {
  const [width, height] = size;
  const [maskW, maskH] = maskSize;
  const left = (painted[0] * width) / maskW, right = (painted[2] * width) / maskW;
  const top = (painted[1] * height) / maskH, bottom = (painted[3] * height) / maskH;
  let w = Math.min(width, Math.max(CROP_MIN, Math.ceil((right - left) * CROP_CONTEXT)));
  let h = Math.min(height, Math.max(CROP_MIN, Math.ceil((bottom - top) * CROP_CONTEXT)));
  if (w > h * CROP_ASPECT) h = Math.min(height, Math.ceil(w / CROP_ASPECT));
  if (h > w * CROP_ASPECT) w = Math.min(width, Math.ceil(h / CROP_ASPECT));
  return { x: Math.min(Math.max(0, Math.round((left + right - w) / 2)), width - w),
    y: Math.min(Math.max(0, Math.round((top + bottom - h) / 2)), height - h), width: w, height: h };
}

/** 一张灰度蒙版（每像素一字节）：宽、高、值 0–255 */
export interface Mask { width: number; height: number; data: Uint8Array }

/** 涂过的外框 [左, 上, 右, 下)（右、下不含），没涂返回 null */
export function paintedBox(m: Mask, threshold = 128): [number, number, number, number] | null {
  let left = m.width, top = m.height, right = -1, bottom = -1;
  for (let y = 0; y < m.height; y++) {
    const row = y * m.width;
    for (let x = 0; x < m.width; x++) {
      if (m.data[row + x] < threshold) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      bottom = y;
    }
  }
  return right < 0 ? null : [left, top, right + 1, bottom + 1];
}

/** 涂的地方往外扩 r 像素（方形结构元，先横后竖） */
export function grow(m: Mask, r: number): Mask {
  const pass = (src: Uint8Array, w: number, h: number, horizontal: boolean) => {
    const out = new Uint8Array(src.length);
    const [n, lines] = horizontal ? [w, h] : [h, w];
    const at = (line: number, i: number) => (horizontal ? line * w + i : i * w + line);
    for (let line = 0; line < lines; line++) {
      for (let i = 0; i < n; i++) {
        let v = 0;
        for (let k = Math.max(0, i - r); k <= Math.min(n - 1, i + r) && v < 255; k++) v = Math.max(v, src[at(line, k)]);
        out[at(line, i)] = v;
      }
    }
    return out;
  };
  const once = pass(m.data, m.width, m.height, true);
  return { width: m.width, height: m.height, data: pass(once, m.width, m.height, false) };
}

/** 跟 sd.cpp 一样定重画的格子：过 0.5 算涂了，一格里有一点就整格；返回画布大小的 0/255 */
export function cells(m: Mask, cell = CELL): Mask {
  const out = new Uint8Array(m.data.length);
  for (let cy = 0; cy < m.height; cy += cell) {
    for (let cx = 0; cx < m.width; cx += cell) {
      const y1 = Math.min(m.height, cy + cell), x1 = Math.min(m.width, cx + cell);
      let hit = false;
      for (let y = cy; y < y1 && !hit; y++) {
        for (let x = cx; x < x1; x++) if (m.data[y * m.width + x] >= 128) { hit = true; break; }
      }
      if (!hit) continue;
      for (let y = cy; y < y1; y++) out.fill(255, y * m.width + cx, y * m.width + x1);
    }
  }
  return { width: m.width, height: m.height, data: out };
}

/** 方框模糊（半径 r，先横后竖），给贴回的蒙版圆掉格子的台阶 */
export function feather(m: Mask, r: number): Mask {
  const pass = (src: Uint8Array, w: number, h: number, horizontal: boolean) => {
    const out = new Uint8Array(src.length);
    const [n, lines] = horizontal ? [w, h] : [h, w];
    const at = (line: number, i: number) => (horizontal ? line * w + i : i * w + line);
    for (let line = 0; line < lines; line++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += src[at(line, Math.min(n - 1, Math.max(0, k)))];
      for (let i = 0; i < n; i++) {
        out[at(line, i)] = Math.round(sum / (2 * r + 1));
        sum += src[at(line, Math.min(n - 1, i + r + 1))] - src[at(line, Math.max(0, i - r))];
      }
    }
    return out;
  };
  return { width: m.width, height: m.height, data: pass(pass(m.data, m.width, m.height, true), m.width, m.height, false) };
}

export type Pads = { left: number; right: number; top: number; bottom: number };

export interface OutpaintPlan {
  scale: number;        // 原图先缩到多少（超了上限才 <1）
  width: number;        // 缩过的原图
  height: number;
  pads: Pads;           // 四边各补多少像素（8 的倍数）
  feathering: number;   // 原图里靠补边那一圈渐变多宽
}

/** 扩图：四边各扩原图的几成；成品超了 OUTPAINT_CAP 先把原图等比缩小 */
export function outpaintPlan(width: number, height: number, grow: Pads): OutpaintPlan {
  const area = width * (1 + grow.left + grow.right) * height * (1 + grow.top + grow.bottom);
  let scale = 1;
  if (area > OUTPAINT_CAP) {
    scale = Math.sqrt(OUTPAINT_CAP / area);
    width = Math.floor(width * scale);
    height = Math.floor(height * scale);
  }
  const pad = (side: keyof Pads) => Math.floor(Math.floor((side === "left" || side === "right" ? width : height) * grow[side]) / 8) * 8;
  const pads = { left: pad("left"), right: pad("right"), top: pad("top"), bottom: pad("bottom") };
  return { scale, width, height, pads, feathering: Math.max(8, Math.floor(Math.min(width, height) / 16)) };
}

/** 扩图贴回的蒙版（照 ComfyUI ImagePadForOutpaint）：补的边全是 255；原图里离补边不到 feathering 的那圈
 *  按 ((f−d)/f)² 渐变，没补的边不渐变 */
export function outpaintMask(plan: OutpaintPlan): Mask {
  const { width: w, height: h, pads, feathering: f } = plan;
  const W = w + pads.left + pads.right, H = h + pads.top + pads.bottom;
  const data = new Uint8Array(W * H).fill(255);
  const soft = f > 0 && f * 2 < h && f * 2 < w;
  for (let i = 0; i < h; i++) {
    for (let j = 0; j < w; j++) {
      let v = 0;
      if (soft) {
        const d = Math.min(pads.top ? i : h, pads.bottom ? h - i : h, pads.left ? j : w, pads.right ? w - j : w);
        if (d < f) v = ((f - d) / f) ** 2;
      }
      data[(i + pads.top) * W + j + pads.left] = Math.round(v * 255);
    }
  }
  return { width: W, height: H, data };
}

/** 把 src（RGBA）按 mask 贴到 dst（RGBA）的 (x, y)：mask 0 不动，255 全换，中间按比例混 */
export function composite(dst: ImageDataLike, src: ImageDataLike, mask: Mask, x: number, y: number): void {
  for (let j = 0; j < src.height; j++) {
    const dy = y + j;
    if (dy < 0 || dy >= dst.height) continue;
    for (let i = 0; i < src.width; i++) {
      const dx = x + i;
      if (dx < 0 || dx >= dst.width) continue;
      const a = mask.data[j * mask.width + i];
      if (!a) continue;
      const s = (j * src.width + i) * 4, d = (dy * dst.width + dx) * 4;
      for (let c = 0; c < 4; c++) dst.data[d + c] = Math.round(dst.data[d + c] + ((src.data[s + c] - dst.data[d + c]) * a) / 255);
    }
  }
}

/** ImageData 的形状（Node 里测试没有 ImageData） */
export interface ImageDataLike { width: number; height: number; data: Uint8ClampedArray }

/** 交给引擎的一单改图：在 width×height 的画布上照 refs 画（局部重绘另有起步图和蒙版），画完 finish 贴回成整张 */
export interface EditRun {
  prompt: string;
  width: number;
  height: number;
  refs: Blob[];
  init?: Blob;
  mask?: Blob;
  finish(result: Blob): Promise<Blob>;
}

async function source(r: Raster, blob: Blob): Promise<ImageDataLike> {
  const px = await r.decode(blob);
  if (px.width * px.height > EDIT_PIXELS) {
    throw new RequestError(`局部重绘、扩图的原图最大 8192×8192，这张是 ${px.width}×${px.height}`);
  }
  return px;
}

const binary = (m: Mask): Mask => ({ ...m, data: m.data.map((v) => (v >= 128 ? 255 : 0)) });

/** 局部重绘（Crop & Stitch）：只裁涂的那一块（留出周围）放大到画布上画，画完缩回去按羽化的格子贴上 */
export async function inpaintRun(r: Raster, image: Blob, maskImage: Blob, prompt: string): Promise<EditRun> {
  const src = await source(r, image);
  const painted = toMask(await r.decode(maskImage));
  const box = paintedBox(painted);
  if (!box) throw new RequestError("蒙版是空的：先涂出要改的地方");
  const { x, y, width: w, height: h } = cropBox([src.width, src.height], [painted.width, painted.height], box);
  const [cw, ch] = canvasSize(w, h);
  const region = await r.encode(await r.resize(crop(src, x, y, w, h), cw, ch));
  // 蒙版是编辑器工作尺寸的：按比例裁同一块、放到画布大小，外扩一圈；sd.cpp 按它定格子，贴回用同样的格子
  const kx = painted.width / src.width, ky = painted.height / src.height;
  const mx = Math.min(painted.width - 1, Math.round(x * kx)), my = Math.min(painted.height - 1, Math.round(y * ky));
  const part = crop(fromMask(painted), mx, my, Math.max(1, Math.min(painted.width - mx, Math.round(w * kx))),
    Math.max(1, Math.min(painted.height - my, Math.round(h * ky))));
  const redraw = grow(binary(toMask(await r.resize(part, cw, ch))), GROW);
  const stitch = fromMask(feather(cells(redraw), FEATHER));
  return {
    prompt, width: cw, height: ch, refs: [region], init: region, mask: await r.encode(fromMask(redraw)),
    async finish(result) {
      const back = await r.resize(await r.decode(result), w, h);
      composite(src, back, toMask(await r.resize(stitch, w, h)), x, y);
      return r.encode(src);
    },
  };
}

/** 扩图：补出灰边当参考图整张画；补的边全换，原图靠补边那圈渐变，别处一个像素不动 */
export async function outpaintRun(r: Raster, image: Blob, sides: Pads, text: string): Promise<EditRun> {
  let src = await source(r, image);
  const plan = outpaintPlan(src.width, src.height, sides);
  const { pads } = plan;
  if (!pads.left && !pads.right && !pads.top && !pads.bottom) throw new RequestError("扩图至少要选一边");
  if (plan.scale < 1) src = await r.resize(src, plan.width, plan.height);
  const W = plan.width + pads.left + pads.right, H = plan.height + pads.top + pads.bottom;
  const padded = filled(W, H, [128, 128, 128, 255]);
  paste(padded, src, pads.left, pads.top);
  const [cw, ch] = canvasSize(W, H);
  return {
    prompt: outpaintPrompt(pads, text), width: cw, height: ch, refs: [await r.encode(await r.resize(padded, cw, ch))],
    async finish(result) {
      composite(padded, await r.resize(await r.decode(result), W, H), outpaintMask(plan), 0, 0);
      return r.encode(padded);
    },
  };
}
