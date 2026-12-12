// 查看器的画布：一张位图按视图画满舞台（缩放平移由 MediaViewer 算好调 setView，这里只管画，一帧最多画一次）。
// 先垫作品流里的缩略图，原图解码好了换上；放大过原图像素（CSS 100%）就照原样看清每个像素。
// 背景透明，露出查看器自己的底色（下滑关时底色变淡也跟着）。

export class PictureCanvas {
  private ctx: CanvasRenderingContext2D;
  private bitmap: ImageBitmap | null = null;
  private full = false;    // 画的是原图（不是缩略图）
  private W = 1;           // 图的像素
  private H = 1;
  private scale = 1;       // 屏幕 CSS 像素 / 图像素
  private cx = 0;          // 画布正中对着图上哪一点（图像素）
  private cy = 0;
  private queued = false;
  private destroyed = false;
  private ro: ResizeObserver;
  /** 每画完一帧报一次：-1 还没东西可画，1 先垫着缩略图，0 原图画上了 */
  onDrawn: ((missing: number) => void) | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建画布上下文");
    this.ctx = ctx;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.resize();
  }

  /** 换一张图：尺寸（还不知道给 0，知道了再调一次）；上一张的位图放掉 */
  setImage(width: number, height: number): void {
    this.W = Math.max(1, width);
    this.H = Math.max(1, height);
    this.setBitmap(null, false);
  }

  /** 画这张位图（缩略图或原图）；原图到了之后再来的缩略图不要 */
  setBitmap(bitmap: ImageBitmap | null, full: boolean): void {
    if (bitmap && this.full && !full) {
      bitmap.close();
      return;
    }
    this.bitmap?.close();
    this.bitmap = bitmap;
    this.full = Boolean(bitmap) && full;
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
    this.bitmap?.close();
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

  private render(): void {
    if (this.destroyed) return;
    const { ctx, canvas } = this;
    const pw = canvas.width;
    const ph = canvas.height;
    const s = this.scale * (pw / Math.max(1, canvas.clientWidth));   // 设备像素 / 图像素
    const x0 = Math.round(pw / 2 - this.cx * s);
    const y0 = Math.round(ph / 2 - this.cy * s);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pw, ph);
    if (this.bitmap) {
      ctx.imageSmoothingEnabled = !this.full || this.scale <= 1;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(this.bitmap, x0, y0, Math.round(this.W * s), Math.round(this.H * s));
    }
    this.onDrawn?.(this.bitmap ? (this.full ? 0 : 1) : -1);
  }
}
