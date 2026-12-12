// 输入区：当前引擎上的模型表、选中的模型、按模型记的取值、提示词、种子、任务（生成 / 局部重绘 / 扩图）。

import { defineStore } from "pinia";
import { computed, nextTick, ref, watch } from "vue";
import { api, post } from "../lib/api";
import {
  advancedChanged, advancedParams, editorValues, effective, fallbacks, imagesParams, isActive, payload, pills as pillsOf,
  sizeParam, type SizeValue,
} from "../lib/params";
import { load, save } from "../lib/storage";
import type {
  EditTask, Job, Model, ModelsPayload, PictureParam, Task, TimesParam, UploadInfo, Values,
} from "../types";
import { useApp } from "./app";
import { useJobs } from "./jobs";
import { LANES, useRefs, useTray } from "./refs";
import { useUi } from "./ui";

/** 改图：编辑器给的输入（原图、蒙版、四边扩几成，按参数 id）、托盘上的缩略图、挂在哪条作品下面 */
export interface Edit {
  task: EditTask;
  url: string;
  parent: string | null;
  values: Values;
}

const PICKED_KINDS = new Set(["choice", "toggle", "slider", "lora"]);

export function promptBox(): HTMLTextAreaElement | null {
  return document.getElementById("prompt") as HTMLTextAreaElement | null;
}

