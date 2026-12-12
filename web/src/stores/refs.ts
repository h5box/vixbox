// 参考图托盘：一个模型可以有几组输入图（视频是上面一排关键帧、下面一排参考图），每组一排（lane），各管各的。
// 放进来就上传（按内容哈希存，同一张只存一份），发送时只带 id。输入区左上角的素材位画它：
// 叠成一摞、悬停浮出托盘，排序、移出、再加一张（接在最后）、视频关键帧改时间、在两排之间挪都在托盘里。
// 关键帧的时间跟着位置走（pins[i] 是第 i 个位置钉住的秒数，null 是跟着均匀排）：拖动排序只换图不换时间。
// 超出上限的先收起来，换回能放更多的模型时放回来；比例默认跟第一张走（没有关键帧就跟第一张参考图）。
// 太大的先在浏览器里缩（lib/canvas.shrinkRef）；传好的 id 记在 localStorage，刷新页面还在，不用再传。

import { defineStore } from "pinia";
import { computed, reactive, ref, watch } from "vue";
import { post, thumbUrl, upload } from "../lib/api";
import { shrinkRef } from "../lib/canvas";
import { COARSE } from "../lib/format";
import {
  imagesParams, sizeParam, slotLabel, slotToken, spreadTimes, timeLabel, timesParam, usablePins, type SizeValue,
} from "../lib/params";
import { closestAspect } from "../lib/size";
import { load, save } from "../lib/storage";
import type { Job, UploadInfo } from "../types";
import { useApp } from "./app";
import { useComposer } from "./composer";
import { tilesOf } from "../lib/tiles/source";
import { useUi, type ViewerItem } from "./ui";

export interface RefItem {
  key: number;                // 两排里都不重复（挪到另一排还是它）
  id: string | null;          // 上传好了才有
  url: string;                // 本地 blob，或者 /uploads/…、/media/…（作品的托盘里画 /thumbs/ 缩略图）
  name: string;
  w: number;                  // 原始像素（浏览器按 EXIF 转正后的），挑比例用
  h: number;
  uploading: Promise<string | null> | null;
}

const TYPES = /^image\/(png|jpeg|webp)$/;
const UPLOAD_ID = /^[0-9a-f]{20}\.(png|jpg|webp|gif)$/;
export const LANES = 2;       // 最多几排：视频的关键帧、参考图

interface SavedRef { id: string; name: string; w: number; h: number; t?: number | null }

let seq = 0;

function measure(url: string): Promise<{ w: number; h: number } | null> {
  return new Promise((done) => {
    const im = new Image();
    im.onload = () => done({ w: im.naturalWidth, h: im.naturalHeight });
    im.onerror = () => done(null);
    im.src = url;
  });
}

