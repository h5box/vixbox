<script setup lang="ts">
// 查看器：整屏看图 / 视频。一次打开的是一串（作品库里有成品的那些，或者托盘里的参考图）。
// 图片画在铺满舞台的画布上（改自 tiles-kit，见 lib/tiles）：作品按块要服务端切好的瓦片、只要看得到的那几块，
// 先垫作品流里的缩略图；参考图直接画整张。手机网不好时不用整张原图下完才能看。
// 在拼的分块放大也能点开（逐块点亮）：底下垫原图的瓦片拉大的样子，拼好的块一块块换上去，跑完换成成品。
// 默认按原图像素显示（浏览器的 100%），比屏幕大才等比缩到放得下，小图不往大拉。
// 图没超出屏幕时（放大了、缩小了也一样），鼠标左键和手指都按整页拖：图跟着走，旁边一张从边上进来，
// 松手滑过去或弹回，到头有阻力。方向键、两边的箭头也能换。Del 删掉当前这张（作品移到回收站，参考图是移出）。
// 图片、视频都能缩放：滚轮（默认大小的 50%–800%，大图能放到原图像素的 4 倍）、双指、双击（默认大小 ↔ 250%，
// 大图直接到原图像素）；放大到超出屏幕就拖着看、拖不出边，只是上下超出时左右拖还是换张。下滑或返回键关掉。
// 画面是主角：轻控件（计数、缩放、关闭、箭头）鼠标一动才出、静止 2 秒淡掉；信息栏默认收着，
// 鼠标在底部感应区停一下才出（路过不出），触屏上单击画面切换。视频用自己画的控件条；
// 视频停在哪一帧，信息栏「参考当前帧」都能把它放进托盘第一排（视频模型是关键帧，要当参考图在托盘里拖过去）。
import {
  ArrowLeft, ArrowLeftRight, ArrowRight, ChevronLeft, ChevronRight, ImageMinus, ImagePlus, RotateCcw,
  TextCursorInput, Trash2, X, ZoomIn, ZoomOut,
} from "@lucide/vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useArm } from "../composables/arm";
import { type Action, useJobActions } from "../composables/jobActions";
import { canvas as newCanvas, toBlob } from "../lib/canvas";
import { HOVER } from "../lib/format";
import { TileCanvas } from "../lib/tiles/canvas";
import { liveTiles, mediaTiles, tilesOf } from "../lib/tiles/source";
import { promptBox, useComposer } from "../stores/composer";
import { useJobs } from "../stores/jobs";
import { useRefs, useTray } from "../stores/refs";
import { useTrash } from "../stores/trash";
import { useUi, type ViewerItem } from "../stores/ui";
import type { Blocks } from "../types";
import VideoControls from "./VideoControls.vue";
import ViewerDock from "./ViewerDock.vue";

const ui = useUi();
const jobs = useJobs();
const tray = useTray();
const trash = useTrash();
const composer = useComposer();
const acts = useJobActions();
const purgeArm = useArm();   // 回收站里彻底删除：点两下
const root = ref<HTMLElement>();
const stage = ref<HTMLElement>();
const video = ref<HTMLVideoElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
// 不在默认大小时顶上出一颗：按原图像素算的百分比（默认大小时是 0）、比默认小还是大、点了回到原大还是适应。
// 拖着平移时每一帧都要算，用三个原始值，没变就不触发重绘
const zoomPct = ref(0);
const zoomOut = ref(false);
const native = ref(true);         // 默认大小就是原图像素（没被缩到适应屏幕）
const dims = ref("");             // 成品尺寸，加载完才知道
const missing = ref(-1);          // 画布这一帧还缺几块瓦片（-1：还没东西可画、瓦片源没到）
// 信息栏：触屏打开时默认显示（单击收起），桌面默认收着（底部感应区）。
// 轻控件：鼠标动过 2 秒内亮着，信息栏露着的时候也亮着；触屏上就跟着信息栏走
const dock = ref(!HOVER?.matches);
const awake = ref(false);
const lit = computed(() => awake.value || dock.value);

const state = computed(() => ui.viewer ?? { items: [], index: 0 });
const item = computed(() => state.value.items[state.value.index]);
const many = computed(() => state.value.items.length > 1);
const isVideo = computed(() => item.value?.kind === "video");
// 整页拖动时才把左右两张挂上来（平时不在 DOM 里，免得跟「画面里那一张」抢位置）
const paging = ref(false);
const sideItems = computed(() => {
  const { items, index } = state.value;
  const prev = items[index - 1];
  const next = items[index + 1];
  const list: { place: "prev" | "next"; item: NonNullable<typeof prev> }[] = [];
  if (prev) list.push({ place: "prev", item: prev });
  if (next) list.push({ place: "next", item: next });
  return list;
});

