import type { AspectRow } from "../types";

/** 最接近这张图的比例。误差用比值的对数：16:9 和 9:16 互为倒数，线性差会偏向宽的那头 */
export function closestAspect(rows: AspectRow[], w: number, h: number): AspectRow | null {
  if (!w || !h) return null;
  let best: AspectRow | null = null;
  let bestErr = Infinity;
  for (const row of rows) {
    const err = Math.abs(Math.log(row.width / row.height / (w / h)));
    if (err < bestErr) { best = row; bestErr = err; }
  }
  return best;
}

/** 按比例缩进 span×span 的方框；短边留个下限，免得细成一条线 */
export function shapeBox(width: number, height: number, span: number): { w: number; h: number } {
  const ratio = width / height;
  const min = Math.max(4, Math.round(span / 9));
  return ratio >= 1
    ? { w: span, h: Math.max(min, Math.round(span / ratio)) }
    : { w: Math.max(min, Math.round(span * ratio)), h: span };
}