function laneStore(lane: number) {
  return defineStore(lane ? `refs${lane}` : "refs", () => {
    const app = useApp();
    const ui = useUi();
    const composer = useComposer();

    const items = ref<RefItem[]>([]);
    const pins = ref<(number | null)[]>([]);      // 跟 items 一一对应：这个位置钉在第几秒，null 跟着均匀排
    const picked = ref(0);
    const stash = ref<{ cap: number; items: RefItem[] } | null>(null);

    // 规格按「生成」算：局部重绘时托盘换成底图，参考图原样留着，不收也不放。第几排对第几个输入图参数。
    // 用不看输入图的 base（values 要看托盘里有没有图）
    const param = computed(() => imagesParams(composer.model, composer.base, "generate")[lane] ?? null);
    const slots = computed(() => param.value?.slots ?? null);
    const allowed = computed(() => composer.task === "generate" && slots.value !== null);
    const cap = computed(() => slots.value?.max ?? 0);
    const what = computed(() => slots.value?.label ?? "参考图");
    /** 视频关键帧：每张的时间（秒）、钉住的、能拖多细；别的用法是 null。排不开的钉住当没钉（lib/params.usablePins） */
    const keyframes = computed(() => {
      const p = param.value && timesParam(composer.model, composer.base, "generate", param.value.id);
      if (!p || !allowed.value) return null;
      const total = Number(composer.base[p.duration]) || 0;
      const pinned = usablePins(items.value.map((_, i) => pins.value[i] ?? null), total, p.step);
      return { total, step: p.step, pins: pinned, times: spreadTimes(pinned, total) };
    });
    /** 托盘里正在改第几张的时间（点缩略图、点时间轴上的点换着改）；删了几张也落在有的那几张上 */
    const editing = computed({
      get: () => Math.min(picked.value, Math.max(0, items.value.length - 1)),
      set: (i: number) => { picked.value = i; },
    });
    const uploading = computed(() => items.value.some((i) => i.uploading));

    function label(index: number): string {
      const k = keyframes.value;
      if (k) return timeLabel(k.times[index] ?? 0, k.total);
      return slots.value ? slotLabel(slots.value, index) : String(index + 1);
    }

    function token(index: number): string | null {
      return slots.value ? slotToken(slots.value, index) : null;
    }

    /** 这一排怎么用（托盘排头、只有一排时弹层标题下面）；触屏上拖不了，排序、插指代、换排都在点开的大图底下 */
    const howTo = computed(() => {
      if (keyframes.value) return COARSE?.matches ? "点一张改时间 · 再点开大图排序" : "点一张改时间 · 拖动排序";
      const t = token(0);
      if (COARSE?.matches) return `点开大图排序${t ? ` · 插入 ${t}` : ""}`;
      return `拖动排序${t ? ` · 拖进描述插入 ${t}` : ""}`;
    });

    /** 放到第 at 个位置（默认接在最后）；挪过来的那张原样放（还在传的接着传） */
    function adopt(item: RefItem, at = items.value.length) {
      items.value.splice(at, 0, item);
      pins.value.splice(at, 0, null);
    }

    /** size：作品自己记着宽高，不用把原图（放大出来的可能有 32768²）下下来量 */
    function add(url: string, name: string, work: Promise<UploadInfo> | null, id: string | null = null,
                 size: { w: number; h: number } | null = null): RefItem {
      const item = reactive<RefItem>({ key: ++seq, id, url, name, w: size?.w ?? 0, h: size?.h ?? 0, uploading: null });
      if (!size) measure(url).then((dim) => {
        if (dim) Object.assign(item, dim);
        else if (id && !work) remove(items.value.indexOf(item));   // 带回来的 id 服务端已经没有这张了
      });
      if (work) {
        item.uploading = work.then((up) => {
          item.id = up.id;
          return up.id;
        }).catch((err: Error) => {
          ui.toast(`${name || "这张"}没传上去：${err.message}`, "bad");
          remove(items.value.indexOf(item));
          return null;
        }).finally(() => { item.uploading = null; });
      }
      adopt(item);
      return item;
    }

    /** 返回收下了没有（一张都没收下的原因已经提示过） */
    function addFiles(files: Iterable<File>): boolean {
      const list = [...files];
      if (!list.length) return false;
      const limit = app.limits.upload_bytes;
      let room = cap.value - items.value.length;
      if (room <= 0) {
        ui.toast(cap.value ? `最多 ${cap.value} 张${what.value}` : "这个模型不支持参考图", "bad");
        return false;
      }
      let skipped = 0;
      const accepted: File[] = [];
      for (const file of list) {
        if (room <= 0 || !TYPES.test(file.type)) { skipped += 1; continue; }
        room -= 1;
        accepted.push(file);
      }
      if (skipped) ui.toast(`有 ${skipped} 张没加上（超出上限或格式不支持）`, "bad");
      if (!accepted.length) return false;
      stash.value = null;   // 自己动过托盘了，之前收起来的不再自动放回来
      // 按选择的顺序占位（一次选两张不会因为谁先传完把首帧尾帧颠倒）；大小上限按缩完的算
      const send = (blob: Blob, name: string) => blob.size > limit
        ? Promise.reject(new Error(`超过 ${Math.round(limit / 1024 / 1024)} MB`)) : upload(blob, name);
      for (const file of accepted) {
        add(URL.createObjectURL(file), file.name, shrinkRef(file).then((blob) => send(blob, file.name)));
      }
      return true;
    }

    /** 从查看器放进来的：焦点交给描述框，提示接着写什么 */
    function placed() {
      composer.focusPrompt(true);
      ui.toast(composer.model?.kind === "video"
        ? `已放进${what.value}（${label(items.value.length - 1)}），写一句镜头怎么动` : `已放进${what.value}，写一句要改成什么`);
    }

    /** 「参考当前帧」：查看器里视频停着的那一帧（截成原尺寸 PNG）放进这一排 */
    function addFrame(file: File) {
      if (addFiles([file])) placed();
    }

    /** 「当参考图 / 当关键帧」：作品库里的一张图放进这一排 */
    function addJob(job: Job) {
      const media = job.media[0];
      if (!media) return;
      if (media.kind !== "image") return ui.toast(`只有图片能当${what.value}`, "bad");
      if (!allowed.value) {
        return ui.toast(`${composer.model?.label || "当前模型"} 不支持参考图`, "bad");
      }
      if (items.value.length >= cap.value) return ui.toast(`最多 ${cap.value} 张${what.value}`, "bad");
      stash.value = null;
      // ref：超过 2048² 的服务端先缩（跟本地图在浏览器里缩一样），模型用不着整张
      add(media.url, media.filename, post<UploadInfo>("/api/uploads/from-media", { url: media.url, ref: true }), null,
          media.width && media.height ? { w: media.width, h: media.height } : null);
      placed();
    }

    /** 复用参数带回来的图（已经在服务端了）；关键帧的时间照原样钉住，正好是均匀排的就还是跟着均匀 */
    function replace(ids: string[], times: number[] | null = null, total = 0) {
      clear();
      for (const id of ids) add(`/uploads/${id}`, id, null, id);
      const even = spreadTimes(ids.map(() => null), total);
      if (times && times.length === ids.length && times.some((t, i) => Math.abs(t - even[i]) > 1e-3)) pins.value = [...times];
    }

    /** 拿出来交给另一排（不收回本地预览，那张还要用） */
    function release(index: number): RefItem | null {
      if (index < 0 || index >= items.value.length) return null;
      const [item] = items.value.splice(index, 1);
      pins.value.splice(index, 1);
      stash.value = null;
      return item;
    }

    function remove(index: number) {
      const item = release(index);
      if (item?.url.startsWith("blob:")) URL.revokeObjectURL(item.url);
    }

    function clear() {
      for (const item of items.value) if (item.url.startsWith("blob:")) URL.revokeObjectURL(item.url);
      items.value = [];
      pins.value = [];
      stash.value = null;
    }

    /** 钉住第 index 张的时间（null：跟着均匀排）。别的几张照现在看到的记，排不开被当成没钉的就真不钉了 */
    function pin(index: number, t: number | null) {
      const k = keyframes.value;
      if (!k || index < 0 || index >= items.value.length) return;
      pins.value = k.pins.map((p, i) => (i === index ? t : p));
    }

    function unpinAll() {
      pins.value = items.value.map(() => null);
    }

    /** 挪到 to 前面（to 可以等于长度，挪到最后）。关键帧的时间留在原位置，只挪图 */
    function move(from: number, to: number) {
      if (from === to || from + 1 === to) return;
      const [item] = items.value.splice(from, 1);
      items.value.splice(from < to ? to - 1 : to, 0, item);
    }

    // 传好的记下来，刷新页面照原样放回（只记 id，图在服务端）
    const saved = lane ? `imagine.refs.${lane}` : "imagine.refs";
    for (const s of load<SavedRef[]>(saved, [])) {
      if (s && typeof s.id === "string" && UPLOAD_ID.test(s.id)) {
        Object.assign(add(`/uploads/${s.id}`, String(s.name || s.id), null, s.id), { w: Number(s.w) || 0, h: Number(s.h) || 0 });
        pins.value[pins.value.length - 1] = typeof s.t === "number" && s.t >= 0 ? s.t : null;
      }
    }
    watch(() => items.value.flatMap((i, k) => (i.id ? [{ id: i.id, name: i.name, w: i.w, h: i.h, t: pins.value[k] ?? null }] : [])),
          (list) => save(saved, list), { deep: true });

    /** 发送前等这一排的图传完，拿 id */
    async function ready(): Promise<string[]> {
      const done = await Promise.all(items.value.map((i) => i.uploading ?? i.id));
      if (done.some((id) => !id)) throw new Error(`有${what.value}没传上去，重新放一次`);
      return items.value.map((i) => i.id as string);
    }

    // 上限变了：超出的先收起来，变大了把收起来的放回去。原来直接截掉，
    // 图片模式放 3 张、切到视频首尾帧再切回来就只剩 2 张，还没法撤销
    watch([cap, allowed], () => {
      if (composer.task !== "generate" || !composer.data) return;
      const limit = allowed.value ? cap.value : 0;
      if (items.value.length > limit) {
        const dropped = items.value.splice(limit);
        pins.value.splice(limit);
        stash.value = { cap: limit, items: [...dropped, ...(stash.value?.items ?? [])] };
        ui.toast(limit ? `这里最多 ${limit} 张${what.value}，后面 ${dropped.length} 张先收起来了，换回去会放回来`
          : composer.model ? `这个模型不吃这一排的图，${dropped.length} 张先收起来了，换回去会放回来`
            : `现在没有能用的模型，${dropped.length} 张参考图先收起来了`, "info");
      } else if (stash.value && limit > stash.value.cap) {
        const back = stash.value.items.splice(0, Math.max(0, limit - items.value.length));
        if (back.length) {
          items.value.push(...back);
          pins.value.push(...back.map(() => null));
          ui.toast(`刚才收起来的 ${back.length} 张${what.value}放回来了`, "info");
        }
        stash.value = stash.value.items.length ? { cap: limit, items: stash.value.items } : null;
      }
    });

    /** 查看器里看托盘：手机上拖不了，排序、插指代、换一排、移出都在查看器底部给按钮 */
    function viewerItems(): ViewerItem[] {
      // 从作品放进来的（/media/…）有瓦片和缩略图；本地、上传的就是整张小图
      return items.value.map((item, i) => ({
        ref: i, lane, url: item.url, kind: "image", title: item.name || what.value,
        bits: [label(i), `${what.value} ${i + 1} / ${items.value.length}`], w: item.w, h: item.h,
        tiles: tilesOf(item.url), thumb: tilesOf(item.url) ? thumbUrl(item) : undefined,
      }));
    }

    /** 发送时关键帧钉住的秒数（跟这一排一一对应）；不是关键帧不发 */
    function sentTimes(): (number | null)[] | undefined {
      return keyframes.value?.pins;
    }

    return {
      lane, param, items, pins, editing, stash, slots, allowed, cap, what, keyframes, uploading, howTo,
      label, token, adopt, addFiles, addFrame, addJob, replace, release, remove, clear, move, pin, unpinAll, ready, sentTimes,
      viewerItems,
    };
  });
}