const buttons = computed<Action[]>(() => {
  const it = item.value;
  if (!it) return [];
  if (it.trash) {
    return [
      { act: "restore", label: "恢复", icon: RotateCcw, group: 0 },
      { act: "purge", label: purgeArm.armed.value ? "再点一次彻底删除" : "彻底删除", icon: Trash2, group: 2, danger: true },
    ];
  }
  if (it.job) {
    const job = jobs.byId(it.job);
    if (!job) return [];
    const list = acts.menu(job).filter((a) => a.act !== "cancel");
    // 视频只给一颗（用户嫌按钮多）：当前帧放进托盘第一排
    return it.kind === "video" ? [{ act: "frame", label: "参考当前帧", icon: ImagePlus, group: 0 }, ...list] : list;
  }
  if (it.ref === undefined) return [];
  const i = it.ref;
  const lane = useRefs(it.lane);
  const token = lane.token(i);
  const other = tray.active.find((l) => l.lane !== lane.lane);   // 视频：关键帧 ⇄ 参考图
  const list: Action[] = [];
  if (i > 0) list.push({ act: "refleft", label: "往前挪", icon: ArrowLeft, group: 0 });
  if (i < lane.items.length - 1) list.push({ act: "refright", label: "往后挪", icon: ArrowRight, group: 0 });
  if (token) list.push({ act: "reftoken", label: `插入 ${token}`, icon: TextCursorInput, group: 0 });
  if (other) list.push({ act: "refswap", label: `改成${other.what}`, icon: ArrowLeftRight, group: 1 });
  list.push({ act: "unref", label: `移出${lane.what}`, icon: ImageMinus, group: 2, danger: true });
  return list;
});

// ── 画面与缩放 ──
// Z 是要看的视图（手势、滚轮直接改它）：scale 按默认大小算（1 就是默认大小），x、y 是图中心离舞台中心多远。
// 图片的缩放平移不靠 CSS 变换，算好交给画布整画；整页拖、下滑关还是 CSS 位移（画布连着画好的内容一起走）。
// 滚轮、双击、点回默认这种一下跳过去的，画布上缓动 180ms 追过去（V 是正在画的那个视图）。
// 视频的缩放平移就是 video 自己的 CSS 变换（合成时按解码出来的帧取样，放大不糊），缓动靠 CSS 过渡。
const MIN = 0.5;   // 缩到一半看全貌：桌面停得住，触屏松手回弹到默认大小
const EASE_MS = 180;
const Z = { scale: 1, x: 0, y: 0, dragging: false };
const V = { scale: 1, x: 0, y: 0 };
const SWIPE = { x: 0, y: 0 };   // 整页拖时图跟着走的那一点位移，松手后切换或回弹
const pic = { w: 0, h: 0, base: 1 };   // 这张图（视频）的原图像素；默认大小是原图的几倍（1，或缩到放得下）
let tc: TileCanvas | null = null;
let opening = 0;   // 换了张：上一张还在路上的几何、占位图作废
let tween = 0;

/** 最多放大到默认大小的几倍：小图 8 倍；大图至少能放到原图像素的 4 倍 */
function maxScale(): number {
  return Math.max(8, 4 / pic.base);
}

/** 整页拖、下滑关时跟着走的元素 */
function media(): HTMLCanvasElement | HTMLVideoElement | null {
  return isVideo.value ? video.value : canvas.value;
}

function zoomable(): boolean {
  return pic.w > 0;   // 视频要等 loadedmetadata 才知道尺寸
}

/** 每个原图像素现在占几个 CSS 像素 */
function shown(): number {
  return pic.base * Z.scale;
}

// 默认大小：原图像素，比屏幕大才等比缩到放得下（用户要的：预览不铺满，尽量按原分辨率看）
function baseFor(w: number, h: number): number {
  const box = stage.value?.getBoundingClientRect();
  return box && box.width && box.height ? Math.min(1, box.width / w, box.height / h) : 1;
}

// 视频、翻页时左右两张（缩略图，按原图尺寸摆）：元素摆成默认大小
function fitBox(node: HTMLElement, w: number, h: number) {
  if (!w || !h || !stage.value) return;
  const k = baseFor(w, h);
  node.style.width = `${Math.floor(w * k)}px`;
  node.style.height = `${Math.floor(h * k)}px`;
  node.style.visibility = "visible";
}

function fitPeer(node: HTMLImageElement) {
  const it = sideItems.value.find((p) => p.place === node.dataset.place)?.item;
  fitBox(node, it?.w || node.naturalWidth, it?.h || node.naturalHeight);
}

function fit() {
  if (pic.w) pic.base = baseFor(pic.w, pic.h);
  const v = video.value;
  if (v && isVideo.value) fitBox(v, pic.w, pic.h);
  for (const el of stage.value?.querySelectorAll<HTMLImageElement>(".lb-peer") ?? []) fitPeer(el);
}

// 超出屏幕的方向最多拖到图的边贴着屏幕边，再往外拖没有意义（以前能把图整个拖出去找不回来）；
// 没超出的方向图整个在屏幕里，这里就把它拉回正中
function clampPan() {
  const box = stage.value?.getBoundingClientRect();
  if (!zoomable() || !box) return;
  const maxX = Math.max(0, (pic.w * shown() - box.width) / 2);
  const maxY = Math.max(0, (pic.h * shown() - box.height) / 2);
  Z.x = Math.max(-maxX, Math.min(maxX, Z.x));
  Z.y = Math.max(-maxY, Math.min(maxY, Z.y));
}

function fitted() {
  return Math.abs(Z.scale - 1) <= 0.001;
}

