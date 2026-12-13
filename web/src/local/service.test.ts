import { describe, expect, it } from "vitest";
import type { GenerateRequest, UpscaleRequest, VramTier } from "./engine";
import { Conflict, NotFound, RequestError } from "./errors";
import { memoryFiles } from "./files";
import { QWEN, UPSCALE } from "./models";
import { probe } from "./probe";
import { Service } from "./service";
import { JobStore, memoryPersist, type Stored } from "./store";
import { fakePng, fakeRaster, readFake, solid, testEngine } from "./testkit";

const ALL = ["dit", "te", "vae", "vision", "upscaler"];

async function setup(opts: { engine?: ReturnType<typeof testEngine>; have?: string[]; seed?: Stored[]; now?: () => number } = {}) {
  const persist = memoryPersist(opts.seed);
  const store = await JobStore.open(persist);
  const files = memoryFiles();
  const engine = opts.engine ?? testEngine();
  const have = new Set(opts.have ?? ALL);
  let tier: VramTier = "8g";
  const vram = { get: () => tier, set: (v: VramTier) => { tier = v; } };
  const service = new Service({ store, files, raster: fakeRaster, engine, weights: { ready: (k) => have.has(k), files: () => ({}), view: () => [], fetch: () => {}, cancel: () => {} }, vram, now: opts.now });
  const events: [string, unknown][] = [];
  service.on((e, d) => events.push([e, d]));
  return { service, store, files, engine, persist, events, have };
}

