import { describe, expect, it } from "vitest";
import type {
  ChoiceParam, ImagesParam, LoraParam, Model, OptionSchema, Param, SizeParam, SliderParam, ToggleParam, Values,
} from "../types";
import {
  advancedChanged, advancedParams, editorValues, effective, fallbacks, imagesParams, isActive, keyframesText, payload,
  pills as paramPills, spreadTimes, timeLabel, timeRange, usablePins,
} from "./params";
import { closestAspect, shapeBox } from "./size";
import { outpaintSize, workSize } from "./canvas";

const base = { key: null, order: 50, note: "", when: null, tasks: ["generate", "inpaint", "outpaint"], advanced: false, icon: null };
const opt = (id: string | number, ready = true, extra: Partial<OptionSchema> = {}): OptionSchema =>
  ({ id, label: String(id), chip: typeof id === "number" ? `${id} 步` : String(id).toUpperCase(), note: "", ready, dot: null, bare: false,
     tiers: [], ...extra });

const speed: ChoiceParam = {
  ...base, id: "speed", kind: "choice", label: "速度", pop: "speed", key: "速度", order: 10, by: null, default: "std",
  options: [opt("std"), opt("turbo", true, { dot: "ok" })],
};
const steps: ChoiceParam = {
  ...base, id: "steps", kind: "choice", label: "步数", pop: "steps", order: 30, by: "speed",
  variants: { std: { options: [opt(4), opt(8), opt(16)], default: 16 }, turbo: { options: [opt(4), opt(8)], default: 8 } },
};
const size: SizeParam = {
  ...base, id: "size", kind: "size", label: "比例", pop: "aspect", order: 20, tasks: ["generate"],
  default: { aspect: "1:1", tier: "m" },
  aspects: [
    { id: "16:9", name: "宽屏", width: 1024, height: 576, sizes: [{ id: "m", label: "标准", note: "", ready: true, width: 1024, height: 576 }] },
    { id: "1:1", name: "正方形", width: 1024, height: 1024, sizes: [{ id: "m", label: "标准", note: "", ready: true, width: 1024, height: 1024 }] },
  ],
};
const te: ChoiceParam = {
  ...base, id: "te", kind: "choice", label: "文本编码器", pop: "te", key: "编码器", order: 80, by: null, default: "fp4",
  options: [opt("fp4")],
};
const mystic: ToggleParam = {
  ...base, id: "mystic", kind: "toggle", label: "Mystic", pop: "mystic", order: 50, default: false, ready: true,
  chip_on: "Mystic", chip_off: "Mystic 关", dot: "ok",
};
const strength: SliderParam = {
  ...base, id: "strength", kind: "slider", label: "强度", pop: "mystic", order: 51, when: { mystic: true },
  min: 0.2, max: 1, step: 0.05, default: 0.6, digits: 2, warn_at: 0.9, warn: "",
};
const images: ImagesParam = {
  ...base, id: "images", kind: "images", label: "参考图", pop: "ref", order: 40, tasks: ["generate"], hint: "",
  slots: { max: 4, label: "参考图", tag: "{n}", token: null, note: "" },
};
const prompt: Param = { ...base, id: "prompt", kind: "prompt", label: "描述", pop: null, optional: false, placeholder: "" };
const seed: Param = { ...base, id: "seed", kind: "seed", label: "种子", pop: "seed", key: "种子", order: 60 };
const source: Param = { ...base, id: "source", kind: "picture", label: "原图", pop: null, tasks: ["inpaint", "outpaint"] };
const left: SliderParam = {
  ...base, id: "left", kind: "slider", label: "往左侧扩", pop: null, tasks: ["outpaint"],
  min: 0, max: 1, step: 0.05, default: 0, digits: 2, warn_at: null, warn: "",
};

function model(params: Param[]): Model {
  return { id: "m", label: "M", short: "M", kind: "image", primary: true, accepts: null, ready: true, tasks: ["generate", "inpaint"], params, stats: { runs: 0 } };
}

