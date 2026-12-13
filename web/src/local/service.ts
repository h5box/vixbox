// 本地服务：替代 imagine 的 FastAPI。提交、排队（一次跑一条）、取消、回收站、上传、导入；任务一有变化就发事件。
// 照 imagine server/service.py、app.py 的行为，去掉多引擎、远端、分块、视频。
import type { Job, Media, UploadInfo } from "../types";
import { inpaintRun, outpaintRun, type Pads } from "./edit";
import { type Engine, isVramTier, type Progress, VRAM_TIERS, type VramTier } from "./engine";
import { Conflict, NotFound, RequestError } from "./errors";
import type { Files } from "./files";
import { alphaPrompt, findModel, MODELS, QWEN, schema, summary, type Task, validate, type WeightKey } from "./models";
import { EDIT_PIXELS, type Env, MAX_PROMPT_CHARS, type Upload } from "./params";
import { MIME, probe, type Probed } from "./probe";
import type { Raster } from "./raster";
import { JobStore, type Stored, TERMINAL } from "./store";
import type { WeightStore } from "./weights";

export const UPLOAD_BYTES = 50 << 20;     // 上传、导入的单个文件上限
export const TRASH_DAYS = 30;             // 回收站里放多久自动彻底删除
const REF_PIXELS = 2048 * 2048;           // 作品当参考图超过这么大先缩
const ENGINE_ID = "local";
const ENGINE_LABEL = "本机";

export type Weights = Pick<WeightStore, "ready" | "files" | "view" | "fetch" | "cancel">;

export interface Deps {
  store: JobStore;
  files: Files;
  raster: Raster;
  engine: Engine;
  weights: Weights;
  vram: Setting<VramTier>;                // 显存档，记在页面上（localStorage）
  now?: () => number;                     // 秒
}

export interface Setting<T> {
  get(): T;
  set(value: T): void;
}

export type EventName = "job" | "deleted" | "trash" | "engines" | "weights";
type Listener = (event: EventName, data: unknown) => void;

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const newId = () => hex(crypto.getRandomValues(new Uint8Array(6)).buffer);

/** 校验后的取值 → 能存的 JSON：上传换成 id */
function plain(values: Record<string, unknown>): Record<string, unknown> {
  const isUpload = (v: unknown): v is Upload => typeof v === "object" && v !== null && "id" in v && "width" in v;
  return Object.fromEntries(Object.entries(values).map(([k, v]) =>
    [k, isUpload(v) ? v.id : Array.isArray(v) && v.length && isUpload(v[0]) ? v.map((u: Upload) => u.id) : v]));
}

export class Service {
  private readonly store: JobStore;
  private readonly files: Files;
  private readonly raster: Raster;
  private readonly engine: Engine;
  private readonly weights: Weights;
  private readonly vram: Setting<VramTier>;
  private readonly now: () => number;
  private readonly listeners = new Set<Listener>();
  private readonly uploads = new Map<string, Upload>();
  private current: { id: string; abort: AbortController; done: Promise<void> } | null = null;
  private pumping: Promise<void> | null = null;
  private weightsTimer: ReturnType<typeof setTimeout> | null = null;
  private haveWeights = "";

  constructor(d: Deps) {
    this.store = d.store;
    this.files = d.files;
    this.raster = d.raster;
    this.engine = d.engine;
    this.weights = d.weights;
    this.vram = d.vram;
    this.now = d.now ?? (() => Date.now() / 1000);
  }

  /** 页面打开时：上回没跑完的记成丢了（盒子跟着页面没了），排着的接着跑；过期的回收站清掉 */
  async start(): Promise<void> {
    for (const job of this.store.active()) {
      if (job.status === "running") await this.finish(job, "lost", "页面关过，这条没跑完");
    }
    for (const name of await this.files.list("previews")) await this.files.remove(`previews/${name}`);
    await this.purgeExpired();
    this.kick();
  }

  on(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: EventName, data: unknown): void {
    for (const l of this.listeners) l(event, data);
  }