// 图现在哪个方向超出了屏幕：超出的方向拖是平移，没超出的方向拖是换张 / 下滑关
function spill(): { x: boolean; y: boolean } {
  const box = stage.value?.getBoundingClientRect();
  if (!zoomable() || !box) return { x: false, y: false };
  return { x: pic.w * shown() > box.width + 1, y: pic.h * shown() > box.height + 1 };
}

function draw() {
  if (!tc || !pic.w) return;
  const s = pic.base * V.scale;
  tc.setView(s, pic.w / 2 - V.x / s, pic.h / 2 - V.y / s);
}

/** 画布上的视图追到 Z：手势跟手直接到，一下跳过去的缓动着过去 */
function follow(ease: boolean) {
  cancelAnimationFrame(tween);
  if (!ease) {
    Object.assign(V, { scale: Z.scale, x: Z.x, y: Z.y });
    draw();
    return;
  }
  const from = { ...V };
  const t0 = performance.now();
  const frame = (t: number) => {
    const k = Math.min(1, (t - t0) / EASE_MS);
    const e = 1 - (1 - k) ** 3;
    V.scale = from.scale + (Z.scale - from.scale) * e;
    V.x = from.x + (Z.x - from.x) * e;
    V.y = from.y + (Z.y - from.y) * e;
    draw();
    if (k < 1) tween = requestAnimationFrame(frame);
  };
  tween = requestAnimationFrame(frame);
}

function applyZoom(ease = false) {
  const node = media();
  const zoom = zoomable();
  // 先读尺寸再写位移，免得每一帧都逼浏览器重算样式
  const over = spill();
  zoomPct.value = zoom && !fitted() ? Math.max(1, Math.round(shown() * 100)) : 0;
  zoomOut.value = Z.scale < 1;
  native.value = pic.base > 0.999;
  if (zoom && !isVideo.value) follow(ease);
  // 画布换张不重建，藏着的时候（在看视频）位移也跟着走，换回图片时不会从旁边滑回来
  const shift = SWIPE.x || SWIPE.y ? `translate(${SWIPE.x}px, ${SWIPE.y}px)` : "";
  if (canvas.value) canvas.value.style.transform = shift;
  // 视频：先挪到位再以中心缩放（中心就是 Z.x、Z.y 那一点）
  if (video.value) {
    video.value.style.transform = fitted() && !Z.x && !Z.y ? shift
      : `translate(${SWIPE.x + Z.x}px, ${SWIPE.y + Z.y}px) scale(${Z.scale})`;
  }
  if (node) {
    node.classList.toggle("zoomed", over.x || over.y);   // 超出屏幕才是拖着看（手形）
    node.classList.toggle("grabbing", Z.dragging);
  }
  // 左右两张跟当前这张同一条带子：差一整屏，拖的时候一起走
  const box = stage.value;
  if (box) {
    box.classList.toggle("pan", Z.dragging);
    if (paging.value) {
      const w = box.clientWidth;
      for (const el of box.querySelectorAll<HTMLElement>(".lb-peer")) {
        el.style.transform = `translate(${SWIPE.x + (el.dataset.place === "prev" ? -w : w)}px, 0)`;
      }
    }
  }
  // 往下拖着关的时候背景跟着变淡，松手前就知道会发生什么
  if (root.value) root.value.style.backgroundColor = SWIPE.y > 0 ? `rgba(5, 5, 6, ${Math.max(0.35, 1 - SWIPE.y / 400)})` : "";
}

function resetZoom(ease = false) {
  Object.assign(Z, { scale: 1, x: 0, y: 0, dragging: false });
  Object.assign(SWIPE, { x: 0, y: 0 });
  paging.value = false;
  applyZoom(ease);
}

// 左右两张挂上 DOM 之后再摆一次（缓存里的图可能已经有尺寸，load 不再来）
watch(paging, (on) => {
  if (!on) return;
  nextTick(() => { fit(); applyZoom(); });
});

