// 瓦片画布：改自 @pixstudio/tiles-kit 的 PMTilesMapViewer（PixPlaza 看超清图的那个查看器）。
// 留下它的画法：按物理像素选层（瓦片只缩小、不放大）、缺的块先拿祖先层那块放大垫着、位图 LRU 缓存。
// 改了的地方：
// - 不管手势：缩放、平移、翻页、下滑关的规则都在 MediaViewer，算好了调 setView，这里只管画（一帧最多画一次）；
// - 缓存按字节限额（原来按 600 块算，手机上能吃掉好几百兆）；
// - 最底下先垫一张占位图（作品的缩略图、参考图本身，画布管着、换掉就关），瓦片到了盖上去；
//   只画在图的范围里，边上补满的那截不画；
// - 分块放大边跑边看（tiles-kit 的 UpsampledSource + MutableTileStore 那套）：占位图上面再垫一层原图的瓦片
//   （按放大倍数拉大），主层是拼到哪儿的瓦片（带透明度，还没拼的地方露底）；拼好一块就 refresh 它盖住的那些，
//   新的到之前旧的照画，不闪；
// - 背景透明，露出预览器自己的底色（下滑关时底色变淡也跟着）。
import type { TileSource } from "./source";

type CacheVal = ImageBitmap | "pending" | "empty";

/** 一层瓦片：k 是这层图拉大几倍正好盖满成品（垫底的原图 = 放大倍数，成品自己 = 1） */
interface Layer {
  source: TileSource;
  k: number;
  key: string;   // 缓存键的前缀
}

const CACHE_BYTES = 160 * 1024 * 1024;   // 解码后的位图按 RGBA 算
const MAX_INFLIGHT = 12;

