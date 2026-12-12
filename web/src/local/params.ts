// 参数定义：界面按 schema() 渲染胶囊和弹层，本地服务按 validate() 校验。移植自 imagine server/params.py
// （只留千问 2.1 Turbo 用得到的类型），输出的 JSON 跟 web/src/types.ts 的 Param 一一对应。
// 校验规则：不认识的值 400；认识但权重没下 503；不静默换成别的档。
import type { Dot, Values } from "../types";
import { EngineError, RequestError } from "./errors";

export const MAX_PROMPT_CHARS = 2000;
export const EDIT_PIXELS = 8192 * 8192;

/** 上传过的一张图：id、宽高（读不出是 null） */
export interface Upload {
  id: string;
  width: number | null;
  height: number | null;
}

/** 参数要问的：某个权重在不在，上传的图是哪张 */
export interface Env {
  weightReady(key: string): boolean;
  upload(id: string): Upload;
}

export interface OptionSpec {
  id: string | number;
  label: string;
  chip?: string;
  note?: string;
  weights?: string[];
  dot?: Dot;
  bare?: boolean;
  tiers?: string[];
}

export class Option {
  readonly id: string | number;
  readonly label: string;
  readonly chip: string;
  readonly note: string;
  readonly weights: string[];
  readonly dot: Dot;
  readonly bare: boolean;
  readonly tiers: string[];

  constructor(s: OptionSpec) {
    this.id = s.id;
    this.label = s.label;
    this.chip = s.chip ?? "";
    this.note = s.note ?? "";
    this.weights = s.weights ?? [];
    this.dot = s.dot ?? null;
    this.bare = s.bare ?? false;
    this.tiers = s.tiers ?? [];
  }

  ready(env: Env): boolean {
    return this.weights.every((k) => env.weightReady(k));
  }

  schema(env: Env) {
    return { id: this.id, label: this.label, chip: this.chip || this.label, note: this.note, ready: this.ready(env),
      dot: this.dot, bare: this.bare, tiers: this.tiers };
  }
}

export function steps(...counts: number[]): Option[] {
  return counts.map((n) => new Option({ id: n, label: String(n), chip: `${n} 步` }));
}

export interface ParamSpec {
  id: string;
  label: string;
  pop?: string | null;
  key?: string | null;
  order?: number;
  note?: string;
  when?: Values | null;
  tasks?: string[];
  summary?: "always" | "changed" | "never";
  advanced?: boolean;
  icon?: string | null;
}

export abstract class Param {
  abstract readonly kind: string;
  readonly id: string;
  readonly label: string;
  readonly pop: string | null;
  readonly key: string | null;
  readonly order: number;
  readonly note: string;
  readonly when: Values | null;
  readonly tasks: string[];
  readonly summary: "always" | "changed" | "never";
  readonly advanced: boolean;
  readonly icon: string | null;

  constructor(s: ParamSpec) {
    this.id = s.id;
    this.label = s.label;
    this.pop = s.pop ?? null;
    this.key = s.key ?? null;
    this.order = s.order ?? 50;
    this.note = s.note ?? "";
    this.when = s.when ?? null;
    this.tasks = s.tasks ?? ["generate"];
    this.summary = s.summary ?? "changed";
    this.advanced = s.advanced ?? false;
    this.icon = s.icon ?? null;
  }

  active(values: Values, task: string): boolean {
    return this.tasks.includes(task) && Object.entries(this.when ?? {}).every(([k, v]) => values[k] === v);
  }

  schema(_env: Env): Record<string, unknown> {
    return { id: this.id, kind: this.kind, label: this.label, pop: this.pop, key: this.key, order: this.order,
      note: this.note, when: this.when, tasks: this.tasks, advanced: this.advanced, icon: this.icon };
  }

  abstract validate(raw: unknown, values: Values, env: Env): unknown;
}

export class Prompt extends Param {
  readonly kind = "prompt";
  readonly optional: boolean;
  readonly placeholder: string;

  constructor(s: ParamSpec & { optional?: boolean; placeholder?: string }) {
    super(s);
    this.optional = s.optional ?? false;
    this.placeholder = s.placeholder ?? "";
  }

  schema(env: Env) {
    return { ...super.schema(env), optional: this.optional, placeholder: this.placeholder };
  }

  validate(raw: unknown): string {
    const text = typeof raw === "string" ? raw.trim() : "";
    if (!text && !this.optional) throw new RequestError("请输入描述");
    if (text.length > MAX_PROMPT_CHARS) throw new RequestError(`描述最多 ${MAX_PROMPT_CHARS} 字`);
    return text;
  }
}