function stageCenter() {
  const r = stage.value!.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

// 放大时以光标为锚点：光标底下的那个点缩放前后停在原地（按 Z 算，不按正在缓动的那一帧，
// 滚得比缓动快也不漂）；没超出屏幕的方向 clampPan 会把图拉回正中
function zoomAt(clientX: number, clientY: number, factor: number) {
  if (!zoomable()) return;
  let next = Math.min(maxScale(), Math.max(MIN, Z.scale * factor));
  if (Math.abs(next - 1) < 0.001) next = 1;   // 乘除 1.18 攒下的误差：回到默认大小就是正好 1
  if (next === Z.scale) return;
  const c = stageCenter();
  const k = next / Z.scale;
  Z.x -= (clientX - (c.x + Z.x)) * (k - 1);
  Z.y -= (clientY - (c.y + Z.y)) * (k - 1);
  Z.scale = next;
  clampPan();
  applyZoom(true);
}

// 不在默认大小就回去；在默认大小就以这一点为锚放大到 250%（大图直接放到原图像素）
function toggleZoom(clientX: number, clientY: number) {
  if (!fitted()) resetZoom(true);
  else zoomAt(clientX, clientY, Math.max(2.5, 1 / pic.base));
}

async function bitmapOf(url: string): Promise<ImageBitmap> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status}`);
  return createImageBitmap(await res.blob());
}

/** 开一张图：先按记着的尺寸摆好、垫上缩略图（作品流里看过，缓存里有），瓦片几何到了再接上瓦片；
 *  参考图没有瓦片，直接画整张（它自己就是占位图） */
async function openImage(it: ViewerItem) {
  const gen = ++opening;
  pic.w = it.w ?? 0;
  pic.h = it.h ?? 0;
  missing.value = -1;
  const tiled = Boolean(it.tiles || it.live);
  tc?.setImage(pic.w, pic.h, tiled);
  const sized = () => {
    dims.value = `${pic.w} × ${pic.h}`;
    fit();
    clampPan();
    applyZoom();
  };
  if (pic.w) sized();
  const still = it.thumb ?? it.url;
  if (still) {
    bitmapOf(still).then((bitmap) => {
      if (gen !== opening) return bitmap.close();
      if (!pic.w) {
        pic.w = bitmap.width;
        pic.h = bitmap.height;
        tc?.setImage(pic.w, pic.h, tiled);
        sized();
      }
      tc?.setPlaceholder(bitmap);
    }).catch(() => {});
  }
  if (it.live) return openLive(it.live, gen, sized);
  if (!it.tiles) return;
  try {
    const source = await mediaTiles(it.tiles);
    if (gen !== opening) return;
    pic.w = source.meta.width;
    pic.h = source.meta.height;
    tc?.setSource(source);
    sized();
  } catch (err) {
    if (gen === opening) ui.toast(`这张图打不开：${(err as Error).message}`, "bad");
  }
}

// ── 逐块点亮 ──
// 在拼的分块放大：主层是服务端拼到哪儿的瓦片（还没拼的地方透明），下面垫原图的瓦片（按放大倍数拉大）。
// 每拼好一块（事件流推来 blocks.done），画布重取它盖住的那些瓦片；跑完原地换成成品，失败、取消了就拿掉这张
const liveJob = computed(() => (item.value?.live ? jobs.byId(item.value.live) ?? null : null));
let litBlocks = 0;   // 画布上的瓦片已经算上了前几块

async function openLive(id: string, gen: number, sized: () => void) {
  const base = jobs.byId(id)?.blocks?.base;
  try {
    const [source, under] = await Promise.all([liveTiles(id), base ? mediaTiles(tilesOf(base)!) : null]);
    if (gen !== opening) return;
    litBlocks = jobs.byId(id)?.blocks?.done ?? 0;
    if (under) tc?.setUnderlay(under, source.meta.width / under.meta.width);
    tc?.setSource(source);
    sized();
  } catch (err) {
    console.warn("分块放大打不开", err);   // 多半是刚好拼完了：下面换成成品
  }
}

function blockRect(b: Blocks, i: number): [number, number, number, number] {
  const n = b.cols.length;
  return [b.cols[i % n], b.rows[Math.floor(i / n)], b.tile[0], b.tile[1]];
}

watch(() => liveJob.value?.blocks?.done, (done) => {
  const b = liveJob.value?.blocks;
  if (!b || done === undefined || done <= litBlocks) return;
  const rects = Array.from({ length: done - litBlocks }, (_, k) => blockRect(b, litBlocks + k));
  litBlocks = done;
  tc?.refresh(rects);
});

watch(() => liveJob.value?.status, (status) => {
  const job = liveJob.value;
  if (!job || status === "queued" || status === "running") return;
  if (status !== "done" || !job.media.length) return dropCurrent();
  const { items, index } = state.value;
  ui.viewer = { items: items.map((x, i) => (i === index ? acts.viewerItem(job) : x)), index };
});

function videoLoaded() {
  const v = video.value;
  if (!v) return;
  pic.w = v.videoWidth;
  pic.h = v.videoHeight;
  dims.value = pic.w ? `${pic.w} × ${pic.h}` : "";
  fit();
  clampPan();
  applyZoom();
}

watch(item, (it) => {
  dims.value = "";
  purgeArm.armed.value = false;
  pic.w = 0;
  nextTick(() => {
    resetZoom();
    if (it?.kind === "image") return openImage(it);
    opening++;                    // 视频：上一张图还在路上的几何、占位图作废（不然尺寸会写成那张图的）
    tc?.setImage(0, 0, false);    // 画布藏着，上一张的瓦片先放掉
  });
  // 预读左右两张的缩略图，滑过去不用等
  const { items, index } = state.value;
  for (const n of [items[index - 1], items[index + 1]]) if (n) new Image().src = n.thumb ?? n.url;
  if (!it) close();
}, { immediate: true });

function close() {
  ui.viewer = null;
}

function step(delta: number) {
  const next = state.value.index + delta;
  if (next < 0 || next >= state.value.items.length) { resetZoom(); return; }   // 到头了，回弹
  ui.viewer = { items: state.value.items, index: next };
}

// 托盘改完接着看：还停在这一排的第 index 张（删了最后一张就往前退，这排空了从头看）；托盘空了就关
function showRefs(lane: number, index: number) {
  tray.view(lane, Math.min(index, useRefs(lane).items.length - 1));
}

// 当前这张从这一串里拿掉，停在下一张（最后一张就往前退）；拿完了就关
function dropCurrent() {
  const items = state.value.items.filter((_, i) => i !== state.value.index);
  if (!items.length) return close();
  ui.viewer = { items, index: Math.min(state.value.index, items.length - 1) };
}

// 截下视频停着的当前帧（原尺寸 PNG），跟图片「当参考图」一样关掉查看器、放进托盘、焦点给描述框
async function grabFrame() {
  const v = video.value;
  if (!v?.videoWidth) return;
  v.pause();
  const [c, ctx] = newCanvas({ w: v.videoWidth, h: v.videoHeight });
  ctx.drawImage(v, 0, 0);
  const stem = (item.value.url.split("/").pop() ?? "").replace(/\.\w+$/, "") || "frame";
  const name = `${stem}_${v.currentTime.toFixed(2)}s.png`;
  const target = tray.active[0] ?? useRefs();
  close();
  try {
    target.addFrame(new File([await toBlob(c)], name, { type: "image/png" }));
  } catch (err) {
    ui.toast(`当前帧没截下来：${(err as Error).message}`, "bad");
  }
}

function act(a: string) {
  if (a === "frame") return grabFrame();
  const it = item.value;
  if (it.trash) {
    const job = trash.list.find((j) => j.id === it.job);
    if (!job) return;
    if (a === "restore") {
      trash.restore(job);
      dropCurrent();
    } else if (a === "purge") {
      purgeArm.press(() => {
        trash.purge(job);
        dropCurrent();
      });
    }
    return;
  }
  if (it.ref !== undefined) {
    const lane = useRefs(it.lane);
    if (a === "unref") {
      lane.remove(it.ref);
      showRefs(lane.lane, it.ref);
    } else if (a === "refleft" || a === "refright") {
      const to = a === "refleft" ? it.ref - 1 : it.ref + 1;
      lane.move(it.ref, a === "refleft" ? to : to + 1);   // move 的落点是「插到谁前面」
      showRefs(lane.lane, to);
    } else if (a === "refswap") {
      const other = tray.active.find((l) => l.lane !== lane.lane);
      if (other && tray.transfer({ lane: lane.lane, index: it.ref }, other.lane)) showRefs(other.lane, other.items.length - 1);
    } else if (a === "reftoken") {
      const token = lane.token(it.ref);
      close();
      if (token) composer.insertText(token, promptBox()?.selectionStart ?? null);
    }
    return;
  }
  const job = it.job ? jobs.byId(it.job) : null;
  if (!job) return;
  if (a === "delete") {
    acts.run(a, job);
    return dropCurrent();
  }
  // 下载、3D 查看（盖在上面）不关；其余都是回输入条（或者进编辑器）接着弄
  if (a !== "download" && !a.startsWith("download:") && a !== "view3d") close();
  acts.run(a, job);
}

function togglePlay() {
  const v = video.value;
  if (!v) return;
  if (v.paused) v.play().catch(() => {});
  else v.pause();
}

// ── 显隐 ──
// 桌面：鼠标一动轻控件就亮，静止 2 秒淡掉；在底部感应区（视频的控件条也在底下，区大一点；
// 信息栏、控件条上面也算）停 120ms 才出信息栏，路过不出；离开 700ms 后收起，鼠标出窗口同样
const T = { idle: 0, show: 0, hide: 0 };

function wake() {
  awake.value = true;
  clearTimeout(T.idle);
  T.idle = window.setTimeout(() => { awake.value = false; }, 2000);
}

function showSoon() {
  clearTimeout(T.hide);
  T.hide = 0;
  if (!dock.value && !T.show) T.show = window.setTimeout(() => { T.show = 0; dock.value = true; }, 120);
}

function hideSoon() {
  clearTimeout(T.show);
  T.show = 0;
  if (dock.value && !T.hide) T.hide = window.setTimeout(() => { T.hide = 0; dock.value = false; }, 700);
}

function hover(e: PointerEvent) {
  if (e.pointerType !== "mouse" || G.pts.size) return;   // 触屏走单击；按着拖图的时候不算
  wake();
  const zone = isVideo.value ? 200 : 160;
  const over = e.target instanceof Element && e.target.closest(".lb-dock, .lb-ctrl");
  if (e.clientY >= window.innerHeight - zone || over) showSoon();
  else hideSoon();
}

// 焦点走到按钮上（Tab）轻控件也亮；打开时焦点先放在查看器本身，那一下不算
function focused(e: FocusEvent) {
  if (e.target !== root.value) wake();
}

// Tab 走进信息栏的按钮：露出来；焦点离开信息栏，跟鼠标离开一样收起
function dockFocused() {
  clearTimeout(T.hide);
  T.hide = 0;
  dock.value = true;
}

function dockBlurred(e: FocusEvent) {
  if (!(e.currentTarget as Element).contains(e.relatedTarget as Node | null)) hideSoon();
}

// ── 手势 ──
// 滚轮以光标为锚点缩放；双击默认大小 ↔ 250%、点画面外面关、点视频播放 / 暂停。
// 按下拖过 8px 定这一拖干什么：图超出屏幕就平移（只是上下超出、又是横着拖的不算）；没超出时横着拖是整页拖
// （旁边一张跟着进来，松手过约两成屏或较快就换张，到头回弹），触屏竖着往下拖是关掉。
// 触屏另有双指缩放（以两指中点为锚，松手比默认小或只大一点就回弹）、点一下收起 / 放出信息栏。
interface Start { x: number; y: number; t: number; zx: number; zy: number; dist: number; scale: number }
const G = {
  pts: new Map<number, { x: number; y: number }>(),
  mode: null as "one" | "pinch" | null,
  start: { x: 0, y: 0, t: 0, zx: 0, zy: 0, dist: 1, scale: 1 } as Start,
  moved: false, lastTap: 0, tapX: 0, tapY: 0, tapTimer: 0, touch: false,
  // 这一拖干什么，过了 8px 定下就不变，免得斜着拖又换页又往下关；none 是鼠标竖着拖没超出的图
  drag: "" as "" | "pan" | "page" | "pull" | "none",
  origin: 0,                    // 按下时画面已经偏了多少（翻页动画被按住接着拖）
};
let swipeGen = 0;   // 新的一拖让还没播完的翻页作废

function pinchOf() {
  const [a, b] = [...G.pts.values()];
  return { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function beginOne(x: number, y: number) {
  G.mode = "one";
  G.drag = "";
  G.origin = SWIPE.x;
  G.start = { ...G.start, x, y, t: Date.now(), zx: Z.x, zy: Z.y };
}

// 翻页进行中按住：读的是正在过渡的那一帧，不是终点，这样接着拖不会跳
function visualX(): number {
  const node = media();
  if (!node) return 0;
  const t = getComputedStyle(node).transform;
  if (!t || t === "none") return 0;
  return new DOMMatrix(t).m41;
}

// 拖出这一头：越拉越沉，松手弹回去
function resist(over: number): number {
  const a = Math.abs(over);
  return Math.sign(over) * (a * 0.32) / (1 + a / 220);
}

function trackX(dx: number): number {
  const raw = G.origin + dx;
  const w = stage.value?.clientWidth || 1;
  const i = state.value.index;
  const n = state.value.items.length;
  const min = i >= n - 1 ? 0 : -w;
  const max = i <= 0 ? 0 : w;
  if (raw > max) return max + resist(raw - max);
  if (raw < min) return min + resist(raw - min);
  return raw;
}

// 这一点在不在画面上：按图（视频）缩放平移后摆在哪儿算
function onMedia(x: number, y: number): boolean {
  if (!pic.w || !stage.value) return false;
  const c = stageCenter();
  const half = shown() / 2;
  return Math.abs(x - (c.x + Z.x + SWIPE.x)) <= pic.w * half && Math.abs(y - (c.y + Z.y + SWIPE.y)) <= pic.h * half;
}

function tapped(e: PointerEvent) {
  if (e.pointerType === "mouse") {
    // 按坐标判断：按下时 stage 抓了指针，抬起的 target 总是 stage（以前拿 target 判断，点图也会关）
    if (!onMedia(e.clientX, e.clientY)) close();
    else if (isVideo.value) togglePlay();
    return;
  }
  const now = Date.now();
  if (now - G.lastTap < 300 && Math.hypot(e.clientX - G.tapX, e.clientY - G.tapY) < 40) {
    clearTimeout(G.tapTimer);
    G.lastTap = 0;
    if (zoomable()) toggleZoom(e.clientX, e.clientY);
    return;
  }
  G.lastTap = now;
  G.tapX = e.clientX;
  G.tapY = e.clientY;
  G.tapTimer = window.setTimeout(() => { dock.value = !dock.value; }, 300);   // 等等看是不是双击
}

function down(e: PointerEvent) {
  if (e.pointerType === "mouse" && e.button !== 0) return;
  G.touch = e.pointerType !== "mouse";
  if (!G.touch) wake();
  // 先把过渡停在眼前这一帧，再关掉过渡，接着拖才不会跳到终点（横向超出屏幕时这一拖是平移，不碰翻页）
  if (!spill().x) {
    swipeGen++;
    SWIPE.x = visualX();
    SWIPE.y = 0;
    applyZoom();
  }
  const el = stage.value!;
  el.setPointerCapture(e.pointerId);
  el.classList.remove("settle");
  el.classList.add("live");   // 手指跟着走的时候不能有过渡，不然拖起来发黏
  G.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (G.pts.size === 1) {
    G.moved = false;
    beginOne(e.clientX, e.clientY);
  } else if (G.pts.size === 2 && zoomable()) {
    const p = pinchOf();
    G.mode = "pinch";
    G.moved = true;
    paging.value = false;
    Object.assign(SWIPE, { x: 0, y: 0 });
    G.start = { ...G.start, dist: p.dist, x: p.x, y: p.y, scale: Z.scale, zx: Z.x, zy: Z.y };
  }
  e.preventDefault();
}

function move(e: PointerEvent) {
  if (!G.pts.has(e.pointerId)) return;
  G.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (G.mode === "pinch" && G.pts.size >= 2) {
    const p = pinchOf();
    const c = stageCenter();
    const next = Math.min(maxScale(), Math.max(MIN, G.start.scale * p.dist / G.start.dist));
    // 起手时两指中点底下的那个点，缩放过程中一直跟着两指中点走
    Z.x = (p.x - c.x) - ((G.start.x - c.x - G.start.zx) / G.start.scale) * next;
    Z.y = (p.y - c.y) - ((G.start.y - c.y - G.start.zy) / G.start.scale) * next;
    Z.scale = next;
    clampPan();
    applyZoom();
    return;
  }
  if (G.mode !== "one") return;
  const dx = e.clientX - G.start.x;
  const dy = e.clientY - G.start.y;
  const far = Math.hypot(dx, dy) > 8;
  if (far) G.moved = true;
  if (!G.drag) {
    if (!far) return;   // 双指抬起一根时 moved 已经是 true，也要等剩下那根走出 8px 再定
    const s = spill();
    const across = Math.abs(dx) >= Math.abs(dy);
    G.drag = s.x || (s.y && !across) ? "pan" : across ? "page" : G.touch ? "pull" : "none";
  }
  if (G.drag === "pan") {
    Z.x = G.start.zx + dx;
    Z.y = G.start.zy + dy;
    Z.dragging = true;
    clampPan();
    applyZoom();
  } else if (G.drag === "page") {
    SWIPE.x = trackX(dx);
    SWIPE.y = 0;
    Z.dragging = true;
    if (!paging.value && state.value.items.length > 1) paging.value = true;
    applyZoom();
  } else if (G.drag === "pull") {
    SWIPE.x = 0;
    SWIPE.y = Math.max(0, dy);
    applyZoom();
  }
}

function end(e: PointerEvent) {
  if (!G.pts.has(e.pointerId)) return;
  G.pts.delete(e.pointerId);
  if (G.pts.size) {
    if (G.mode === "pinch" && G.pts.size === 1) {
      const [rest] = [...G.pts.values()];
      beginOne(rest.x, rest.y);   // 抬起一根手指，剩下那根接着拖
    }
    return;
  }
  stage.value?.classList.remove("live");
  const mode = G.mode;
  G.mode = null;
  Z.dragging = false;
  // 手指都抬起来时比默认小（捏小了看全貌）或只大一点点：回弹到默认大小。两指一起抬也是一根一根报上来的，
  // 所以在这里统一判断。手机上看小图没意义，也免得跟下滑关掉打架
  if (G.touch && !fitted() && Z.scale < 1.05) return resetZoom(true);
  if (mode !== "one") return applyZoom();
  const dx = e.clientX - G.start.x;
  const dy = e.clientY - G.start.y;
  if (e.type === "pointercancel") {
    Object.assign(SWIPE, { x: 0, y: 0 });
    paging.value = false;
    return applyZoom();
  }
  // 没拖动才算点。翻页滑到一半被按住、又马上松开：按停住的位置决定滑完还是弹回，不当成点一下
  if (!G.moved && Math.abs(G.origin) < 1 && Math.abs(SWIPE.y) < 1 && Date.now() - G.start.t < 400) {
    paging.value = false;
    applyZoom();
    return tapped(e);
  }
  if (G.drag === "pull") {
    SWIPE.x = 0;
    if (dy > 90 && dy > Math.abs(dx) * 1.2) return close();
    SWIPE.y = 0;
    return applyZoom();
  }
  // 翻页滑到一半被按住：没拖开（或者这一拖只是平移）也要按停住的位置滑完或弹回
  if (G.drag === "page" || Math.abs(SWIPE.x) > 1) return settlePage();
  applyZoom();
}

// 松手：过了约两成屏，或者拖得比较快，就滑到旁边那张；否则弹回。滑到位再换，画面不跳
function settlePage() {
  const width = stage.value?.clientWidth || 1;
  const x = SWIPE.x;
  const dir = x < 0 ? 1 : x > 0 ? -1 : 0;
  const n = state.value.items.length;
  const i = state.value.index;
  const can = dir === 1 ? i < n - 1 : dir === -1 && i > 0;
  const elapsed = Math.max(1, Date.now() - G.start.t);
  const far = Math.abs(x) > Math.min(120, width * 0.18);
  const flick = G.moved && elapsed > 40 && Math.abs(x) > 36 && Math.abs(x) / elapsed > 0.65;
  glide(can && (far || flick) ? (dir > 0 ? -width : width) : 0, can && (far || flick) ? dir : 0);
}

function glide(toX: number, dir: number) {
  const gen = ++swipeGen;
  const el = stage.value;
  el?.classList.remove("live");
  void el?.offsetWidth;   // 先把拖住的那一帧定下来，后面改位移才有过渡，不会直接跳
  el?.classList.add("settle");
  const from = SWIPE.x;
  SWIPE.x = toX;
  SWIPE.y = 0;
  applyZoom();
  let done = false;
  const finish = () => {
    if (done || gen !== swipeGen) return;
    done = true;
    if (!dir) {
      paging.value = false;
      el?.classList.remove("settle");
      return;
    }
    // 旁边那张已经滑到正中：同一帧换成它，过渡关掉，才看不出交接。画布不重建，位移要在过渡关着的时候
    // 归零、生效了再开过渡，不然新图会从旁边滑回正中
    el?.classList.add("live");
    el?.classList.remove("settle");
    paging.value = false;
    step(dir);
    resetZoom();
    nextTick(() => {
      void el?.offsetWidth;
      el?.classList.remove("live");
    });
  };
  if (Math.abs(from - toX) < 0.5) return finish();
  const node = media();
  const onEnd = (ev: Event) => {
    const te = ev as TransitionEvent;
    if (te.target === node && te.propertyName === "transform") finish();
  };
  node?.addEventListener("transitionend", onEnd);
  window.setTimeout(() => {
    node?.removeEventListener("transitionend", onEnd);
    finish();
  }, 500);
}

function wheel(e: WheelEvent) {
  if (!zoomable()) return;
  e.preventDefault();
  zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.18 : 1 / 1.18);
}

function dbl(e: MouseEvent) {
  // 触屏的双击上面自己认了（浏览器补发的 dblclick 不算），这里只管鼠标
  if (G.touch || !zoomable()) return;
  e.preventDefault();
  toggleZoom(e.clientX, e.clientY);
}

function key(e: KeyboardEvent) {
  if (e.key === "Escape") return close();
  if (e.key === "Delete" && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const target = e.target;
    if (target instanceof HTMLElement && target.closest("input, textarea, [contenteditable='true']")) return;
    const actId = item.value?.job ? "delete" : item.value?.ref !== undefined ? "unref" : "";
    if (actId && buttons.value.some((a) => a.act === actId)) {
      e.preventDefault();
      act(actId);
    }
    return;
  }
  if (e.key === "ArrowLeft") return step(-1);
  if (e.key === "ArrowRight") return step(1);
  const v = video.value;
  if (!v || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === " ") {
    e.preventDefault();   // 焦点停在按钮上也是播放 / 暂停，不让空格去按那个按钮
    if (!e.repeat) togglePlay();
  } else if (e.key === "m" || e.key === "M") {
    v.muted = !v.muted;
  }
}

function resized() {   // 手机转屏
  fit();
  clampPan();
  applyZoom();
}

onMounted(() => {
  tc = new TileCanvas(canvas.value!);
  tc.onDrawn = (n) => { missing.value = n; };
  draw();
  document.addEventListener("keydown", key);
  window.addEventListener("resize", resized);
  if (HOVER?.matches) wake();
  // 焦点放进来：不然 Tab 先走到后面被挡住的页面上，走不进信息栏
  root.value?.focus({ preventScroll: true });
});

onBeforeUnmount(() => {
  document.removeEventListener("keydown", key);
  window.removeEventListener("resize", resized);
  clearTimeout(G.tapTimer);
  for (const id of Object.values(T)) clearTimeout(id);
  cancelAnimationFrame(tween);
  tc?.destroy();
});
</script>

<template>
  <div ref="root" class="lightbox" :class="{ lit, dock, video: isVideo }" role="dialog" aria-modal="true" aria-label="预览"
       tabindex="-1" @pointermove="hover" @pointerleave="$event.pointerType === 'mouse' && hideSoon()" @focusin="focused">
    <div ref="stage" class="lb-stage" @wheel="wheel" @pointerdown="down" @pointermove="move" @pointerup="end"
         @pointercancel="end" @dblclick="dbl">
      <!-- 图片：一块铺满舞台的画布，一直在（换张不重建，缓存、尺寸都接着用）；视频的时候藏起来 -->
      <canvas v-show="!isVideo" ref="canvas" class="lb-canvas" :data-missing="missing" :aria-label="item?.title"
              role="img"></canvas>
      <!-- 打开就自动播放、循环、有声（打开这一下是用户点的，浏览器允许）；控件自己画 -->
      <video v-if="item && isVideo" ref="video" :key="item.url" :src="item.url" autoplay loop playsinline
             @loadedmetadata="videoLoaded"></video>
      <!-- 翻页时左右两张：作品流里的缩略图（缓存里有），按原图尺寸摆 -->
      <template v-if="paging">
        <img v-for="peer in sideItems" :key="peer.place + peer.item.url" class="lb-peer" :data-place="peer.place"
             :src="peer.item.thumb ?? peer.item.url" alt="" draggable="false"
             @load="fitPeer($event.target as HTMLImageElement)" />
      </template>
    </div>
    <div class="lb-top">
      <span class="lb-count">{{ many ? `${state.index + 1} / ${state.items.length}` : "" }}</span>
      <button v-if="zoomPct" type="button" class="lb-zoom" :title="native ? '点一下回到原图大小' : '点一下回到适应屏幕'"
              @click="resetZoom(true)">
        <ZoomOut v-if="zoomOut" class="i" :size="14" :stroke-width="1.75" />
        <ZoomIn v-else class="i" :size="14" :stroke-width="1.75" />
        <b>{{ zoomPct }}%</b><small>{{ native ? "原大" : "适应" }}</small>
      </button>
      <button type="button" class="lb-close" title="关闭 (Esc)" aria-label="关闭" @click="close">
        <X class="i" :size="20" :stroke-width="2" />
      </button>
    </div>
    <template v-if="many">
      <button type="button" class="lb-nav prev" title="上一张 (←)" aria-label="上一张" :disabled="state.index === 0"
              @click="step(-1)">
        <ChevronLeft class="i" :size="22" :stroke-width="2" />
      </button>
      <button type="button" class="lb-nav next" title="下一张 (→)" aria-label="下一张"
              :disabled="state.index === state.items.length - 1" @click="step(1)">
        <ChevronRight class="i" :size="22" :stroke-width="2" />
      </button>
    </template>
    <ViewerDock v-if="item" :item="item" :dims="dims" :buttons="buttons" @act="act" @focusin="dockFocused"
                @focusout="dockBlurred" />
    <VideoControls v-if="video" :video="video" />
    <i class="lb-handle"></i>
  </div>
</template>