export class TileCanvas {
  private ctx: CanvasRenderingContext2D;
  private main: Layer | null = null;
  private under: Layer | null = null;
  private placeholder: ImageBitmap | null = null;
  private tiled = false;   // 这张有瓦片：瓦片源到之前不算画好
  private W = 1;           // 图的像素（最高层）
  private H = 1;
  private scale = 1;       // 屏幕 CSS 像素 / 图像素
  private cx = 0;          // 画布正中对着图上哪一点（图像素）
  private cy = 0;
  private cache = new Map<string, CacheVal>();
  private stale = new Set<string>();   // 主层里拼了新块、要重取的（旧的照画）
  private bytes = 0;
  private inflight = 0;
  private gen = 0;         // 换图后，上一张还在路上的瓦片作废
  private queued = false;
  private destroyed = false;
  private ro: ResizeObserver;
  /** 每画完一帧报一次：-1 还没东西可画（有瓦片的是瓦片源还没到），0 画全了，n 还缺 n 块（祖先层、占位图垫着） */
  onDrawn: ((missing: number) => void) | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建画布上下文");
    this.ctx = ctx;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.resize();
  }

  /** 换一张图：尺寸（还不知道给 0，知道了再调一次）、有没有瓦片（有的话瓦片源到了 setSource） */
  setImage(width: number, height: number, tiled: boolean): void {
    this.clearCache();
    this.gen++;
    this.W = Math.max(1, width);
    this.H = Math.max(1, height);
    this.tiled = tiled;
    this.main = null;
    this.under = null;
    this.setPlaceholder(null);
  }

  setSource(source: TileSource): void {
    this.main = { source, k: 1, key: "" };
    this.W = Math.max(1, source.meta.width);
    this.H = Math.max(1, source.meta.height);
    this.requestRender();
  }

  /** 垫在主层下面的一层：原图的瓦片，拉大 k 倍正好盖满成品（分块放大边跑边看） */
  setUnderlay(source: TileSource, k: number): void {
    this.under = { source, k, key: "u" };
    this.requestRender();
  }

  setPlaceholder(bitmap: ImageBitmap | null): void {
    this.placeholder?.close();
    this.placeholder = bitmap;
    this.requestRender();
  }

  /** 主层里这些地方（成品像素的 [左, 上, 宽, 高]）变了：盖住它们的瓦片各层都重取，新的到之前旧的照画 */
  refresh(rects: [number, number, number, number][]): void {
    const main = this.main;
    if (!main) return;
    const m = main.source.meta;
    for (const [key, v] of this.cache) {
      if (key.startsWith("u")) continue;
      const [z, x, y] = key.split("/").map(Number);
      const span = m.tileSize * 2 ** (m.maxZoom - z);
      const hit = rects.some(([rx, ry, rw, rh]) =>
        rx < (x + 1) * span && x * span < rx + rw && ry < (y + 1) * span && y * span < ry + rh);
      if (!hit) continue;
      if (v === "empty") this.cache.delete(key);   // 原来这块一点都没拼：直接再要
      else if (v !== "pending") this.stale.add(key);
    }
    this.requestRender();
  }

  /** scale：屏幕 CSS 像素 / 图像素；(cx, cy)：画布正中对着图上哪一点 */
  setView(scale: number, cx: number, cy: number): void {
    if (scale === this.scale && cx === this.cx && cy === this.cy) return;
    this.scale = scale;
    this.cx = cx;
    this.cy = cy;
    this.requestRender();
  }

  destroy(): void {
    this.destroyed = true;
    this.ro.disconnect();
    this.clearCache();
    this.placeholder?.close();
  }

  private resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.requestRender();
  }

  private requestRender(): void {
    if (this.queued || this.destroyed) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.render();
    });
  }

  // ---------- 缓存 ----------
  private clearCache(): void {
    for (const v of this.cache.values()) if (typeof v !== "string") v.close();
    this.cache.clear();
    this.stale.clear();
    this.bytes = 0;
  }

  private touch(key: string): CacheVal | undefined {
    const v = this.cache.get(key);
    if (v !== undefined) {
      this.cache.delete(key);
      this.cache.set(key, v);
    }
    return v;
  }

  private static size(v: CacheVal | undefined): number {
    return v && typeof v !== "string" ? v.width * v.height * 4 : 0;
  }

  private cacheSet(key: string, v: CacheVal): void {
    const old = this.cache.get(key);
    if (old && typeof old !== "string") old.close();
    this.bytes += TileCanvas.size(v) - TileCanvas.size(old);
    this.cache.delete(key);
    this.cache.set(key, v);
    for (const [k, ev] of this.cache) {   // 最久没画到的先扔
      if (this.bytes <= CACHE_BYTES) break;
      if (ev === "pending" || k === key) continue;
      this.bytes -= TileCanvas.size(ev);
      if (typeof ev !== "string") ev.close();
      this.cache.delete(k);
      this.stale.delete(k);
    }
  }

  /** 要一块。refresh：旧的照画着，新的到了再换（重取的时候不先标成 pending） */
  private async request(layer: Layer, z: number, x: number, y: number, key: string, refresh = false): Promise<void> {
    if (this.inflight >= MAX_INFLIGHT) return;   // 之后的帧会再要
    const gen = this.gen;
    if (refresh) this.stale.delete(key);
    else this.cacheSet(key, "pending");
    this.inflight++;
    try {
      const data = await layer.source.getTile(z, x, y);
      const bitmap = data instanceof Blob ? await createImageBitmap(data) : data;
      if (this.destroyed || gen !== this.gen) bitmap?.close();
      else this.cacheSet(key, bitmap ?? "empty");
    } catch (err) {
      console.warn(`瓦片没拿到 ${key}`, err);
      if (this.destroyed || gen !== this.gen) return;
      if (refresh) this.stale.add(key);           // 下一帧再试
      else this.cache.delete(key);
    } finally {
      this.inflight--;
      if (!this.destroyed) this.requestRender();
    }
  }

  // ---------- 画 ----------
  private drawAncestor(layer: Layer, tz: number, tx: number, ty: number, x: number, y: number, w: number,
                       h: number): void {
    const { minZoom, tileSize } = layer.source.meta;
    for (let az = tz - 1; az >= minZoom && az >= tz - 5; az--) {
      const f = 1 << (tz - az);
      const c = this.touch(`${layer.key}${az}/${Math.floor(tx / f)}/${Math.floor(ty / f)}`);
      if (c && typeof c !== "string") {
        const sub = tileSize / f;
        this.ctx.drawImage(c, (tx % f) * sub, (ty % f) * sub, sub, sub, x, y, w, h);
        return;
      }
    }
  }

  /** 画一层看得到的那几块：按物理像素向上取层（瓦片只被缩小，不被放大；超过最高层就只能放大）。返回还缺几块 */
  private drawLayer(layer: Layer, dpr: number, ox: number, oy: number): number {
    const { ctx, canvas } = this;
    const m = layer.source.meta;
    const s = this.scale * dpr * layer.k;              // 设备像素 / 这层图的像素
    const zoom = m.maxZoom + Math.log2(this.scale * layer.k);
    const tz = Math.min(m.maxZoom, Math.max(m.minZoom, Math.ceil(zoom + Math.log2(dpr) - 1e-9)));
    // 放大过原图像素（CSS 100%）就照原样看清每个像素；垫底的原图本来就是拉大的样子，一直抹平
    ctx.imageSmoothingEnabled = layer.k > 1 || this.scale <= 1;
    const span = m.tileSize * 2 ** (m.maxZoom - tz);   // 这一层一块盖住这层图多少像素
    const last = 2 ** tz - 1;
    const vx0 = Math.max(0, -ox / s);
    const vy0 = Math.max(0, -oy / s);
    const vx1 = Math.min(m.width, (canvas.width - ox) / s);
    const vy1 = Math.min(m.height, (canvas.height - oy) / s);
    let missing = 0;
    for (let ty = Math.floor(vy0 / span); ty <= Math.min(last, Math.floor((vy1 - 1e-9) / span)); ty++) {
      for (let tx = Math.floor(vx0 / span); tx <= Math.min(last, Math.floor((vx1 - 1e-9) / span)); tx++) {
        // 瓦片矩形一律取整到物理像素：非整数缩放时半像素抗锯齿会在瓦片之间露缝
        const ax = Math.round(ox + tx * span * s);
        const ay = Math.round(oy + ty * span * s);
        const w = Math.round(ox + (tx + 1) * span * s) - ax;
        const h = Math.round(oy + (ty + 1) * span * s) - ay;
        const key = `${layer.key}${tz}/${tx}/${ty}`;
        const c = this.touch(key);
        if (c && typeof c !== "string") {
          ctx.drawImage(c, ax, ay, w, h);
          if (this.stale.has(key)) {
            void this.request(layer, tz, tx, ty, key, true);
            missing++;
          }
        } else if (c !== "empty") {
          if (c === undefined) void this.request(layer, tz, tx, ty, key);
          this.drawAncestor(layer, tz, tx, ty, ax, ay, w, h);
          missing++;
        }
      }
    }
    return missing;
  }

  private render(): void {
    if (this.destroyed) return;
    const { ctx, canvas } = this;
    const pw = canvas.width;
    const ph = canvas.height;
    const dpr = pw / Math.max(1, canvas.clientWidth);
    const s = this.scale * dpr;                   // 设备像素 / 图像素
    const ox = pw / 2 - this.cx * s;              // 图左上角落在画布哪里
    const oy = ph / 2 - this.cy * s;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pw, ph);
    const x0 = Math.round(ox);
    const y0 = Math.round(oy);
    const x1 = Math.round(ox + this.W * s);
    const y1 = Math.round(oy + this.H * s);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, x1 - x0, y1 - y0);
    ctx.clip();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    if (this.placeholder) ctx.drawImage(this.placeholder, x0, y0, x1 - x0, y1 - y0);
    let missing = this.tiled || !this.placeholder ? -1 : 0;
    if (this.main) {
      missing = this.under ? this.drawLayer(this.under, dpr, ox, oy) : 0;
      missing += this.drawLayer(this.main, dpr, ox, oy);
    }
    ctx.restore();
    this.onDrawn?.(missing);
  }
}
