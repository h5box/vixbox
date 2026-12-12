// vixbox 的两个模型：千问 2.1 Turbo（生成、多图改图、局部重绘、扩图）和放大（后处理）。参数照 imagine 的
// server/models/qwen21.py、common.py、upscale.py，删掉 vixbox 不做的（模式 LoRA、精度档、千问重画）。
// 本地服务按 schema() 给界面、按 validate() 收请求；怎么交给引擎在 engine.ts。
import type { Values } from "../types";
import { EngineError, RequestError } from "./errors";
import { Choice, type Env, Images, Option, type Param, Picture, Prompt, Seed, Size, Slider, type Tier, Toggle } from "./params";

export type Task = "generate" | "inpaint" | "outpaint";
export const TASK_NAMES: Record<string, string> = { generate: "生成", inpaint: "局部重绘", outpaint: "扩图" };
const EDIT_TASKS: Task[] = ["inpaint", "outpaint"];
const TASKS: Task[] = ["generate", ...EDIT_TASKS];

/** 权重键：模型管理按它查文件在不在 */
export type WeightKey = "dit" | "te" | "vae" | "vision" | "tae" | "upscaler";

export interface ModelDef {
  id: string;
  label: string;
  short?: string;
  kind: "image" | "post";
  primary?: boolean;
  accepts?: string;               // 后处理吃哪种成品
  required: WeightKey[];          // 这些都在才算就绪
  tasks: Task[];
  params: Param[];                // 按依赖顺序写（被 when 引用的在前）
  /** 这一单另外要的权重（改图要视觉塔） */
  needs?(values: Values, task: Task): WeightKey[];
}

// 基准表的边都是 32 的倍数（千问 2.1 要求），清晰度档乘出来再向下对齐到 32
export const IMAGE_ASPECTS: Record<string, [number, number]> = {
  "16:9": [1024, 576],
  "9:16": [576, 1024],
  "1:1": [1024, 1024],
  "4:3": [1024, 768],
  "3:2": [1024, 672],
};
// 浏览器里每步耗时大致跟像素数走（设计 4.1），默认最小一档
const IMAGE_TIERS: Tier[] = [
  { id: "s", label: "快", scale: 0.5, note: "默认" },
  { id: "m", label: "标准", scale: 0.75, note: "1:1 是 768²，耗时约默认的 2 倍" },
  { id: "l", label: "高清", scale: 1, note: "1:1 是 1024²，耗时约默认的 4 倍" },
];

/** 官方推荐的透明图写法：要不要透明由提示词决定，模型本身总出 RGBA */
export function alphaPrompt(text: string): string {
  return `This is an RGBA image with transparency. ${text}. The image has alpha channel and the background is transparent.`;
}

const SIDES = { left: "左侧", right: "右侧", top: "上方", bottom: "下方" } as const;
export type Side = keyof typeof SIDES;
export const SIDE_IDS = Object.keys(SIDES) as Side[];

/** 扩图的指令：说清补哪几边 */
export function outpaintPrompt(pads: Record<Side, number>, text: string): string {
  const on = SIDE_IDS.filter((s) => pads[s]);
  const key = on.join(",");
  const pairs: Record<string, string> = { "left,right": "左右两侧", "top,bottom": "上下两侧", "left,right,top,bottom": "四周" };
  const where = pairs[key] ?? on.map((s) => SIDES[s]).join("、");
  return `把图片${where}灰色的空白区域补全，自然延续原图的画面、光线和风格，原图部分保持不变。${text}`;
}

export const QWEN = "qwen-image-2.1-turbo";
export const UPSCALE = "upscale";

const qwen: ModelDef = {
  id: QWEN,
  label: "千问 2.1 Turbo",
  short: "千问 2.1",
  kind: "image",
  primary: true,
  required: ["dit", "te", "vae"],
  tasks: TASKS,
  params: [
    new Prompt({ id: "prompt", label: "描述", tasks: TASKS }),
    new Size({ id: "size", label: "比例", pop: "aspect", order: 5, aspects: IMAGE_ASPECTS, tiers: IMAGE_TIERS,
      multiple: 32, defaultAspect: "1:1", defaultTier: "s" }),
    new Toggle({ id: "alpha", label: "透明背景", pop: "alpha", order: 20, chipOn: "透明", chipOff: "透明",
      note: "背景透明的 PNG：描述照常写主体，提示词由这里包好" }),
    new Images({ id: "images", label: "参考图", pop: "ref", order: 40,
      slots: { max: 4, token: "<image{n}>", note: "按描述改这些图；输出尺寸按你选的比例和档位" } }),
    new Seed({ id: "seed", label: "种子", pop: "seed", key: "种子", order: 60, tasks: TASKS, advanced: true }),
    // 改图的输入由编辑器给，不进胶囊行：原图原样上传；局部重绘另有蒙版（白的是要改的地方），扩图说四边各扩几成
    new Picture({ id: "source", label: "原图", tasks: EDIT_TASKS, missing: "少了要改的原图" }),
    new Picture({ id: "mask", label: "蒙版", tasks: ["inpaint"], missing: "局部重绘要先涂出要改的地方" }),
    ...SIDE_IDS.map((side) => new Slider({ id: side, label: `往${SIDES[side]}扩`, min: 0, max: 1, step: 0.05,
      default: 0, tasks: ["outpaint"] })),
  ],
  needs: (values, task) => (task !== "generate" || (values.images as unknown[] | undefined)?.length ? ["vision"] : []),
};