/** 一个能手动放行的闸：每 open 一次放过一步 */
function gate() {
  const waiting: (() => void)[] = [];
  let free = 0;
  return {
    wait: () => (free > 0 ? (free--, Promise.resolve()) : new Promise<void>((r) => waiting.push(r))),
    open(n = 1) {
      for (let i = 0; i < n; i++) {
        const next = waiting.shift();
        if (next) next(); else free++;
      }
    },
    get pending() { return waiting.length; },
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("生成", () => {
  it("提交 → 排队 → 跑完：成品、缩略图落盘，事件里 rev 递增", async () => {
    const { service, files, engine, events } = await setup();
    const job = await service.create({ model: QWEN, values: { prompt: "一只狐狸", seed: "42", size: { aspect: "16:9" } } });
    expect(job).toMatchObject({ status: "queued", summary: "16:9", prompt: "一只狐狸", seed: "42" });
    await service.idle();
    const done = service.job(job.id);
    expect(done.status).toBe("done");
    expect(done.media).toEqual([{ kind: "image", filename: `${job.id}_00001_.png`, subfolder: "",
      url: `/media/${job.id}_00001_.png`, width: 512, height: 288 }]);
    expect(await files.get(`media/${job.id}_00001_.png`)).not.toBeNull();
    expect(await files.get(`thumbs/${job.id}_00001_.png`)).not.toBeNull();
    expect(await files.get(`previews/${job.id}`)).toBeNull();          // 跑完预览就删
    expect(engine.requests[0]).toMatchObject({ kind: "generate", prompt: "一只狐狸", width: 512, height: 288, seed: 42,
      refs: [], preview: true });
    const revs = events.filter(([e]) => e === "job").map(([, j]) => (j as Stored).rev);
    expect(revs).toEqual([...revs].sort((a, b) => a - b));
    expect(events.filter(([e]) => e === "job").some(([, j]) => (j as Stored).preview === 2)).toBe(true);
  });

  it("透明背景：提示词照官方写法包好再交", async () => {
    const { service, engine } = await setup();
    await service.create({ model: QWEN, values: { prompt: "玻璃杯", alpha: true } });
    await service.idle();
    expect((engine.requests[0] as GenerateRequest).prompt).toMatch(/^This is an RGBA image with transparency\. 玻璃杯\./);
  });

  it("参考图：按内容哈希存，任务里记 id，交给引擎的是图", async () => {
    const { service, engine } = await setup();
    const a = await service.saveUpload(fakePng(solid(8, 6, [1, 2, 3, 255])));
    expect(a).toMatchObject({ url: `/uploads/${a.id}`, width: 8, height: 6 });
    expect((await service.saveUpload(fakePng(solid(8, 6, [1, 2, 3, 255])))).id).toBe(a.id);
    const job = await service.create({ model: QWEN, values: { prompt: "x", images: [a.id] } });
    expect(job.values.images).toEqual([a.id]);
    expect(job.summary).toBe("1:1 · 参考图");
    await service.idle();
    expect((engine.requests[0] as GenerateRequest).refs).toHaveLength(1);
    await expect(service.create({ model: QWEN, values: { prompt: "x", images: ["0000000000000000beef.png"] } }))
      .rejects.toThrow("参考图找不到了");
    await expect(service.saveUpload(new Blob(["<svg/>"]))).rejects.toThrow(RequestError);
  });

  it("引擎报错：记成出错，带原因；接着跑下一条", async () => {
    const { service } = await setup({ engine: testEngine({ fail: "显存不够" }) });
    const a = await service.create({ model: QWEN, values: { prompt: "x" } });
    const b = await service.create({ model: QWEN, values: { prompt: "y" } });
    await service.idle();
    expect(service.job(a.id)).toMatchObject({ status: "error", error: "显存不够", stage: null, progress: null });
    expect(service.job(b.id).status).toBe("error");
  });

  it("引擎没就绪：排着等；就绪后接着跑", async () => {
    const engine = testEngine({ ok: false });
    const { service } = await setup({ engine });
    const job = await service.create({ model: QWEN, values: { prompt: "x" } });
    await tick();
    expect(service.job(job.id).status).toBe("queued");
    engine.ok = true;
    service.engineChanged();
    await service.idle();
    expect(service.job(job.id).status).toBe("done");
  });
});

describe("取消", () => {
  it("在跑的：引擎停下，记成已取消，没有成品；后到的进度不会盖掉", async () => {
    const g = gate();
    const { service, store } = await setup({ engine: testEngine({ gate: g.wait }) });
    const job = await service.create({ model: QWEN, values: { prompt: "x" } });
    const next = await service.create({ model: QWEN, values: { prompt: "y" } });
    while (!g.pending) await tick();
    g.open();
    while (!g.pending) await tick();
    const canceling = service.cancel(job.id);
    g.open(10);
    const canceled = await canceling;
    expect(canceled).toMatchObject({ status: "canceled", error: "已取消", media: [] });
    await service.idle();
    expect(store.get(job.id)!.status).toBe("canceled");
    expect(store.get(next.id)!.status).toBe("done");
    await expect(service.cancel(job.id)).rejects.toThrow(Conflict);
  });

  it("排着的：直接记成已取消，不交给引擎", async () => {
    const g = gate();
    const { service, engine } = await setup({ engine: testEngine({ gate: g.wait }) });
    const first = await service.create({ model: QWEN, values: { prompt: "x" } });
    const second = await service.create({ model: QWEN, values: { prompt: "y" } });
    await service.cancel(second.id);
    g.open(10);
    await service.idle();
    expect(service.job(first.id).status).toBe("done");
    expect(service.job(second.id).status).toBe("canceled");
    expect(engine.requests).toHaveLength(1);
  });
});

describe("页面重开", () => {
  it("空着打开、之后再提交：照样开跑", async () => {
    const { service } = await setup();
    await service.start();
    const job = await service.create({ model: QWEN, values: { prompt: "x" } });
    await service.idle();
    expect(service.job(job.id).status).toBe("done");
  });

  it("上回在跑的记成丢了，排着的接着跑", async () => {
    const base = { rev: 1, engine: "local", engine_label: "本机", model: QWEN, model_label: "千问", kind: "image", task: "generate",
      seed: "1", info: {}, summary: "", parent: null, stage: null, progress: null, error: null, started_at: null,
      finished_at: null, media: [] } satisfies Partial<Stored>;
    const seed: Stored[] = [
      { ...base, id: "run", prompt: "a", status: "running", created_at: 1,
        values: { prompt: "a", size: { aspect: "1:1", tier: "s", width: 768, height: 768 }, seed: "1", alpha: false, images: [] } },
      { ...base, id: "wait", prompt: "b", status: "queued", created_at: 2,
        values: { prompt: "b", size: { aspect: "1:1", tier: "s", width: 768, height: 768 }, seed: "2", alpha: false, images: [] } },
    ];
    const { service } = await setup({ seed });
    await service.start();
    await service.idle();
    expect(service.job("run")).toMatchObject({ status: "lost", error: "页面关过，这条没跑完" });
    expect(service.job("wait")).toMatchObject({ status: "done" });
    expect(service.job("wait").media[0]).toMatchObject({ width: 768, height: 768 });
  });
});

describe("回收站", () => {
  it("删除进回收站、恢复、彻底删除连文件；过期自动清", async () => {
    let now = 1000;
    const { service, files, events } = await setup({ now: () => now });
    const job = await service.create({ model: QWEN, values: { prompt: "x" } });
    await expect(service.delete(job.id)).rejects.toThrow("先取消");
    await service.idle();
    await service.delete(job.id);
    expect(events).toContainEqual(["deleted", { id: job.id }]);
    expect(events).toContainEqual(["trash", { count: 1 }]);
    expect(service.jobs(null, 40)).toEqual({ jobs: [], total: 0 });
    const page = service.trashPage(null, 40);
    expect(page).toMatchObject({ total: 1, days: 30, jobs: [{ id: job.id, deleted_at: 1000, purge_at: 1000 + 30 * 86400 }] });
    await service.restore(job.id);
    expect(service.jobs(null, 40).total).toBe(1);
    await expect(service.restore(job.id)).rejects.toThrow(NotFound);
    await service.delete(job.id);
    now += 31 * 86400;
    await service.purgeExpired();
    expect(() => service.job(job.id)).toThrow(NotFound);
    expect([...files.map.keys()].filter((k) => k.startsWith("media/") || k.startsWith("thumbs/"))).toEqual([]);
  });

  it("作品流按时间倒序翻页", async () => {
    let now = 0;
    const { service } = await setup({ now: () => ++now });
    for (let i = 0; i < 5; i++) await service.create({ model: QWEN, values: { prompt: `p${i}` } });
    await service.idle();
    const first = service.jobs(null, 2);
    expect(first.total).toBe(5);
    expect(first.jobs.map((j) => j.prompt)).toEqual(["p4", "p3"]);
    expect(service.jobs(first.jobs[1].created_at, 2).jobs.map((j) => j.prompt)).toEqual(["p2", "p1"]);
  });
});

describe("改图", () => {
  it("局部重绘：裁涂的那块放大到画布上画，只把涂的格子贴回原图", async () => {
    const { service, engine, files } = await setup();
    const src = await service.saveUpload(fakePng(solid(1024, 768, [0, 0, 255, 255])));
    // 编辑器工作尺寸是原图一半：涂了 (200,150)–(240,190)，换到原图是 (400,300)–(480,380)
    const paint = solid(512, 384, [0, 0, 0, 255]);
    for (let y = 150; y < 190; y++) for (let x = 200; x < 240; x++) paint.data.set([255, 255, 255, 255], (y * 512 + x) * 4);
    const mask = await service.saveUpload(fakePng(paint));
    const job = await service.create({ model: QWEN, task: "inpaint", values: { prompt: "换成红色", source: src.id, mask: mask.id } });
    expect(job.summary).toBe("局部重绘");
    await service.idle();
    const done = service.job(job.id);
    expect(done.status).toBe("done");
    const req = engine.requests[0] as GenerateRequest;
    expect(req).toMatchObject({ prompt: "换成红色", width: 1024, height: 1024, preview: false });
    expect(req.refs).toHaveLength(1);
    expect(probe(new Uint8Array(await req.init!.arrayBuffer()))).toMatchObject({ width: 1024, height: 1024 });
    const out = await readFake((await files.get(`media/${done.media[0].filename}`))!);
    expect([out.width, out.height]).toEqual([1024, 768]);
    const px = (x: number, y: number) => [...out.data.subarray((y * 1024 + x) * 4, (y * 1024 + x) * 4 + 4)];
    expect(px(440, 340)).toEqual([255, 0, 0, 255]);     // 涂的中间：重画的
    expect(px(50, 50)).toEqual([0, 0, 255, 255]);       // 远处：原图一个像素不动
    expect(px(1000, 700)).toEqual([0, 0, 255, 255]);
  });

  it("局部重绘的蒙版没涂：报错", async () => {
    const { service } = await setup();
    const src = await service.saveUpload(fakePng(solid(64, 64, [0, 0, 255, 255])));
    const mask = await service.saveUpload(fakePng(solid(64, 64, [0, 0, 0, 255])));
    const job = await service.create({ model: QWEN, task: "inpaint", values: { prompt: "x", source: src.id, mask: mask.id } });
    await service.idle();
    expect(service.job(job.id)).toMatchObject({ status: "error", error: "蒙版是空的：先涂出要改的地方" });
  });

  it("扩图：补边整张画，原图那块不动，成品是补完边的大小", async () => {
    const { service, engine } = await setup();
    const src = await service.saveUpload(fakePng(solid(512, 512, [0, 0, 255, 255])));
    const job = await service.create({ model: QWEN, task: "outpaint", values: { prompt: "海边", source: src.id, left: 0.5 } });
    await service.idle();
    const done = service.job(job.id);
    expect(done.media[0]).toMatchObject({ width: 768, height: 512 });
    const req = engine.requests[0] as GenerateRequest;
    expect(req.prompt).toBe("把图片左侧灰色的空白区域补全，自然延续原图的画面、光线和风格，原图部分保持不变。海边");
    expect(req.init).toBeUndefined();
    expect((req.width * req.height) % 1024).toBe(0);
  });
});

describe("放大与导入", () => {
  it("放大：原图交给放大模型，出一条新作品挂在来源下面", async () => {
    const { service, engine } = await setup();
    const gen = await service.create({ model: QWEN, values: { prompt: "x", size: { aspect: "1:1", tier: "s" } } });
    await service.idle();
    const up = await service.uploadFromMedia(service.job(gen.id).media[0].url);
    const job = await service.create({ model: UPSCALE, values: { source: up.id, scale: 2 }, parent: gen.id });
    expect(job).toMatchObject({ parent: gen.id, kind: "post", summary: "×2" });
    await service.idle();
    expect((engine.requests[1] as UpscaleRequest).scale).toBe(2);
    expect(service.job(job.id).media[0]).toMatchObject({ width: 1024, height: 1024 });
  });

  it("当参考图的作品太大先缩到 2048² 以内", async () => {
    const { service } = await setup();
    const imported = await service.importFile("大图.png", fakePng(solid(4096, 2048, [9, 9, 9, 255])));
    expect(imported).toMatchObject({ kind: "import", status: "done", name: "大图.png", model_label: "导入" });
    const ref = await service.uploadFromMedia(imported.media[0].url, true);
    expect(ref.width! * ref.height!).toBeLessThanOrEqual(2048 * 2048);
    expect(ref.width! / ref.height!).toBeCloseTo(2, 1);
    expect((await service.uploadFromMedia(imported.media[0].url)).width).toBe(4096);
    await expect(service.uploadFromMedia("/media/../x")).rejects.toThrow(NotFound);
  });
});

describe("显存档", () => {
  it("引擎状态带上当前档和可选档；换档记下来并通知界面，不认识的档 400", async () => {
    const { service, events } = await setup();
    expect(service.engines()[0].vram.value).toBe("8g");
    expect(service.engines()[0].vram.options.map((o) => o.id)).toEqual(["8g", "16g"]);
    service.setVram("16g");
    expect(service.engines()[0].vram.value).toBe("16g");
    expect(events.at(-1)).toMatchObject(["engines", [{ vram: { value: "16g" } }]]);
    expect(() => service.setVram("32g")).toThrow(RequestError);
    expect(service.engines()[0].vram.value).toBe("16g");
  });
});

describe("模型面板", () => {
  it("没下载的模型不就绪；跑过的有封面和次数", async () => {
    const { service, have } = await setup({ have: ["dit", "te", "vae"] });
    const m = service.models();
    expect(m.defaults).toEqual({ image: QWEN, video: null });
    expect(m.models.find((x) => x.id === UPSCALE)!.ready).toBe(false);
    await service.create({ model: QWEN, values: { prompt: "x" } });
    await service.idle();
    have.add("upscaler");
    const after = service.models();
    expect(after.models.find((x) => x.id === QWEN)!.stats).toMatchObject({ runs: 1, cover: { kind: "image" } });
    expect(after.models.find((x) => x.id === UPSCALE)!.ready).toBe(true);
    expect(service.app()).toMatchObject({ limits: { prompt_chars: 2000 }, trash: 0, engines: [{ id: "local", ok: true }] });
  });
});