/** 种子：界面按字符串发、任务里存字符串；引擎的请求是 JSON 数字，所以最大 2^53−1。空着随机 */
export class Seed extends Param {
  readonly kind = "seed";

  validate(raw: unknown): string {
    if (raw === null || raw === undefined || raw === "" || raw === -1 || raw === "-1") {
      return String(crypto.getRandomValues(new Uint32Array(1))[0]);
    }
    const text = String(raw).trim();
    if (!/^\d+$/.test(text)) throw new RequestError("种子必须是整数");
    if (BigInt(text) > BigInt(Number.MAX_SAFE_INTEGER)) throw new RequestError(`种子最大 ${Number.MAX_SAFE_INTEGER}`);
    return String(Number(text));
  }
}

export class Choice extends Param {
  readonly kind = "choice";
  readonly options: Option[];
  readonly default: string | number | null;
  readonly by: string | null;
  readonly variants: Record<string, [Option[], string | number | null]>;

  constructor(s: ParamSpec & { options?: Option[]; default?: string | number | null; by?: string;
    variants?: Record<string, [Option[], string | number | null]> }) {
    super(s);
    this.options = s.options ?? [];
    this.default = s.default ?? null;
    this.by = s.by ?? null;
    this.variants = s.variants ?? {};
  }

  spec(values: Values): [Option[], string | number | null] {
    if (!this.by) return [this.options, this.default];
    const hit = this.variants[String(values[this.by])];
    if (!hit) throw new RequestError(`${this.label}没有对应 ${String(values[this.by])} 的选项`);
    return hit;
  }

  schema(env: Env) {
    const out: Record<string, unknown> = { ...super.schema(env), by: this.by };
    if (this.by) {
      out.variants = Object.fromEntries(Object.entries(this.variants).map(([k, [opts, d]]) =>
        [k, { options: opts.map((o) => o.schema(env)), default: d }]));
    } else {
      out.options = this.options.map((o) => o.schema(env));
      out.default = this.default;
    }
    return out;
  }

  validate(raw: unknown, values: Values, env: Env): string | number {
    const [options, def] = this.spec(values);
    if (raw === null || raw === undefined || raw === "") {
      const ready = options.filter((o) => o.ready(env));
      if (!ready.length) throw new EngineError(`${this.label}没下载`);
      return (ready.find((o) => o.id === def) ?? ready[0]).id;
    }
    const hit = options.find((o) => String(o.id) === String(raw));
    if (!hit) throw new RequestError(`没有 ${String(raw)} 这档${this.label}，可选：${options.map((o) => o.id).join("/")}`);
    if (!hit.ready(env)) throw new EngineError(`${this.label}「${hit.label}」没下载`);
    return hit.id;
  }
}

export class Toggle extends Param {
  readonly kind = "toggle";
  readonly default: boolean;
  readonly weightsAny: string[];
  readonly chipOn: string;
  readonly chipOff: string;
  readonly dot: Dot;

  constructor(s: ParamSpec & { default?: boolean; weightsAny?: string[]; chipOn?: string; chipOff?: string; dot?: Dot }) {
    super(s);
    this.default = s.default ?? false;
    this.weightsAny = s.weightsAny ?? [];
    this.chipOn = s.chipOn ?? "";
    this.chipOff = s.chipOff ?? "";
    this.dot = s.dot === undefined ? "ok" : s.dot;
  }

  ready(env: Env): boolean {
    return !this.weightsAny.length || this.weightsAny.some((k) => env.weightReady(k));
  }

  schema(env: Env) {
    return { ...super.schema(env), default: this.default, ready: this.ready(env), chip_on: this.chipOn || this.label,
      chip_off: this.chipOff, dot: this.dot };
  }

  validate(raw: unknown, _values: Values, env: Env): boolean {
    if (raw === null || raw === undefined) return this.default;
    if (typeof raw !== "boolean") throw new RequestError(`${this.label} 只能是 true / false`);
    if (raw && !this.ready(env)) throw new EngineError(`${this.label} 没下载`);
    return raw;
  }
}

export class Slider extends Param {
  readonly kind = "slider";
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly default: number;
  readonly digits: number;

  constructor(s: ParamSpec & { min: number; max: number; step: number; default: number; digits?: number }) {
    super(s);
    this.min = s.min;
    this.max = s.max;
    this.step = s.step;
    this.default = s.default;
    this.digits = s.digits ?? 2;
  }

  schema(env: Env) {
    return { ...super.schema(env), min: this.min, max: this.max, step: this.step, default: this.default,
      digits: this.digits, warn_at: null, warn: "" };
  }

  validate(raw: unknown): number {
    if (raw === null || raw === undefined || raw === "") return this.default;
    const value = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
    if (!Number.isFinite(value)) throw new RequestError(`${this.label}必须是数字`);
    return Math.min(this.max, Math.max(this.min, value));
  }
}