describe("effective", () => {
  it("没下载的档退到默认档，记住的选择不动", () => {
    const m = model([{ ...speed, options: [opt("std"), opt("turbo", false)] }, steps]);
    expect(effective(m, { speed: "turbo", steps: 8 })).toEqual({ speed: "std", steps: 16 });
  });

  it("by 的参数没被退档时，跟着的参数用记住的值", () => {
    const m = model([speed, steps]);
    expect(effective(m, { speed: "turbo", steps: 4 })).toEqual({ speed: "turbo", steps: 4 });
    expect(effective(m, { speed: "turbo", steps: 16 })).toEqual({ speed: "turbo", steps: 8 });   // 分表里没有
  });

  it("开关、滑杆、比例都兜底", () => {
    const m = model([mystic, strength, size]);
    expect(effective(m, { mystic: true, strength: 7, size: { aspect: "4:3", tier: "xl" } }))
      .toEqual({ mystic: true, strength: 1, size: { aspect: "1:1", tier: "m" } });
    expect(effective(model([{ ...mystic, ready: false }]), { mystic: true })).toEqual({ mystic: false });
  });

  it("没下载的清晰度（视频超清缺放大模型）退回默认档，悬停说清楚", () => {
    const uhd = { id: "uhd", label: "超清", note: "", width: 2048, height: 1152 };
    const m = model([{ ...size, aspects: [{ ...size.aspects[0], sizes: [...size.aspects[0].sizes, { ...uhd, ready: false }] }] }]);
    const picked = { size: { aspect: "16:9", tier: "uhd" } };
    const values = effective(m, picked);
    expect(values).toEqual({ size: { aspect: "16:9", tier: "m" } });
    expect(fallbacks(m, picked, values, "generate").map((f) => f.text)).toEqual(["清晰度：你选的 超清 这台上没下载，先按 标准 跑"]);
    const ok = model([{ ...size, aspects: [{ ...size.aspects[0], sizes: [...size.aspects[0].sizes, { ...uhd, ready: true }] }] }]);
    expect(effective(ok, picked)).toEqual(picked);
    expect(fallbacks(ok, picked, effective(ok, picked), "generate")).toEqual([]);
  });

  it("只在某几档清晰度能选的时长：换到跑不了的档退到前面最近能选的，悬停说清楚", () => {
    const uhd = { id: "uhd", label: "超清", note: "", ready: true, width: 2048, height: 1152 };
    const sized: SizeParam = { ...size, aspects: [{ ...size.aspects[0], sizes: [...size.aspects[0].sizes, uhd] }] };
    const duration: ChoiceParam = {
      ...base, id: "duration", kind: "choice", label: "时长", pop: "duration", order: 20, by: null, default: 5,
      options: [opt(5), opt(10, true, { chip: "10 秒" }), opt(15, true, { chip: "15 秒", tiers: ["m"] })],
    };
    const m = model([sized, duration]);
    const std = { size: { aspect: "16:9", tier: "m" }, duration: 15 };
    expect(effective(m, std)).toEqual(std);
    const picked = { ...std, size: { aspect: "16:9", tier: "uhd" } };
    const values = effective(m, picked);
    expect(values).toEqual({ ...picked, duration: 10 });           // 不是默认的 5
    expect(fallbacks(m, picked, values, "generate").map((f) => f.text)).toEqual(["时长：超清档跑不了 15 秒，先按 10 秒 跑"]);
  });
});

