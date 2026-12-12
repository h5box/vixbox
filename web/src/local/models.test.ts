import { describe, expect, it } from "vitest";
import { EngineError, RequestError } from "./errors";
import { alphaPrompt, findModel, IMAGE_ASPECTS, outpaintPrompt, QWEN, schema, summary, UPSCALE, validate } from "./models";
import { type Env, Size } from "./params";

function env(have: string[] = ["dit", "te", "vae", "vision", "upscaler"]): Env {
  return {
    weightReady: (k) => have.includes(k),
    upload: (id) => {
      if (id === "missing") throw new RequestError("找不到上传");
      return { id, width: 800, height: 600 };
    },
  };
}

const qwen = findModel(QWEN);

describe("千问 2.1 Turbo 的参数", () => {
  it("每个比例、每档清晰度的边都是 32 的倍数", () => {
    const size = qwen.params.find((p) => p instanceof Size) as Size;
    for (const aspect of Object.keys(IMAGE_ASPECTS)) {
      for (const tier of size.tiers) {
        const [w, h] = size.resolve(aspect, tier.id);
        expect(w % 32, `${aspect} ${tier.id}`).toBe(0);
        expect(h % 32, `${aspect} ${tier.id}`).toBe(0);
        expect(Math.min(w, h)).toBeGreaterThanOrEqual(256);
      }
    }
    expect(size.resolve("1:1", "s")).toEqual([512, 512]);
    expect(size.resolve("16:9", "s")).toEqual([512, 288]);
    expect(size.resolve("1:1", "l")).toEqual([1024, 1024]);
  });

  it("只给描述：补默认档，种子随机", () => {
    const v = validate(qwen, { prompt: " 一只狐狸 " }, "generate", env());
    expect(v.prompt).toBe("一只狐狸");
    expect(v.size).toEqual({ aspect: "1:1", tier: "s", width: 512, height: 512 });
    expect(v.alpha).toBe(false);
    expect(v.images).toEqual([]);
    expect(v.seed).toMatch(/^\d+$/);
    expect(v).not.toHaveProperty("source");
  });

  it("不认识的参数、没下载的模型直接报错", () => {
    expect(() => validate(qwen, { prompt: "x", mode: "nsfw" }, "generate", env())).toThrow(RequestError);
    expect(() => validate(qwen, { prompt: "x" }, "generate", env(["dit", "vae"]))).toThrow(EngineError);
    expect(() => validate(qwen, { prompt: "" }, "generate", env())).toThrow("请输入描述");
  });

  it("种子：整数，最大到 JSON 数字能精确表示的", () => {
    expect(validate(qwen, { prompt: "x", seed: "0042" }, "generate", env()).seed).toBe("42");
    expect(validate(qwen, { prompt: "x", seed: "9007199254740991" }, "generate", env()).seed).toBe("9007199254740991");
    expect(() => validate(qwen, { prompt: "x", seed: "9007199254740992" }, "generate", env())).toThrow(RequestError);
    expect(() => validate(qwen, { prompt: "x", seed: "1.5" }, "generate", env())).toThrow(RequestError);
  });

  it("放了参考图、局部重绘和扩图都要视觉编码器", () => {
    const noVision = env(["dit", "te", "vae"]);
    expect(validate(qwen, { prompt: "x" }, "generate", noVision).images).toEqual([]);
    expect(() => validate(qwen, { prompt: "x", images: ["a"] }, "generate", noVision)).toThrow("视觉编码器");
    expect(() => validate(qwen, { prompt: "x", source: "a", left: 0.5 }, "outpaint", noVision)).toThrow("视觉编码器");
    const v = validate(qwen, { prompt: "x", images: ["a", "b"] }, "generate", env());
    expect(v.images).toEqual([{ id: "a", width: 800, height: 600 }, { id: "b", width: 800, height: 600 }]);
    expect(() => validate(qwen, { prompt: "x", images: ["1", "2", "3", "4", "5"] }, "generate", env())).toThrow("最多 4 张");
  });

  it("改图：原图、蒙版、四边只在对应任务里收；透明开关只在生成里", () => {
    const v = validate(qwen, { prompt: "x", source: "s", mask: "m", alpha: true }, "inpaint", env());
    expect(v).toMatchObject({ source: { id: "s" }, mask: { id: "m" } });
    expect(v).not.toHaveProperty("alpha");
    expect(v).not.toHaveProperty("left");
    expect(() => validate(qwen, { prompt: "x", source: "s" }, "inpaint", env())).toThrow("涂出");
    const o = validate(qwen, { prompt: "x", source: "s", left: 2, top: "0.25" }, "outpaint", env());
    expect(o).toMatchObject({ left: 1, right: 0, top: 0.25, bottom: 0 });
    expect(o).not.toHaveProperty("mask");
  });

  it("卡片摘要：默认档不写，改过的才写", () => {
    const base = validate(qwen, { prompt: "x" }, "generate", env());
    expect(summary(qwen, base, "generate")).toBe("1:1");
    const big = validate(qwen, { prompt: "x", size: { aspect: "16:9", tier: "l" }, alpha: true, images: ["a", "b"] },
      "generate", env());
    expect(summary(qwen, big, "generate")).toBe("16:9 · 1024×576 · 透明 · 2 张参考图");
    const edit = validate(qwen, { prompt: "x", source: "s", mask: "m" }, "inpaint", env());
    expect(summary(qwen, edit, "inpaint")).toBe("局部重绘");
  });

  it("schema 跟界面的类型对得上", () => {
    const s = schema(qwen, env());
    expect(s).toMatchObject({ id: QWEN, kind: "image", primary: true, ready: true,
      tasks: ["generate", "inpaint", "outpaint"] });
    const alpha = s.params.find((p) => p.id === "alpha")!;
    expect(alpha).toMatchObject({ kind: "toggle", chip_on: "透明", ready: true, default: false });
    const size = s.params.find((p) => p.id === "size") as { aspects: { id: string; sizes: { width: number }[] }[] };
    expect(size.aspects.map((a) => a.id)).toEqual(Object.keys(IMAGE_ASPECTS));
    expect(schema(qwen, env(["dit"])).ready).toBe(false);
  });
});

describe("放大", () => {
  const up = findModel(UPSCALE);

  it("默认 ×2，倍数总写在卡片上", () => {
    const v = validate(up, { source: "s" }, "generate", env());
    expect(v).toEqual({ source: { id: "s", width: 800, height: 600 }, scale: 2 });
    expect(summary(up, v, "generate")).toBe("×2");
    expect(() => validate(up, { source: "s", scale: 3 }, "generate", env())).toThrow("没有 3 这档倍数");
    expect(() => validate(up, { source: "s" }, "generate", env(["dit"]))).toThrow(EngineError);
  });
});

describe("提示词", () => {
  it("透明图照官方写法包一层", () => {
    expect(alphaPrompt("一只玻璃杯")).toBe(
      "This is an RGBA image with transparency. 一只玻璃杯. The image has alpha channel and the background is transparent.");
  });

  it("扩图说清补哪几边", () => {
    expect(outpaintPrompt({ left: 64, right: 64, top: 0, bottom: 0 }, "")).toMatch(/^把图片左右两侧灰色/);
    expect(outpaintPrompt({ left: 64, right: 64, top: 8, bottom: 8 }, "")).toMatch(/^把图片四周/);
    expect(outpaintPrompt({ left: 0, right: 64, top: 8, bottom: 0 }, "加一棵树")).toMatch(/^把图片右侧、上方.*加一棵树$/);
  });
});
