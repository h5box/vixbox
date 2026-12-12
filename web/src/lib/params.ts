// 按服务端下发的参数 schema 算界面：实际生效的取值、常用胶囊和「高级」面板、提交的 values。
// 跟 server/params.py 是一套规则：界面不认识某个模型，只认识参数类型。

import type {
  AspectRow, ChoiceParam, ChoiceVariant, ImagesParam, Model, OptionSchema, Param, SizeParam, Slots, TierRow, TimesParam,
  Values,
} from "../types";
import { shapeBox } from "./size";

export interface SizeValue { aspect: string; tier: string }
export interface LoraValue { name: string; strength: number }

export function isActive(p: Param, values: Values, task: string): boolean {
  if (!p.tasks.includes(task)) return false;
  return Object.entries(p.when || {}).every(([k, v]) => values[k] === v);
}

export function choiceSpec(p: ChoiceParam, values: Values): ChoiceVariant {
  if (p.by) return p.variants?.[String(values[p.by])] ?? { options: [], default: null };
  return { options: p.options ?? [], default: p.default ?? null };
}

export function slotLabel(slots: Slots, index: number): string {
  return slots.tag.replace("{n}", String(index + 1));
}

/** 当前任务下生效的关键帧时间参数（视频才有）；给了 images 就只要跟那一组图对应的。 */
export function timesParam(model: Model | null, values: Values, task: string, images?: string): TimesParam | null {
  return model?.params.find((q): q is TimesParam => q.kind === "times" && isActive(q, values, task)
    && (images === undefined || q.images === images)) ?? null;
}

/** 关键帧的时间，跟 server/params.py 的 spread 同一套：钉了的不动，没钉的在前后钉住的两张之间均匀排；
 *  第一张没钉就在 0 秒，最后一张没钉就在结尾（只有一张就是 0 秒）。 */
export function spreadTimes(pins: (number | null)[], total: number): number[] {
  const n = pins.length;
  if (!n) return [];
  const anchors: [number, number][] = pins.flatMap((t, i) => (t === null ? [] : [[i, t] as [number, number]]));
  if (pins[0] === null) anchors.unshift([0, 0]);
  if (n > 1 && pins[n - 1] === null) anchors.push([n - 1, total]);
  const times = new Array<number>(n).fill(0);
  for (let a = 0; a + 1 < anchors.length; a += 1) {
    const [i, ti] = anchors[a];
    const [j, tj] = anchors[a + 1];
    for (let k = i + 1; k < j; k += 1) times[k] = ti + ((tj - ti) * (k - i)) / (j - i);
  }
  for (const [i, t] of anchors) times[i] = t;
  return times.map((t) => Math.round(t * 1000) / 1000);
}

/** 钉住的时间里用得上的：从前往后，离前面定住的那张、离结尾（后面每张留 step）都排得开的才算数，不然当没钉。
 *  时长从 10 秒换成 5 秒、钉在结尾的那张后面又接了一张，都靠它不出排不开的时间 */
export function usablePins(pins: (number | null)[], total: number, step: number): (number | null)[] {
  const n = pins.length;
  let prev: [number, number] | null = pins[0] === null ? [0, 0] : null;   // 上一张定住的：第几张、几秒
  return pins.map((t, i) => {
    if (t === null) return null;
    const lo = prev ? prev[1] + (i - prev[0]) * step : 0;
    const hi = i === n - 1 ? total : total - (n - 1 - i) * step;
    if (t < lo - 1e-6 || t > hi + 1e-6) return null;
    prev = [i, t];
    return t;
  });
}

/** 第 i 张能钉到的范围：前后最近的定住的那张（钉了的，或者两头）之间；中间没钉的几张也要各留出 step，
 *  拖到哪儿都不会挤得比 step 还近。两头按 step 取整。 */
export function timeRange(pins: (number | null)[], total: number, i: number, step: number): [number, number] {
  const n = pins.length;
  const fixed = (k: number) => pins[k] !== null || k === 0 || k === n - 1;
  const at = spreadTimes(pins, total);
  let lo = i - 1;
  while (lo >= 0 && !fixed(lo)) lo -= 1;
  let hi = i + 1;
  while (hi < n && !fixed(hi)) hi += 1;
  const min = lo < 0 ? 0 : at[lo] + (i - lo) * step;
  const max = hi >= n ? total : at[hi] - (hi - i) * step;
  const snap = (t: number, round: (x: number) => number) => Math.round(round(t / step) * step * 1000) / 1000 + 0;   // + 0：别出 -0
  return [snap(Math.max(0, min) - 1e-6, Math.ceil), snap(Math.min(total, max) + 1e-6, Math.floor)];
}