describe("常用胶囊", () => {
  const adv = <T extends Param>(p: T): T => ({ ...p, advanced: true });

  it("同一个 pop 合成一颗；单档选项、参考图、高级的都不占；按 order 排，带图标和前缀", () => {
    const m = model([prompt, { ...speed, icon: "gauge" }, adv(steps), size, images, te, adv(seed)]);
    const pills = paramPills(m, effective(m, {}), "generate");
    expect(pills.map((p) => [p.pop, p.icon, p.key, p.text, p.tail])).toEqual([
      ["speed", "gauge", "速度", "STD", ""], ["aspect", null, null, "1:1", " · 标准"],
    ]);
    expect(pills[1].shape).toEqual({ w: 13, h: 13 });
  });

  it("开关带强度；关着整颗变灰、强度不写", () => {
    const m = model([speed, mystic, strength]);
    const on = paramPills(m, effective(m, { speed: "turbo", mystic: true, strength: 0.8 }), "generate");
    expect(on.map((p) => [p.text, p.off])).toEqual([["TURBO", false], ["Mystic 0.80", false]]);
    const off = paramPills(m, effective(m, { mystic: false }), "generate");
    expect(off.map((p) => [p.text, p.off])).toEqual([["STD", false], ["Mystic 关", true]]);
  });

  it("叠在模式后面的开关：关着不写、不变灰；开着步数让位（千问的极速）", () => {
    const mode: ChoiceParam = { ...speed, id: "mode", pop: "mode", key: null, options: [opt("std"), opt("nsfw")] };
    const turbo: ToggleParam = { ...mystic, id: "turbo", pop: "mode", order: 12, chip_on: "极速", chip_off: "" };
    const modeSteps: ChoiceParam = {
      ...steps, pop: "mode", order: 13, by: "mode", when: { turbo: false },
      variants: { std: { options: [opt(8), opt(16)], default: 16 }, nsfw: { options: [opt(16), opt(25)], default: 25 } },
    };
    const m = model([mode, turbo, modeSteps]);
    const text = (picked: Values) => paramPills(m, effective(m, picked), "generate").map((p) => [p.text, p.off]);
    expect(text({})).toEqual([["STD · 16 步", false]]);
    expect(text({ mode: "nsfw", turbo: true })).toEqual([["NSFW · 极速", false]]);
    expect(payload(m, effective(m, { mode: "nsfw", turbo: true }), "generate", { prompt: "", seed: "", images: {} }))
      .toEqual({ mode: "nsfw", turbo: true });                      // 步数不发：极速固定 8 步
    expect(text({ mode: "nsfw", turbo: false })).toEqual([["NSFW · 25 步", false]]);
  });

  it("输入图一组是托盘里的一排，按顺序排、不占胶囊", () => {
    const refs: ImagesParam = { ...images, id: "refs", order: 42, slots: { ...images.slots, token: "<Picture {n}>" } };
    const m = model([images, refs, size]);
    expect(imagesParams(m, effective(m, {}), "generate").map((p) => p.id)).toEqual(["images", "refs"]);
    expect(imagesParams(m, effective(m, {}), "inpaint")).toEqual([]);
    expect(paramPills(m, effective(m, {}), "generate").map((p) => p.pop)).toEqual(["aspect"]);
  });

  it("局部重绘时比例不生效；不在高级里的种子照样一颗", () => {
    const m = model([size, images, seed]);
    expect(paramPills(m, effective(m, {}), "inpaint", "42").map((p) => [p.key, p.text])).toEqual([["种子", "42"]]);
  });
});

describe("高级面板", () => {
  const adv = <T extends Param>(p: T): T => ({ ...p, advanced: true });
  const lora: LoraParam = {
    ...base, id: "lora", kind: "lora", label: "LoRA", pop: "lora", key: "LoRA", order: 55, advanced: true,
    folder: "m", options: [], min: 0, max: 1.5, step: 0.05, default: 1,
  };

  it("标了 advanced 的一行一个，按 order；单档不出，LoRA 列表空着也留一行", () => {
    const m = model([speed, adv(steps), adv(te), adv(seed), lora, size]);
    expect(advancedParams(m, effective(m, {}), "generate").map((p) => p.id)).toEqual(["steps", "lora", "seed"]);
  });

  it("改过没有：默认按常用项的选择重算，极速档下的 8 步不算改过", () => {
    const m = model([speed, adv(steps)]);
    const changed = (picked: Values) => advancedChanged(m, picked, effective(m, picked), "generate");
    expect(changed({})).toBe(false);
    expect(changed({ speed: "turbo" })).toBe(false);
    expect(changed({ speed: "turbo", steps: 4 })).toBe(true);
    expect(changed({ steps: 16 })).toBe(false);
  });

  it("退档：记住的档这台没下载才算；跟着 by 回默认的、这台根本没有的档都不算", () => {
    const m = model([{ ...speed, options: [opt("std"), opt("turbo", false)] }, steps, { ...mystic, ready: false }, te]);
    const picked = { speed: "turbo", steps: 4, mystic: true, te: "bf16" };
    expect(fallbacks(m, picked, effective(m, picked), "generate").map((f) => [f.param.id, f.text])).toEqual([
      ["speed", "速度：你选的 turbo 这台上没下载，先按 std 跑"],
      ["mystic", "Mystic：这台上没下载，先关着跑"],
    ]);
  });

  it("只能光生图的档：有输入图时退回默认、跟着 by 的步数也回默认，琥珀点说清楚", () => {
    const m = model([{ ...speed, options: [opt("std"), opt("turbo", true, { bare: true })] }, steps]);
    const picked = { speed: "turbo", steps: 4 };
    expect(effective(m, picked)).toEqual(picked);
    const values = effective(m, picked, true);
    expect(values).toEqual({ speed: "std", steps: 16 });
    expect(fallbacks(m, picked, values, "generate").map((f) => f.text)).toEqual(["速度：turbo只管生图，放了参考图先按 std 跑"]);
    expect(fallbacks(m, picked, values, "inpaint").map((f) => f.text)).toEqual(["速度：turbo只管生图，改图时先按 std 跑"]);
  });
});