export interface Tier {
  id: string;
  label: string;
  scale: number;
  note: string;
}

/** 比例的中文名，按宽高比算 */
export function aspectName(width: number, height: number): string {
  if (width === height) return "正方形";
  const wide = width > height;
  const ratio = wide ? width / height : height / width;
  if (ratio >= 1.7) return wide ? "宽屏" : "竖屏";
  if (ratio >= 1.45) return wide ? "宽" : "高";
  return wide ? "标准" : "竖版";
}

export interface SizeValue {
  aspect: string;
  tier: string;
  width: number;
  height: number;
}

/** 比例只定形状，清晰度是一档独立的缩放：基准表 × scale，再向下对齐到 multiple */
export class Size extends Param {
  readonly kind = "size";
  readonly aspects: Record<string, [number, number]>;
  readonly tiers: Tier[];
  readonly multiple: number;
  readonly defaultAspect: string;
  readonly defaultTier: string;
  readonly minSide = 256;

  constructor(s: ParamSpec & { aspects: Record<string, [number, number]>; tiers: Tier[]; multiple: number;
    defaultAspect: string; defaultTier?: string }) {
    super(s);
    this.aspects = s.aspects;
    this.tiers = s.tiers;
    this.multiple = s.multiple;
    this.defaultAspect = s.defaultAspect;
    this.defaultTier = s.defaultTier ?? "m";
  }

  resolve(aspect: string, tierId: string): [number, number] {
    const [w, h] = this.aspects[aspect];
    const tier = this.tiers.find((t) => t.id === tierId)!;
    const side = (v: number) => Math.max(this.minSide, Math.floor(Math.floor(v * tier.scale) / this.multiple) * this.multiple);
    return [side(w), side(h)];
  }

  schema(env: Env) {
    const aspects = Object.entries(this.aspects).map(([id, [w, h]]) => ({
      id, name: aspectName(w, h), width: w, height: h,
      sizes: this.tiers.map((t) => {
        const [width, height] = this.resolve(id, t.id);
        return { id: t.id, label: t.label, note: t.note, ready: true, width, height };
      }),
    }));
    return { ...super.schema(env), aspects, default: { aspect: this.defaultAspect, tier: this.defaultTier } };
  }

  validate(raw: unknown): SizeValue {
    const v = (raw ?? {}) as Record<string, unknown>;
    if (typeof v !== "object" || Array.isArray(v)) throw new RequestError("尺寸格式不对");
    const aspect = String(v.aspect || this.defaultAspect);
    const tier = String(v.tier || this.defaultTier);
    if (!(aspect in this.aspects)) throw new RequestError("不支持的比例");
    if (!this.tiers.some((t) => t.id === tier)) {
      throw new RequestError(`没有 ${tier} 这档分辨率，可选：${this.tiers.map((t) => t.id).join("/")}`);
    }
    const [width, height] = this.resolve(aspect, tier);
    return { aspect, tier, width, height };
  }
}

/** 一组输入图（托盘里的一排）：最多几张、角标、提示词里怎么指代 */
export interface Slots {
  max: number;
  label?: string;
  tag?: string;
  token?: string | null;
  note?: string;
}

export class Images extends Param {
  readonly kind = "images";
  readonly slots: Required<Slots>;
  readonly hint: string;

  constructor(s: ParamSpec & { slots: Slots; hint?: string }) {
    super(s);
    this.slots = { label: "参考图", tag: "{n}", token: null, note: "", ...s.slots };
    this.hint = s.hint ?? "拖进来 · 粘贴 · 或点击选择，可以放多张";
  }

  schema(env: Env) {
    return { ...super.schema(env), hint: this.hint, slots: this.slots };
  }

  validate(raw: unknown, _values: Values, env: Env): Upload[] {
    const list = raw ?? [];
    if (!Array.isArray(list)) throw new RequestError(`${this.slots.label}要是一个列表`);
    if (list.length > this.slots.max) throw new RequestError(`${this.slots.label}最多 ${this.slots.max} 张`);
    return list.map((id) => env.upload(String(id)));
  }
}

/** 单张输入图：改图的原图和蒙版、放大的来源。由编辑器或作品菜单给，不进胶囊行 */
export class Picture extends Param {
  readonly kind = "picture";
  readonly missing: string;

  constructor(s: ParamSpec & { missing?: string }) {
    super(s);
    this.missing = s.missing ?? "少了输入图";
  }

  validate(raw: unknown, _values: Values, env: Env): Upload {
    if (!raw) throw new RequestError(this.missing);
    return env.upload(String(raw));
  }
}