  /** 引擎状态变了（模型下好、盒子起来）：界面重拉 */
  engineChanged(): void {
    this.emit("engines", this.engines());
    this.kick();
  }

  /** 权重在下、下好了：进度最多 5 帧一秒推给界面；下好的一变，引擎跟着变 */
  weightsChanged(): void {
    const have = Object.keys(this.weights.files()).sort().join();
    if (have !== this.haveWeights) {
      this.haveWeights = have;
      this.engineChanged();
    }
    this.weightsTimer ??= setTimeout(() => {
      this.weightsTimer = null;
      this.emit("weights", this.weights.view());
    }, 200);
  }

  weightList() {
    return this.weights.view();
  }

  fetchWeights(keys: unknown): { ok: true } {
    const known = new Set(this.weights.view().filter((w) => w.available).map((w) => w.key));
    if (!Array.isArray(keys) || !keys.length || !keys.every((k) => known.has(k))) throw new RequestError("要下的模型文件不对");
    this.weights.fetch(keys as WeightKey[]);
    return { ok: true };
  }

  cancelWeights(): { ok: true } {
    this.weights.cancel();
    return { ok: true };
  }

  // ---- 查询 ----

  app() {
    return { limits: { prompt_chars: MAX_PROMPT_CHARS, upload_bytes: UPLOAD_BYTES, edit_pixels: EDIT_PIXELS },
      engines: this.engines(), trash: this.store.trashCount() };
  }

  engines() {
    const s = this.engine.state();
    const queued = this.store.active().length;
    return [{ id: ENGINE_ID, label: ENGINE_LABEL, ok: s.ok, detail: s.detail, queue_remaining: queued, gpu: s.gpu,
      vram: { value: this.vram.get(), options: VRAM_TIERS } }];
  }

  /** 换显存档：引擎下一单按新档重起 sd-server */
  setVram(value: unknown): { ok: true } {
    if (!isVramTier(value)) throw new RequestError("显存档不对");
    this.vram.set(value);
    this.engineChanged();
    return { ok: true };
  }

  private env(uploads: Map<string, Upload>): Env {
    return {
      weightReady: (k) => this.weights.ready(k as WeightKey),
      upload: (id) => {
        const up = uploads.get(id);
        if (!up) throw new RequestError("参考图找不到了，重新放一次");
        return up;
      },
    };
  }

  models() {
    const env = this.env(new Map());
    const stats = this.stats();
    const rows = MODELS.map((m) => ({ ...schema(m, env), stats: stats.get(m.id) ?? { runs: 0 } }));
    const ready = rows.filter((r) => r.kind === "image" && r.ready);
    const s = this.engine.state();
    return { engine: ENGINE_ID, ok: s.ok, detail: s.detail, models: rows,
      defaults: { image: (ready.find((r) => r.primary) ?? ready[0])?.id ?? null, video: null } };
  }

  /** 模型面板上的封面和本机实测耗时（中位数） */
  private stats() {
    const acc = new Map<string, { runs: number; cover: Media | null; times: number[] }>();
    for (const job of this.store.finished()) {
      const row = acc.get(job.model) ?? { runs: 0, cover: null, times: [] };
      acc.set(job.model, row);
      row.runs++;
      row.cover ??= job.media[0] ?? null;
      if (job.finished_at && job.created_at) row.times.push(job.finished_at - job.created_at);
    }
    const median = (xs: number[]) => {
      if (!xs.length) return null;
      const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
      return Math.round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
    };
    return new Map([...acc].map(([id, r]) => [id, { runs: r.runs, cover: r.cover, median: median(r.times), median_turbo: null }]));
  }

  jobs(before: number | null, limit: number) {
    return { jobs: this.store.page(before, Math.max(1, Math.min(200, limit))), total: this.store.count() };
  }

  job(id: string): Stored {
    const job = this.store.get(id);
    if (!job) throw new NotFound("任务不存在");
    return job;
  }

  // ---- 上传 ----