describe("payload", () => {
  it("只发这个任务里生效的；种子留空不发；编辑器给的按参数 id 优先", () => {
    const m = model([prompt, size, images, mystic, strength, seed, source, left]);
    const values = effective(m, { mystic: false });
    const inputs = { prompt: "猫", seed: "", images: { images: ["a.png"] } };
    expect(payload(m, values, "generate", inputs)).toEqual({ prompt: "猫", size: { aspect: "1:1", tier: "m" }, images: ["a.png"], mystic: false });
    expect(payload(m, values, "inpaint", { ...inputs, seed: "18446744073709551615", extra: { source: "s.png" } }))
      .toEqual({ prompt: "猫", mystic: false, seed: "18446744073709551615", source: "s.png" });
    expect(payload(m, values, "outpaint", { ...inputs, extra: { source: "s.png", left: 0.5 } }))
      .toEqual({ prompt: "猫", mystic: false, source: "s.png", left: 0.5 });
    expect(payload(m, values, "outpaint", inputs)).toEqual({ prompt: "猫", mystic: false, left: 0 });   // 没给原图就不发
    expect(isActive(strength, { mystic: true }, "generate")).toBe(true);
  });

  it("复用改图作品：只带回编辑器给的那些", () => {
    const m = model([prompt, seed, strength, source, left]);
    const job = { prompt: "猫", seed: "1", strength: 0.8, source: "s.png", left: 0.5 };
    expect(editorValues(m, "outpaint", job)).toEqual({ source: "s.png", left: 0.5 });
    expect(editorValues(m, "inpaint", job)).toEqual({ source: "s.png" });
  });
});

describe("尺寸", () => {
  it("比例按对数误差挑，宽高互为倒数时不偏向宽的", () => {
    expect(closestAspect(size.aspects, 1920, 1080)?.id).toBe("16:9");
    expect(closestAspect(size.aspects, 1000, 1100)?.id).toBe("1:1");
  });

  it("小方块按比例缩，短边有下限", () => {
    expect(shapeBox(1024, 576, 92)).toEqual({ w: 92, h: 52 });
    expect(shapeBox(576, 1024, 11)).toEqual({ w: 6, h: 11 });
    expect(shapeBox(4000, 100, 92)).toEqual({ w: 92, h: 10 });
  });

  it("局部重绘的工作尺寸：大图缩进预算、小图放到短边 256，都对齐 16", () => {
    expect(workSize(1024, 1024)).toEqual({ w: 1024, h: 1024 });
    const big = workSize(4000, 3000);
    expect(big.w * big.h).toBeLessThanOrEqual(1328 * 1328);
    expect([big.w % 16, big.h % 16]).toEqual([0, 0]);
    expect(workSize(64, 48)).toEqual({ w: 336, h: 256 });
  });

  it("扩图成品尺寸跟服务端一样算：每边向下取整到 8，超过上限先缩原图", () => {
    expect(outpaintSize(1024, 1024, { left: 0.5, right: 0.5, top: 0, bottom: 0 })).toEqual({ w: 2048, h: 1024 });
    expect(outpaintSize(1000, 750, { left: 0.25, right: 0, top: 0.25, bottom: 0 })).toEqual({ w: 1248, h: 934 });
    expect(outpaintSize(4096, 4096, { left: 1, right: 1, top: 1, bottom: 1 })).toEqual({ w: 4085, h: 4085 });
  });
});