/** 槽位上写的：0 秒是首帧、结尾是尾帧，别的写几秒 */
export function timeLabel(t: number, total: number): string {
  if (t <= 0) return "首帧";
  if (t >= total) return "尾帧";
  return `${Number(t.toFixed(1))}s`;
}

/** 卡片上怎么写这几张关键帧，跟服务端 summary 同一套 */
export function keyframesText(times: number[], total: number): string {
  if (times.length === 1 && times[0] === 0) return "首帧";
  if (times.length === 2 && times[0] === 0 && times[1] === total) return "首尾帧";
  return `${times.length} 张关键帧`;
}

export function slotToken(slots: Slots, index: number): string | null {
  return slots.token ? slots.token.replace("{n}", String(index + 1)) : null;
}

/** 没下载的档（视频超清要的放大模型不在）退回默认档，记住的选择不动 */
export function pickSize(p: SizeParam, want: unknown): SizeValue {
  const w = (want ?? {}) as Partial<SizeValue>;
  const aspect = p.aspects.some((a) => a.id === w.aspect) ? String(w.aspect) : p.default.aspect;
  const row = p.aspects.find((a) => a.id === aspect);
  const tier = row?.sizes.some((s) => s.id === w.tier && s.ready) ? String(w.tier) : p.default.tier;
  return { aspect, tier };
}

export function sizeRows(p: SizeParam, v: SizeValue): { row: AspectRow | null; tier: TierRow | null } {
  const row = p.aspects.find((a) => a.id === v.aspect) ?? null;
  return { row, tier: row?.sizes.find((s) => s.id === v.tier) ?? null };
}