  private async upload(id: string): Promise<Upload> {
    const hit = this.uploads.get(id);
    if (hit) return hit;
    const blob = /^[0-9a-f]{20}\.(png|jpg|webp|gif)$/.test(id) ? await this.files.get(`uploads/${id}`) : null;
    if (!blob) throw new RequestError("参考图找不到了，重新放一次");
    const found = probe(new Uint8Array(await blob.slice(0, 1 << 16).arrayBuffer()));
    const up = { id, width: found?.width ?? null, height: found?.height ?? null };
    this.uploads.set(id, up);
    return up;
  }

  private async sniff(blob: Blob, limit = UPLOAD_BYTES): Promise<Probed> {
    if (blob.size > limit) throw new RequestError(`图片超过 ${limit >> 20} MB`);
    const found = probe(new Uint8Array(await blob.slice(0, 1 << 16).arrayBuffer()));
    if (!found) throw new RequestError("不是能识别的图片（PNG / JPEG / WebP / GIF）");
    return found;
  }

  /** 按内容哈希落盘：同一张图传两次还是同一个文件 */
  async saveUpload(blob: Blob): Promise<UploadInfo> {
    const found = await this.sniff(blob);
    const id = hex(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())).slice(0, 20) + `.${found.type}`;
    if (!(await this.files.get(`uploads/${id}`))) await this.files.put(`uploads/${id}`, blob);
    this.uploads.set(id, { id, width: found.width, height: found.height });
    return { id, url: `/uploads/${id}`, width: found.width, height: found.height };
  }

  /** 作品库里的一张成品变成上传（当参考图、局部重绘、放大都从这儿来）；ref：当参考图，太大的先缩 */
  async uploadFromMedia(url: string, ref = false): Promise<UploadInfo> {
    const name = url.replace(/^\/media\//, "");
    const blob = /^[\w.-]+$/.test(name) ? await this.files.get(`media/${name}`) : null;
    if (!blob) throw new NotFound("作品文件找不到了");
    const found = await this.sniff(blob, Infinity);
    if (!ref || found.width * found.height <= REF_PIXELS) return this.saveUpload(blob);
    const k = Math.sqrt(REF_PIXELS / (found.width * found.height));
    const px = await this.raster.decode(blob);
    return this.saveUpload(await this.raster.encode(await this.raster.resize(px, Math.floor(found.width * k), Math.floor(found.height * k))));
  }

  // ---- 提交 ----

  async create(body: { model?: unknown; task?: unknown; values?: unknown; parent?: unknown }): Promise<Job> {
    const model = findModel(String(body.model ?? ""));
    const task = String(body.task ?? "generate") as Task;
    const raw = body.values ?? {};
    if (typeof raw !== "object" || Array.isArray(raw) || raw === null) throw new RequestError("values 要是一个对象");
    const uploads = new Map<string, Upload>();
    for (const v of Object.values(raw)) {
      for (const id of Array.isArray(v) ? v : [v]) {
        if (typeof id === "string" && /\.(png|jpg|webp|gif)$/.test(id)) {
          try { uploads.set(id, await this.upload(id)); } catch { /* 不是上传或已经没了：交给参数校验报 */ }
        }
      }
    }
    const values = validate(model, raw as Record<string, unknown>, task, this.env(uploads));
    const above = typeof body.parent === "string" ? this.store.get(body.parent) : null;
    const job: Stored = {
      id: newId(), rev: 0, engine: ENGINE_ID, engine_label: ENGINE_LABEL, model: model.id, model_label: model.label,
      kind: model.kind as Job["kind"], task: task as Job["task"], prompt: String(values.prompt ?? ""),
      seed: (values.seed as string | undefined) ?? null, values: plain(values), info: {},
      summary: summary(model, values, task), parent: above ? above.id : null, status: "queued", stage: "排队",
      progress: null, error: null, created_at: this.now(), started_at: null, finished_at: null, media: [],
    };
    await this.commit(job);
    this.kick();
    return job;
  }

  /** 拖进作品库的图片：原样存一份，记成一条完成的作品 */
  async importFile(name: string, blob: Blob): Promise<Job> {
    const found = await this.sniff(blob);
    if (found.type === "gif") throw new RequestError("只收 PNG / JPEG / WebP 图片");
    const id = newId();
    const media = await this.saveMedia(`${id}_00001_.${found.type}`, blob, found);
    const now = this.now();
    const job: Stored = {
      id, rev: 0, engine: ENGINE_ID, engine_label: ENGINE_LABEL, model: "", model_label: "导入", kind: "import" as Job["kind"],
      task: "generate", prompt: "", seed: null, values: {}, info: {}, summary: "", name: name.trim().slice(0, 200) || media.filename,
      parent: null, status: "done", stage: null, progress: null, error: null, created_at: now, started_at: null,
      finished_at: now, media: [media],
    };
    await this.commit(job);
    return job;
  }

  async cancel(id: string): Promise<Job> {
    const job = this.job(id);
    if (TERMINAL.has(job.status)) throw new Conflict("这条任务已经结束了");
    if (this.current?.id === id) {
      // 在跑的由它自己收尾（等进度写完再记取消，免得后到的进度把取消盖掉）
      this.current.abort.abort();
      await this.current.done;
      return this.job(id);
    }
    await this.finish(job, "canceled", "已取消");
    return job;
  }

  // ---- 回收站 ----

  async delete(id: string): Promise<void> {
    const job = this.job(id);
    if (!TERMINAL.has(job.status)) throw new Conflict("还在跑，先取消");
    await this.store.trash(id, this.now());
    this.emit("deleted", { id });
    this.trashChanged();
  }

  trashPage(before: number | null, limit: number) {
    const jobs = this.store.trashed(before, Math.max(1, Math.min(200, limit)))
      .map((j) => ({ ...j, purge_at: j.deleted_at + TRASH_DAYS * 86400 }));
    return { jobs, total: this.store.trashCount(), days: TRASH_DAYS };
  }

  async restore(id: string): Promise<Job> {
    if (!(await this.store.restore(id))) throw new NotFound("回收站里没有这条");
    const job = this.job(id);
    this.emit("job", job);
    this.trashChanged();
    return job;
  }

  /** 彻底删除：连成品、缩略图 */
  async purge(ids: string[]): Promise<void> {
    for (const id of ids) {
      const job = this.store.get(id);
      if (!job) continue;
      await this.store.delete(id);
      for (const m of job.media) {
        await this.files.remove(`media/${m.filename}`);
        await this.files.remove(`thumbs/${m.filename}`);
      }
    }
    this.trashChanged();
  }

  async purgeOne(id: string): Promise<void> {
    if (!this.store.inTrash(id)) throw new NotFound("回收站里没有这条");
    await this.purge([id]);
  }

  emptyTrash(): Promise<void> {
    return this.purge(this.store.trashIds());
  }

  async purgeExpired(): Promise<void> {
    const expired = this.store.trashIds(this.now() - TRASH_DAYS * 86400);
    if (expired.length) await this.purge(expired);
  }

  private trashChanged(): void {
    this.emit("trash", { count: this.store.trashCount() });
  }

  // ---- 推进 ----

  /** 存库并发事件。rev 每次加一：提交的返回和事件谁先到不一定，界面只留新的那份 */
  private async commit(job: Stored): Promise<void> {
    job.rev = (job.rev ?? 0) + 1;
    await this.store.save(job);
    this.emit("job", structuredClone(job));
  }

  private async finish(job: Stored, status: Job["status"], error: string | null = null): Promise<void> {
    Object.assign(job, { status, stage: null, progress: null, finished_at: job.finished_at ?? this.now() });
    delete job.preview;
    if (error) job.error = error;
    await this.commit(job);
    await this.files.remove(`previews/${job.id}`);
  }

  /** 有排着的就开始跑（一次一条，跑完接下一条）。finally 挂在外面：没有可跑的时 pump 同步就结束了，
   *  写在里面会先清空 pumping、再被赋成一个已经结束的 promise，之后再也起不来 */
  private kick(): void {
    if (this.pumping || !this.engine.state().ok) return;
    this.pumping = this.pump().finally(() => { this.pumping = null; });
  }

  private async pump(): Promise<void> {
    let next: Stored | undefined;
    while (this.engine.state().ok && (next = this.store.active().find((j) => j.status === "queued"))) await this.work(next);
  }

  /** 等手上这条和排着的都跑完（测试用） */
  async idle(): Promise<void> {
    while (this.pumping) await this.pumping;
  }

  private async work(job: Stored): Promise<void> {
    const abort = new AbortController();
    let done!: () => void;
    this.current = { id: job.id, abort, done: new Promise((r) => { done = r; }) };
    // 进度一条条按顺序写；取消后不再写
    let chain = Promise.resolve();
    const progress = (p: Progress) => {
      chain = chain.then(async () => {
        if (abort.signal.aborted) return;
        if (p.preview) {
          await this.files.put(`previews/${job.id}`, p.preview);
          job.preview = (job.preview ?? 0) + 1;
        }
        if (abort.signal.aborted) return;
        Object.assign(job, { stage: p.stage, progress: p.max ? { value: p.value ?? 0, max: p.max } : null });
        await this.commit(job);
      });
    };
    try {
      Object.assign(job, { status: "running", stage: "准备", started_at: this.now() });
      await this.commit(job);
      let out: Blob | null = null, error: unknown = null;
      try {
        out = await this.execute(job, abort.signal, progress);
      } catch (e) {
        error = e;
      }
      await chain.catch(() => {});
      if (abort.signal.aborted) return await this.finish(job, "canceled", "已取消");
      if (error) return await this.finish(job, "error", (error as Error).message || String(error));
      const found = probe(new Uint8Array(await out!.slice(0, 1 << 16).arrayBuffer()));
      if (!found) return await this.finish(job, "error", "引擎出的不是图片");
      job.media = [await this.saveMedia(`${job.id}_00001_.${found.type}`, out!, found)];
      await this.finish(job, "done");
    } finally {
      this.current = null;
      done();
    }
  }

  private async saveMedia(filename: string, blob: Blob, found: Probed): Promise<Media> {
    await this.files.put(`media/${filename}`, new Blob([blob], { type: MIME[found.type] }));
    await this.files.put(`thumbs/${filename}`, await this.raster.thumb(blob));
    return { kind: "image", filename, subfolder: "", url: `/media/${filename}`, width: found.width, height: found.height };
  }

  private async blob(id: unknown): Promise<Blob> {
    const blob = await this.files.get(`uploads/${String(id)}`);
    if (!blob) throw new RequestError("输入图找不到了，重新放一次");
    return blob;
  }

  /** 一条任务交给引擎：生成直接交；改图先裁块、补边，画完贴回；放大交原图 */
  private async execute(job: Stored, signal: AbortSignal, on: (p: Progress) => void): Promise<Blob> {
    const v = job.values;
    if (job.model !== QWEN) {
      return this.engine.run({ kind: "upscale", image: await this.blob(v.source), scale: Number(v.scale) }, on, signal);
    }
    const seed = Number(v.seed);
    const task = job.task as Task;
    if (task === "generate") {
      const size = v.size as { width: number; height: number };
      const refs = await Promise.all(((v.images as string[] | undefined) ?? []).map((id) => this.blob(id)));
      const prompt = v.alpha ? alphaPrompt(job.prompt) : job.prompt;
      return this.engine.run({ kind: "generate", prompt, width: size.width, height: size.height, seed, refs, preview: true },
        on, signal);
    }
    on({ stage: "准备原图" });
    const edit = task === "inpaint"
      ? await inpaintRun(this.raster, await this.blob(v.source), await this.blob(v.mask), job.prompt)
      : await outpaintRun(this.raster, await this.blob(v.source), v as unknown as Pads, job.prompt);
    // 改图画的是裁出来的一块，卡片上冒出半张图反而看不懂：不要预览
    const out = await this.engine.run({ kind: "generate", prompt: edit.prompt, width: edit.width, height: edit.height,
      seed, refs: edit.refs, init: edit.init, mask: edit.mask, preview: false }, on, signal);
    on({ stage: "贴回原图" });
    return edit.finish(out);
  }
}