export const useComposer = defineStore("composer", () => {
  const app = useApp();
  const ui = useUi();

  const data = ref<ModelsPayload | null>(null);                             // /api/models?engine=
  const modelIds = ref(load<Record<string, string>>("imagine.model", {}));  // 每种模式选的模型
  const picked = ref(load<Record<string, Values>>("imagine.values", {}));   // 按模型记的取值
  const sizes = ref(load<Record<string, SizeValue>>("imagine.size", {}));   // 比例和档位按模式记
  const prompt = ref(load("imagine.prompt", ""));
  const seed = ref("");
  const seedLocked = ref(load("imagine.seedLocked", false));
  const aspectPinned = ref(false);     // 手动选过比例就不再跟着参考图走；托盘清空时解开
  const task = ref<Task>("generate");
  const edit = ref<Edit | null>(null);
  const busy = ref(false);
  const nagged = ref(0);               // 空着描述按了发送：输入区变琥珀色、抖一下；每按一次加一，写了字清零

  watch(prompt, (v) => {
    save("imagine.prompt", v);
    nagged.value = 0;
  });

  // 默认的那个排最前，其余按插件顺序
  const models = computed(() => (data.value?.models ?? []).filter((m) => m.kind === app.mode)
    .sort((a, b) => Number(b.primary) - Number(a.primary)));
  const postModels = computed(() => (data.value?.models ?? []).filter((m) => m.kind === "post" && m.ready));
  const canDo = (t: EditTask) => (data.value?.models ?? []).some((m) => m.kind === "image" && m.ready && m.tasks.includes(t));
  const canInpaint = computed(() => canDo("inpaint"));
  const canOutpaint = computed(() => canDo("outpaint"));

  const model = computed<Model | null>(() => {
    const usable = (id: string | null | undefined) =>
      models.value.find((m) => m.id === id && m.ready && m.tasks.includes(task.value));
    const fallback = models.value.find((m) => m.ready && m.tasks.includes(task.value));
    const defaults = data.value?.defaults as Record<string, string | null> | undefined;
    return usable(modelIds.value[app.mode]) ?? usable(defaults?.[app.mode]) ?? fallback ?? null;
  });

  // 记住的选择：按模型记的取值 + 按模式记的比例和档位
  const wanted = computed<Values>(() => {
    const m = model.value;
    if (!m) return {};
    const size = sizeParam(m);
    return { ...(picked.value[m.id] ?? {}), ...(size ? { [size.id]: sizes.value[m.kind] } : {}) };
  });
  /** 有输入图：改图（编辑器给底图），或托盘里放了参考图。写成标了返回类型的函数：
   *  箭头函数会让这里和托盘的 store 互相推断类型、推不出来 */
  function hasInputs(): boolean {
    return task.value !== "generate" || Array.from({ length: LANES }, (_, i) => useRefs(i)).some((l) => l.items.length > 0);
  }
  const inputs = computed(hasInputs);
  // 不看输入图的那版：托盘按它算每排的规格。values 要看托盘里有没有图，托盘建 store 时就要读规格，
  // 再读 values 会读到还没建完的托盘
  const base = computed<Values>(() => (model.value ? effective(model.value, wanted.value) : {}));
  const values = computed<Values>(() => (model.value && inputs.value ? effective(model.value, wanted.value, true) : base.value));

  // 常用胶囊、「高级」面板；引擎不在输入区里（顶栏右上角固定），这里不再有引擎胶囊
  const pills = computed(() => (model.value ? pillsOf(model.value, values.value, task.value, seed.value) : []));
  const advanced = computed(() => (model.value ? advancedParams(model.value, values.value, task.value) : []));
  const warnings = computed(() => {
    const m = model.value;
    return m ? fallbacks(m, wanted.value, values.value, task.value) : [];
  });
  /** 「高级」胶囊上的记号：改过（紫点）、种子锁着（小锁）；种子锁着时它自己有锁，不再算改过 */
  const marks = computed(() => {
    const m = model.value;
    const hasSeed = advanced.value.some((p) => p.kind === "seed");
    return {
      changed: Boolean(m && advancedChanged(m, picked.value[m.id] ?? {}, values.value, task.value))
        || (hasSeed && Boolean(seed.value) && !seedLocked.value),
      locked: hasSeed && seedLocked.value,
    };
  });
  // 描述不是每个任务都要（后处理没有），要的时候空着就不发
  const needsPrompt = computed(() => Boolean(model.value?.params
    .some((p) => p.kind === "prompt" && isActive(p, values.value, task.value))));

  const ready = computed(() => Boolean(data.value?.ok && model.value));

  async function loadModels() {
    const engine = app.engineId;
    try {
      const got = await api<ModelsPayload>(`/api/models?engine=${encodeURIComponent(engine)}`);
      if (got.engine === app.engineId) data.value = got;   // 换引擎换得快，旧的回来晚了不要
    } catch {
      /* 界面服务没响应：模型表留着上一份，顶栏会说 */
    }
  }

  async function selectEngine(id: string) {
    ui.pop = null;
    if (id === app.engineId) return;
    app.setEngine(id);
    await loadModels();   // 模型表、哪些下好了、有哪些 LoRA，都按这台重新取
  }

  function selectModel(id: string) {
    modelIds.value = { ...modelIds.value, [app.mode]: id };
    save("imagine.model", modelIds.value);
  }

  function setValue(id: string, value: unknown, m: Model | null = model.value) {
    if (!m) return;
    const next: Values = { ...(picked.value[m.id] ?? {}), [id]: value };
    // 换了分表（速度档），跟着它的参数（步数）回到新表的默认
    for (const p of m.params) if ("by" in p && p.by === id) delete next[p.id];
    picked.value = { ...picked.value, [m.id]: next };
    save("imagine.values", picked.value);
  }

  function setSize(part: Partial<SizeValue>, pin = true) {
    const m = model.value;
    const sp = sizeParam(m);
    if (!m || !sp) return;
    sizes.value = { ...sizes.value, [m.kind]: { ...(values.value[sp.id] as SizeValue), ...part } };
    save("imagine.size", sizes.value);
    if (pin && part.aspect) aspectPinned.value = true;
  }

  function setSeed(raw: string) {
    // 只收数字：「123a」以前原样显示在 chip 上，提交时悄悄变成随机种子
    seed.value = raw.replace(/\D+/g, "").slice(0, 20);
  }

  function randomSeed() {
    seed.value = String(Math.floor(Math.random() * 2 ** 32));
  }

  function toggleLock() {
    seedLocked.value = !seedLocked.value;
    save("imagine.seedLocked", seedLocked.value);
  }

  /** 高级面板的「恢复默认」：清掉这个模型记住的高级项；常用项、种子锁都不动（锁着的种子也留着） */
  function resetAdvanced() {
    const m = model.value;
    if (!m) return;
    const next = Object.fromEntries(Object.entries(picked.value[m.id] ?? {})
      .filter(([id]) => !m.params.some((p) => p.id === id && p.advanced)));
    picked.value = { ...picked.value, [m.id]: next };
    save("imagine.values", picked.value);
    if (!seedLocked.value) seed.value = "";
  }

  // 弹层不在这里关：手机上模式拨片就在模型抽屉里，切完接着挑模型；没了的弹层由输入区自己收
  function setMode(m: "image" | "video") {
    if (m === app.mode) return;
    if (task.value !== "generate") exitEdit();
    app.setMode(m);
  }

  function focusPrompt(select = false) {
    nextTick(() => {
      const box = promptBox();
      box?.focus();
      if (select) box?.select();
    });
  }

  /** 在光标处插一段（参考图的指代），自己补空格，免得和前后的字黏成一团 */
  function insertText(text: string, caret: number | null) {
    const v = prompt.value;
    const at = caret === null ? v.length : Math.max(0, Math.min(v.length, caret));
    const before = v.slice(0, at);
    const after = v.slice(at);
    const lead = before && !/\s$/.test(before) ? " " : "";
    const tail = after && !/^\s/.test(after) ? " " : "";
    prompt.value = before + lead + text + tail + after;
    const pos = (before + lead + text).length;
    nextTick(() => {
      const box = promptBox();
      box?.focus();
      box?.setSelectionRange(pos, pos);
    });
  }

  async function submit(): Promise<void> {
    const m = model.value;
    if (busy.value || !m || !ready.value) return;   // 引擎不可用：发送键是禁用的，回车也一样；原因在输入区顶上那条
    const text = prompt.value.trim();
    if (!text && needsPrompt.value) {
      nagged.value += 1;   // 就地提示（占位字变色、卡片抖一下），不弹吐司
      focusPrompt();
      return;
    }
    busy.value = true;
    try {
      // 托盘里每一排发给对应的输入图参数（视频：关键帧和它的时间、参考图）
      const images: Record<string, string[]> = {};
      const times: Record<string, (number | null)[] | undefined> = {};
      for (const lane of task.value === "generate" ? useTray().active : []) {
        if (!lane.param) continue;
        images[lane.param.id] = await lane.ready();
        times[lane.param.id] = lane.sentTimes();
      }
      const job = await post<Job>("/api/jobs", {
        engine: app.engineId,
        model: m.id,
        task: task.value,
        values: payload(m, values.value, task.value,
                        { prompt: text, seed: seed.value, images, times, extra: edit.value?.values }),
        parent: edit.value?.parent ?? null,
      });
      if (!seedLocked.value) seed.value = "";
      ui.pop = null;
      useJobs().added(job);
    } catch (err) {
      ui.toast((err as Error).message, "bad");
    } finally {
      busy.value = false;
    }
  }

  /** 后处理（放大…）：把那条作品的成品转成上传，挂在它下面出一条新作品 */
  async function runPost(m: Model, job: Job, chosen: Values, prompt = "") {
    const media = job.media[0];
    const picture = m.params.find((p): p is PictureParam => p.kind === "picture");
    if (!media || !picture) return;
    try {
      const up = await post<UploadInfo>("/api/uploads/from-media", { url: media.url });
      const created = await post<Job>("/api/jobs", {
        engine: app.engineId,
        model: m.id,
        task: "generate",
        values: payload(m, effective(m, chosen), "generate", { prompt, seed: "", images: {}, extra: { [picture.id]: up.id } }),
        parent: job.id,
      });
      useJobs().added(created);
    } catch (err) {
      ui.toast((err as Error).message, "bad");
    }
  }

  function enterEdit(e: Edit) {
    exitEdit();
    if (app.mode !== "image") app.setMode("image");
    task.value = e.task;
    edit.value = e;
    focusPrompt(true);
  }

  function exitEdit() {
    if (edit.value?.url.startsWith("blob:")) URL.revokeObjectURL(edit.value.url);
    edit.value = null;
    task.value = "generate";
  }

  /** 复用参数：模型、各档、比例、种子、提示词填回来；参考图、改图的原图和蒙版也带回来 */
  function reuse(job: Job) {
    if (job.kind === "post" || job.kind === "import") return;   // 没有自己的参数
    setMode(job.kind);
    exitEdit();
    prompt.value = job.prompt;
    seed.value = job.seed ?? "";
    const notes: string[] = [];
    const m = models.value.find((x) => x.id === job.model && x.ready);
    if (!m) {
      notes.push(`这台上用不了 ${job.model_label}，按当前模型来`);
    } else {
      selectModel(m.id);
      const keep: Values = {};
      for (const p of m.params) if (PICKED_KINDS.has(p.kind) && p.pop && p.id in job.values) keep[p.id] = job.values[p.id];
      picked.value = { ...picked.value, [m.id]: { ...(picked.value[m.id] ?? {}), ...keep } };
      save("imagine.values", picked.value);
      const sp = sizeParam(m);
      const size = sp && (job.values[sp.id] as SizeValue | undefined);
      if (size) {
        sizes.value = { ...sizes.value, [m.kind]: { aspect: size.aspect, tier: size.tier } };
        save("imagine.size", sizes.value);
        aspectPinned.value = true;   // 不钉住的话托盘里的参考图又把比例拨回去
      }
      if (job.task !== "generate" && m.tasks.includes(job.task)) {
        const edited = editorValues(m, job.task, job.values);
        const source = m.params.find((p) => p.kind === "picture" && p.id in edited);
        if (source) enterEdit({ task: job.task, url: `/uploads/${edited[source.id]}`, parent: job.parent, values: edited });
      }
      // 照原样跑不了的档（这台没有极速 LoRA…）说一声
      const off = m.params.filter((p) => p.kind === "choice" && p.id in job.values && values.value[p.id] !== job.values[p.id]);
      if (off.length) notes.push(`${off.map((p) => p.label).join("、")}这台上没法照原样，换成了能用的档`);
      // 用过的图一排一排放回托盘（有一排用了就整个照原样，没用的那排清空）；关键帧的时间也照原样钉回去
      const rows = imagesParams(m, job.values, "generate").map((p) => ({ p, ids: (job.values[p.id] as string[] | undefined) ?? [] }));
      if (rows.some((r) => r.ids.length)) {
        rows.forEach(({ p, ids }, lane) => {
          const t = m.params.find((q): q is TimesParam => q.kind === "times" && q.images === p.id);
          const times = t ? job.values[t.id] : null;
          useRefs(lane).replace(ids, Array.isArray(times) ? times.map(Number) : null, t ? Number(job.values[t.duration]) : 0);
        });
        const told = rows.filter((r) => r.ids.length).map((r) => `${r.ids.length} 张${r.p.slots.label}`);
        notes.push(`${told.join("、")}也带回来了`);
      }
    }
    ui.toast(["参数已填回输入区", ...notes].join("；"), "", notes.length ? 6000 : 0);
    focusPrompt();
  }

  return {
    data, models, postModels, canInpaint, canOutpaint, model, picked, base, values, pills, advanced, warnings, marks,
    needsPrompt, ready, prompt, seed, seedLocked, aspectPinned, task, inputs, edit, busy, nagged, loadModels, selectEngine,
    selectModel, setValue, setSize, setSeed, randomSeed, toggleLock, resetAdvanced, setMode, focusPrompt, insertText,
    submit, runPost, enterEdit, exitEdit, reuse,
  };
});