/** 选项在现在这档清晰度下选不了（长视频大档跑不动）：返回这档的名字（「超清」），选得了是空串 */
export function tierBlock(model: Model, values: Values, o: OptionSchema): string {
  const p = o.tiers.length ? sizeParam(model) : null;
  const v = p ? values[p.id] as SizeValue | undefined : undefined;
  if (!p || !v || o.tiers.includes(v.tier)) return "";
  return sizeRows(p, v).tier?.label ?? v.tier;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/**
 * 用户选过的 → 这台引擎上这个模型实际用的。
 * 没下载的档退到默认档或第一个下载好的（记住的选择不动，换回有它的引擎还是它）；
 * inputs（改图、托盘里有图）时只能光生图的档也这样退；
 * `by` 的参数被退了档（选的服装编辑、这台没有那个 LoRA），跟着它的参数回到新分表的默认——
 * 退回原版还留着服装编辑的 40 步，会悄悄慢一倍多。
 */
export function effective(model: Model, picked: Values, inputs = false): Values {
  const out: Values = {};
  for (const p of model.params) {
    const want = picked[p.id];
    switch (p.kind) {
      case "choice": {
        const spec = choiceSpec(p, out);
        const fellBack = p.by !== null && picked[p.by] !== undefined && out[p.by] !== picked[p.by];
        const fits = (o: OptionSchema) => !tierBlock(model, out, o);
        const ready = spec.options.filter((o) => o.ready && !(inputs && o.bare) && fits(o));
        // 选的这档清晰度跑不了：退到它前面最近能选的（15 秒换到超清退成 10 秒，不是默认的 5 秒）
        const wanted = spec.options.find((o) => o.id === want);
        const capped = wanted?.ready && !fits(wanted)
          ? spec.options.slice(0, spec.options.indexOf(wanted)).filter((o) => ready.includes(o)).pop() : undefined;
        const hit = (!fellBack && ready.find((o) => o.id === want)) || capped
          || ready.find((o) => o.id === spec.default) || ready[0];
        out[p.id] = hit ? hit.id : null;
        break;
      }
      case "toggle":
        out[p.id] = (typeof want === "boolean" ? want : p.default) && p.ready;
        break;
      case "slider":
        out[p.id] = typeof want === "number" && Number.isFinite(want) ? clamp(want, p.min, p.max) : p.default;
        break;
      case "size":
        out[p.id] = pickSize(p, want);
        break;
      case "lora": {
        const v = want as Partial<LoraValue> | null | undefined;
        out[p.id] = v && p.options.some((o) => o.id === v.name)
          ? { name: v.name, strength: clamp(Number(v.strength ?? p.default), p.min, p.max) } : null;
        break;
      }
    }
  }
  return out;
}

/** 输入卡片上的一颗常用胶囊（C3 比例、C4 常用参数）。模型胶囊和「高级」胶囊由组件自己画 */
export interface Pill {
  pop: string;
  icon: string | null;                       // param.icon（Lucide 名），lib/icons.ts 认得才画
  key: string | null;                        // 灰色前缀（「速度」），手机上省掉
  text: string;
  tail: string;                              // 手机上省掉的后半截：比例胶囊的「 · 标准」
  off: boolean;                              // 开关关着：整颗变灰
  shape: { w: number; h: number } | null;    // 比例胶囊画出来的小框
  order: number;
}

/** 记住的档在这台引擎上没下载、实际按别的档跑：挂琥珀点，悬停说清楚 */
export interface Fallback { param: Param; text: string }

// 值得占位置的参数：只有一档的选项不出；参考图在素材位、改图的输入由编辑器给，都不占
function worthy(p: Param, values: Values): boolean {
  switch (p.kind) {
    case "choice": return choiceSpec(p, values).options.length > 1;
    case "toggle": case "slider": case "size": case "seed": return true;
    case "lora": return p.options.length > 0;
    default: return false;
  }
}

/** 常用胶囊：没标 advanced 的参数，同一个 pop 合成一颗，按 order 排。 */
export function pills(model: Model, values: Values, task: string, seed = ""): Pill[] {
  const groups = new Map<string, Param[]>();
  for (const p of model.params) {
    if (!p.pop || p.advanced || !isActive(p, values, task)) continue;
    groups.set(p.pop, [...(groups.get(p.pop) ?? []), p]);
  }
  const out: Pill[] = [];
  for (const [pop, params] of groups) {
    params.sort((a, b) => a.order - b.order);
    if (!params.some((p) => worthy(p, values))) continue;
    const parts: string[] = [];
    let tail = "";
    let off = false;
    let shape: Pill["shape"] = null;
    for (const p of params) {
      const v = values[p.id];
      if (p.kind === "choice") {
        const spec = choiceSpec(p, values);
        const opt = spec.options.find((o) => o.id === v);
        if (spec.options.length > 1 && opt) parts.push(opt.chip);
      } else if (p.kind === "toggle") {
        const text = v ? p.chip_on : p.chip_off;
        if (text) parts.push(text);
        if (p === params[0]) off = !v;   // 打头的开关（Mystic、扩写）关着整颗变灰；叠在模式后面的极速关着不算
      } else if (p.kind === "slider") {
        const text = Number(v).toFixed(p.digits);
        if (parts.length) parts[parts.length - 1] += ` ${text}`;   // 「Mystic 0.60」：强度修饰前面那个开关
        else parts.push(text);
      } else if (p.kind === "size") {
        const { row, tier } = sizeRows(p, v as SizeValue);
        if (row) shape = shapeBox(row.width, row.height, 13);
        parts.push(row?.id ?? "-");
        tail = tier ? ` · ${tier.label}` : "";
      } else if (p.kind === "seed") {
        parts.push(seed || "随机");
      } else if (p.kind === "lora") {
        const lora = v as LoraValue | null;
        parts.push(lora ? (p.options.find((o) => o.id === lora.name)?.label ?? lora.name) : "无");
      }
    }
    out.push({
      pop, tail, off, shape,
      icon: params.find((p) => p.icon)?.icon ?? null,
      key: params.find((p) => p.key)?.key ?? null,
      text: parts.join(" · ") || "-",
      order: Math.min(...params.map((p) => p.order)),
    });
  }
  return out.sort((a, b) => a.order - b.order);
}

/** 「高级」面板里的参数：标了 advanced 的，一行一个。LoRA 列表空着也留一行，说清楚往哪放 */
export function advancedParams(model: Model, values: Values, task: string): Param[] {
  return model.params
    .filter((p) => p.pop && p.advanced && isActive(p, values, task) && (p.kind === "lora" || worthy(p, values)))
    .sort((a, b) => a.order - b.order);
}

/** 高级项改过没有（种子另算）。默认值按「只留常用项的选择」重算：NSFW 模式下的 25 步是那一档的默认，不算改过 */
export function advancedChanged(model: Model, picked: Values, values: Values, task: string): boolean {
  const common = Object.fromEntries(Object.entries(picked)
    .filter(([id]) => !model.params.some((p) => p.id === id && p.advanced)));
  const base = effective(model, common);
  return advancedParams(model, values, task)
    .some((p) => p.kind !== "seed" && JSON.stringify(values[p.id] ?? null) !== JSON.stringify(base[p.id] ?? null));
}

/** 记住的档这台上没下载（或只能光生图、现在有输入图）、按别的档在跑的。
 *  跟着 by 退回默认的（模式退回原版后的步数）不算：那一档本来就在 */
export function fallbacks(model: Model, picked: Values, values: Values, task: string): Fallback[] {
  const out: Fallback[] = [];
  for (const p of model.params) {
    const want = picked[p.id];
    if (want === undefined || want === values[p.id] || !isActive(p, values, task)) continue;
    const name = p.key || p.label;
    if (p.kind === "choice") {
      const options = choiceSpec(p, values).options;
      const hit = options.find((o) => o.id === want);
      const got = options.find((o) => o.id === values[p.id]);
      const tier = hit ? tierBlock(model, values, hit) : "";
      if (hit && !hit.ready && got) out.push({ param: p, text: `${name}：你选的 ${hit.label} 这台上没下载，先按 ${got.label} 跑` });
      else if (tier && got) out.push({ param: p, text: `${name}：${tier}档跑不了 ${hit!.chip}，先按 ${got.chip} 跑` });
      else if (hit?.bare && got) {
        out.push({ param: p, text: `${name}：${hit.label}只管生图，${task === "generate" ? "放了参考图" : "改图时"}先按 ${got.label} 跑` });
      }
    } else if (p.kind === "toggle" && want === true && !p.ready) {
      out.push({ param: p, text: `${name}：这台上没下载，先关着跑` });
    } else if (p.kind === "size") {
      const row = p.aspects.find((a) => a.id === (values[p.id] as SizeValue).aspect);
      const hit = row?.sizes.find((t) => t.id === (want as Partial<SizeValue>).tier);
      const got = row?.sizes.find((t) => t.id === (values[p.id] as SizeValue).tier);
      if (hit && !hit.ready && got) out.push({ param: p, text: `清晰度：你选的 ${hit.label} 这台上没下载，先按 ${got.label} 跑` });
    }
  }
  return out;
}

/** extra：编辑器、作品菜单直接给的值（改图的原图、蒙版、四边扩几成，后处理的来源），按参数 id，优先。
 *  times：关键帧钉住的秒数（没钉的是 null），跟 images 一张一张对应 */
/** images、times 按输入图参数的 id 给（视频两组：关键帧和它的时间、参考图） */
export interface Inputs {
  prompt: string;
  seed: string;
  images: Record<string, string[]>;
  times?: Record<string, (number | null)[] | undefined>;
  extra?: Values;
}

/** 提交用的 values：只发这个任务里生效的参数；种子留空就不发（服务端随机）。 */
export function payload(model: Model, values: Values, task: string, inputs: Inputs): Values {
  const out: Values = {};
  for (const p of model.params) {
    if (!isActive(p, values, task)) continue;
    if (inputs.extra && p.id in inputs.extra) out[p.id] = inputs.extra[p.id];
    else if (p.kind === "prompt") out[p.id] = inputs.prompt;
    else if (p.kind === "seed") { if (inputs.seed) out[p.id] = inputs.seed; }
    else if (p.kind === "images") out[p.id] = inputs.images[p.id] ?? [];
    else if (p.kind === "times") {
      const times = inputs.times?.[p.images];
      if (times?.some((t) => t !== null)) out[p.id] = times;
    }
    else if (p.kind !== "picture" && values[p.id] !== null && values[p.id] !== undefined) out[p.id] = values[p.id];
  }
  return out;
}

/** 编辑器给的那些参数（不进 chip 行的输入图、滑杆）：复用改图作品时照原样带回去 */
export function editorValues(model: Model, task: string, from: Values): Values {
  const out: Values = {};
  for (const p of model.params) {
    if (!p.pop && p.tasks.includes(task) && (p.kind === "picture" || p.kind === "slider") && p.id in from) {
      out[p.id] = from[p.id];
    }
  }
  return out;
}

/** 当前任务下生效的输入图参数，按顺序是托盘里的一排排（视频：关键帧、参考图）；不吃图就是空的。 */
export function imagesParams(model: Model | null, values: Values, task: string): ImagesParam[] {
  return model?.params.filter((q): q is ImagesParam => q.kind === "images" && isActive(q, values, task)) ?? [];
}

export function sizeParam(model: Model | null, task = "generate"): SizeParam | null {
  return model?.params.find((q): q is SizeParam => q.kind === "size" && q.tasks.includes(task)) ?? null;
}

/** 模型面板上的一行说明：插件的一句话介绍、默认步数、吃几张参考图。 */
export function modelSummary(m: Model): string {
  const values = effective(m, {});
  const bits: string[] = [];
  const steps = m.params.find((p): p is ChoiceParam => p.kind === "choice" && p.id === "steps");
  const opt = steps && choiceSpec(steps, values).options.find((o) => o.id === values.steps);
  if (opt) bits.push(opt.chip);
  if (m.kind === "image") {
    const slots = m.params.find((p): p is ImagesParam => p.kind === "images")?.slots;
    bits.push(slots?.max ? `最多 ${slots.max} 张${slots.label}` : "不吃参考图");
  }
  return bits.join(" · ");
}

export function modelStat(m: Model): string {
  const s = m.stats;
  if (!m.ready) return "权重没下载完";
  if (!s.runs) return "还没用它跑过";
  // 极速和标准分开算，混在一起的中位数哪一档都不像
  const bits = [`跑过 ${s.runs} 次`];
  if (s.median != null) bits.push(`中位 ${s.median} 秒`);
  if (s.median_turbo != null) bits.push(`极速 ${s.median_turbo} 秒`);
  return bits.join(" · ");
}