const upscale: ModelDef = {
  id: UPSCALE,
  label: "放大",
  kind: "post",
  accepts: "image",
  required: ["upscaler"],
  tasks: ["generate"],
  params: [
    new Picture({ id: "source", label: "原图", missing: "要先选一张成品" }),
    new Choice({ id: "scale", label: "倍数", pop: "scale", order: 10, default: 2, summary: "always", icon: "image-upscale",
      options: [new Option({ id: 2, label: "×2" }), new Option({ id: 4, label: "×4" })] }),
  ],
};

export const MODELS: ModelDef[] = [qwen, upscale];

export function findModel(id: string): ModelDef {
  const m = MODELS.find((x) => x.id === id);
  if (!m) throw new RequestError(`未知模型: ${id}`);
  return m;
}

export function ready(m: ModelDef, env: Env): boolean {
  return m.required.every((k) => env.weightReady(k));
}

/** 给界面的样子（types.ts 的 Model，stats 由服务另加） */
export function schema(m: ModelDef, env: Env) {
  return { id: m.id, label: m.label, short: m.short ?? m.label, kind: m.kind, primary: m.primary ?? false,
    accepts: m.accepts ?? null, ready: ready(m, env), tasks: m.tasks, params: m.params.map((p) => p.schema(env)) };
}

/** 收到的参数按定义校验、补默认；不认识的参数、这台没下载的权重都直接报错，不悄悄换档 */
export function validate(m: ModelDef, raw: Values, task: Task, env: Env): Values {
  if (!m.tasks.includes(task)) throw new RequestError(`${m.label} 不支持${TASK_NAMES[task] ?? task}`);
  if (!ready(m, env)) throw new EngineError(`模型未下载: ${m.label}`);
  const unknown = Object.keys(raw).filter((id) => !m.params.some((p) => p.id === id)).sort();
  if (unknown.length) throw new RequestError(`${m.label} 没有这些参数：${unknown.join("、")}`);
  const values: Values = {};
  for (const p of m.params) {
    if (p.active(values, task)) values[p.id] = p.validate(raw[p.id], values, env) as Values[string];
  }
  const missing = (m.needs?.(values, task) ?? []).filter((k) => !env.weightReady(k));
  if (missing.includes("vision")) throw new EngineError("改图要先下载视觉编码器");
  if (missing.length) throw new EngineError(`缺少权重：${missing.join("、")}`);
  return values;
}

/** 卡片上那一行参数：默认档不占地方，改过的才写 */
export function summary(m: ModelDef, values: Values, task: Task): string {
  const bits: string[] = task === "generate" ? [] : [TASK_NAMES[task] ?? task];
  for (const p of [...m.params].sort((a, b) => a.order - b.order)) {
    if (!(p.id in values) || p.summary === "never") continue;
    const value = values[p.id];
    if (p instanceof Choice) {
      const [options, def] = p.spec(values);
      const opt = options.find((o) => o.id === value)!;
      const text = opt.chip || opt.label;
      if (p.summary === "always") bits.push(text);
      else if (value !== def) bits.push(p.key ? `${p.key} ${text}` : text);
    } else if (p instanceof Size) {
      const v = value as unknown as { aspect: string; tier: string; width: number; height: number };
      bits.push(v.aspect);
      if (v.tier !== p.defaultTier) bits.push(`${v.width}×${v.height}`);
    } else if (p instanceof Images) {
      const n = (value as unknown[]).length;
      if (n) bits.push(n > 1 ? `${n} 张${p.slots.label}` : p.slots.label);
    } else if (p instanceof Toggle && value !== p.default) {
      const text = value ? p.chipOn || p.label : p.chipOff;
      if (text) bits.push(text);
    }
  }
  return bits.join(" · ");
}