describe("关键帧时间", () => {
  it("跟服务端 spread 同一套：钉了的不动，没钉的在前后定住的之间均匀排", () => {
    const cases: [(number | null)[], number, number[]][] = [
      [[], 5, []],
      [[null], 5, [0]],
      [[null, null], 5, [0, 5]],
      [[null, null, null], 5, [0, 2.5, 5]],
      [[null, 1, null, null], 5, [0, 1, 3, 5]],
      [[null, 2.5], 5, [0, 2.5]],
      [[2], 10, [2]],
      [[null, null, 4, null], 10, [0, 2, 4, 10]],
    ];
    for (const [pins, total, want] of cases) expect(spreadTimes(pins, total)).toEqual(want);
  });

  it("拖一张能到的范围：前后定住的那张之间，中间没钉的各留 0.1 秒", () => {
    expect(timeRange([null, null, null], 5, 1, 0.1)).toEqual([0.1, 4.9]);
    expect(timeRange([null, null, null, null], 5, 1, 0.1)).toEqual([0.1, 4.8]);   // 后面还有一张没钉的要排
    expect(timeRange([null, 1, null, null], 5, 3, 0.1)).toEqual([1.2, 5]);         // 最后一张能拖到结尾
    expect(timeRange([null, null], 5, 0, 0.1)).toEqual([0, 4.9]);                  // 首帧往后拖就没有首帧了
    expect(timeRange([null, 1.23, null], 5, 2, 0.1)).toEqual([1.4, 5]);            // 取整到 0.1
  });

  it("排不开的钉住当没钉：结尾那张后面又接一张、时长改短", () => {
    expect(usablePins([null, 5, null], 5, 0.1)).toEqual([null, null, null]);         // 原来的尾帧后面接了一张
    expect(usablePins([null, 4.9, null], 5, 0.1)).toEqual([null, 4.9, null]);
    expect(usablePins([null, 4.9, null, null], 5, 0.1)).toEqual([null, null, null, null]);
    expect(usablePins([null, 7, null], 5, 0.1)).toEqual([null, null, null]);         // 10 秒换成 5 秒
    expect(usablePins([null, 2, 2.05, 5], 5, 0.1)).toEqual([null, 2, null, 5]);      // 跟前面那张挤一起
    expect(usablePins([0.1, null, 0.2], 5, 0.1)).toEqual([0.1, null, null]);          // 中间没钉的也要留位置
    expect(usablePins([3], 5, 0.1)).toEqual([3]);
    for (const pins of [[null, 5, null], [null, 2, 2.05, 5], [0.1, null, 0.2], [null, 4.9, null, null]]) {
      const times = spreadTimes(usablePins(pins, 5, 0.1), 5);
      expect(times.every((t, i) => !i || t - times[i - 1] >= 0.1 - 1e-6)).toBe(true);
    }
  });

  it("槽位和卡片上的写法", () => {
    expect([0, 2.5, 5].map((t) => timeLabel(t, 5))).toEqual(["首帧", "2.5s", "尾帧"]);
    expect(timeLabel(5 / 3, 5)).toBe("1.7s");
    expect(keyframesText([0], 5)).toBe("首帧");
    expect(keyframesText([0, 10], 10)).toBe("首尾帧");
    expect(keyframesText([0, 2.5], 5)).toBe("2 张关键帧");
    expect(keyframesText([0, 2.5, 5], 5)).toBe("3 张关键帧");
  });

  it("有钉住的才把时间发出去，没钉的是 null", () => {
    const times = { ...base, id: "times", kind: "times" as const, label: "关键帧时间", pop: null, tasks: ["generate"],
                    images: "images", duration: "duration", step: 0.1 };
    const m = model([prompt, images, times]);
    const inputs = { prompt: "x", seed: "", images: { images: ["a.png", "b.png"] } };
    expect(payload(m, {}, "generate", { ...inputs, times: { images: [null, null] } })).toEqual({ prompt: "x", images: ["a.png", "b.png"] });
    expect(payload(m, {}, "generate", { ...inputs, times: { images: [null, 2.5] } }).times).toEqual([null, 2.5]);
  });

  it("两排各发各的：关键帧和它的时间、参考图；没放图的那排发空的", () => {
    const times = { ...base, id: "times", kind: "times" as const, label: "关键帧时间", pop: null, tasks: ["generate"],
                    images: "images", duration: "duration", step: 0.1 };
    const refs: ImagesParam = { ...images, id: "refs", order: 42 };
    const m = model([prompt, images, times, refs]);
    const sent = payload(m, {}, "generate", { prompt: "x", seed: "", images: { images: ["a.png"], refs: ["b.png", "c.png"] },
                                              times: { images: [1.5] } });
    expect(sent).toEqual({ prompt: "x", images: ["a.png"], times: [1.5], refs: ["b.png", "c.png"] });
    expect(payload(m, {}, "generate", { prompt: "x", seed: "", images: { refs: ["b.png"] } }))
      .toEqual({ prompt: "x", images: [], refs: ["b.png"] });
  });
});