const STORES = Array.from({ length: LANES }, (_, i) => laneStore(i));

/** 第 lane 排（默认第一排：图片模型唯一的一排、视频的关键帧） */
export function useRefs(lane = 0) {
  return STORES[lane]();
}

export type RefLane = ReturnType<typeof useRefs>;

/** 几排合起来看的：输入区那一摞、拖动、在两排之间挪、比例跟第一张 */
export const useTray = defineStore("tray", () => {
  const ui = useUi();
  const composer = useComposer();
  const lanes = STORES.map((s) => s());
  const active = computed(() => lanes.filter((l) => l.allowed));
  const items = computed(() => active.value.flatMap((l) => l.items));
  /** 叠成一摞：有图就有托盘可开 */
  const stacked = computed(() => items.value.length > 0);
  const uploading = computed(() => active.value.some((l) => l.uploading));
  /** 正在拖的是哪一排的第几张（排序、拖到另一排、拖进描述插指代） */
  const dragging = ref<{ lane: number; index: number } | null>(null);
  /** 比例跟着的那张：有关键帧跟第一张关键帧，没有就跟第一张参考图。按模型有没有这一排算、不看任务：
   *  进局部重绘再出来，手动选过的比例还钉着 */
  const anchor = computed(() => lanes.find((l) => l.slots && l.items.length)?.items[0] ?? null);

  /** 拖进来、粘贴的图放哪排：第一排还放得下就第一排，不然放下一排有空的 */
  function addFiles(files: Iterable<File>) {
    const target = active.value.find((l) => l.items.length < l.cap) ?? active.value[0];
    if (target) target.addFiles(files);
    else ui.toast(`${composer.model?.label || "当前模型"} 不支持参考图`, "bad");
  }

  /** 挪到另一排的第 at 个位置（默认接在最后）；那一排放满了就不挪 */
  function transfer(from: { lane: number; index: number }, to: number, at?: number): boolean {
    const target = lanes[to];
    if (!target?.allowed || from.lane === to) return false;
    if (target.items.length >= target.cap) {
      ui.toast(`${target.what}最多 ${target.cap} 张`, "bad");
      return false;
    }
    const item = lanes[from.lane].release(from.index);
    if (!item) return false;
    target.adopt(item, at);
    return true;
  }

  // 比例默认跟第一张图（只跟比例，分辨率档不跟）；手动选过就钉住，托盘清空解开
  watch(() => {
    const first = anchor.value;
    return [first ? `${first.key}:${first.w}x${first.h}` : "", composer.model?.id].join("|");
  }, () => {
    const first = anchor.value;
    if (!first) { composer.aspectPinned = false; return; }
    if (composer.aspectPinned || composer.task !== "generate" || !first.w || !first.h) return;
    const sp = sizeParam(composer.model);
    const row = sp && closestAspect(sp.aspects, first.w, first.h);
    if (row && row.id !== (composer.values[sp.id] as SizeValue).aspect) composer.setSize({ aspect: row.id }, false);
  });

  /** 比例现在是不是跟着第一张（比例弹层里那句说明用） */
  const followed = computed(() => {
    const first = anchor.value;
    const sp = sizeParam(composer.model);
    if (!first || composer.aspectPinned || !sp || !first.w) return null;
    const row = closestAspect(sp.aspects, first.w, first.h);
    return row && row.id === (composer.values[sp.id] as SizeValue).aspect ? row.id : null;
  });

  /** 查看器里看托盘：几排连着看，从第 lane 排第 index 张开始 */
  function view(lane: number, index: number) {
    const all = active.value.flatMap((l) => l.viewerItems());
    const at = all.findIndex((it) => it.lane === lane && it.ref === index);
    if (!all.length) { ui.viewer = null; return; }
    ui.pop = null;
    ui.viewer = { items: all, index: Math.max(0, at) };
  }

  return { lanes, active, items, stacked, uploading, dragging, anchor, followed, addFiles, transfer, view };
});
