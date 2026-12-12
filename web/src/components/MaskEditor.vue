<script setup lang="ts">
// 局部重绘：在图上涂出要改的地方。涂的是一张工作尺寸的蒙版画布；完成时原图原样转成上传，
// 蒙版导出成灰度图单独上传（白的是要改的），外扩、羽化、贴回都在服务端
import { Brush, BrushCleaning, Eraser, Undo2 } from "@lucide/vue";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from "vue";
import { post, upload } from "../lib/api";
import { loadImage, maskPng, type Size, thumbnail, workSize } from "../lib/canvas";
import { useComposer } from "../stores/composer";
import { useUi } from "../stores/ui";
import type { Job, UploadInfo } from "../types";
import EditorShell from "./EditorShell.vue";

const props = defineProps<{ job: Job }>();
const ui = useUi();
const composer = useComposer();
const stage = ref<HTMLElement>();
const mask = ref<HTMLCanvasElement>();
const img = shallowRef<HTMLImageElement | null>(null);
const size = ref<Size>({ w: 0, h: 0 });   // 工作尺寸（蒙版的像素）
const view = ref<Size>({ w: 0, h: 0 });   // 屏幕上显示多大
const BRUSH = { min: 8, max: 160 };       // 屏幕像素
const brush = ref(48);
const erase = ref(false);
const busy = ref(false);
const undo = shallowRef<ImageData[]>([]);
const ring = reactive({ x: 0, y: 0, show: false });
let last: { x: number; y: number } | null = null;
let observer: ResizeObserver | null = null;

// 滑杆左边涂紫的那段（原生滑杆在 Chromium 里画不出已走过的部分）
const fill = computed(() => `${((brush.value - BRUSH.min) / (BRUSH.max - BRUSH.min)) * 100}%`);

function ctx(): CanvasRenderingContext2D | null {
  return mask.value?.getContext("2d", { willReadFrequently: true }) ?? null;
}

function layout() {
  const box = stage.value?.getBoundingClientRect();
  if (!box || !size.value.w) return;
  const k = Math.min(box.width / size.value.w, box.height / size.value.h);
  view.value = { w: Math.floor(size.value.w * k), h: Math.floor(size.value.h * k) };
}

function close() {
  ui.editor = null;
}

function at(e: PointerEvent) {
  const r = mask.value!.getBoundingClientRect();
  const k = size.value.w / r.width;
  ring.x = e.clientX - r.left;
  ring.y = e.clientY - r.top;
  return { x: ring.x * k, y: ring.y * k, k };
}

function stroke(a: { x: number; y: number }, b: { x: number; y: number; k: number }) {
  const c = ctx();
  if (!c) return;
  c.globalCompositeOperation = erase.value ? "destination-out" : "source-over";
  c.strokeStyle = "#ff3d68";   // 蒙版红（不跟紫色图撞色），只管显示；导出蒙版看的是涂没涂（alpha），跟颜色无关
  c.lineWidth = brush.value * b.k;
  c.lineCap = "round";
  c.lineJoin = "round";
  c.beginPath();
  c.moveTo(a.x, a.y);
  c.lineTo(b.x + 0.01, b.y);
  c.stroke();
}

function down(e: PointerEvent) {
  const c = ctx();
  if (!c || !mask.value || busy.value) return;
  e.preventDefault();
  mask.value.setPointerCapture(e.pointerId);
  undo.value = [...undo.value.slice(-29), c.getImageData(0, 0, size.value.w, size.value.h)];
  const p = at(e);
  stroke(p, p);
  last = p;
}

function move(e: PointerEvent) {
  const p = at(e);
  ring.show = e.pointerType === "mouse";   // 触屏手指就是笔尖，不画圈
  if (!last) return;
  stroke(last, p);
  last = p;
}

function up() {
  last = null;
}

function back() {
  const snap = undo.value[undo.value.length - 1];
  if (!snap) return;
  ctx()?.putImageData(snap, 0, 0);
  undo.value = undo.value.slice(0, -1);
}

function clear() {
  const c = ctx();
  if (!c) return;
  undo.value = [...undo.value.slice(-29), c.getImageData(0, 0, size.value.w, size.value.h)];
  c.clearRect(0, 0, size.value.w, size.value.h);
}

async function done() {
  const c = ctx();
  if (!c || !img.value || !mask.value || busy.value) return;
  const alpha = c.getImageData(0, 0, size.value.w, size.value.h).data;
  let painted = false;
  for (let i = 3; i < alpha.length && !painted; i += 4) painted = alpha[i] > 0;
  if (!painted) {
    ui.toast("先涂出要改的地方", "bad");
    return;
  }
  busy.value = true;
  try {
    const [source, drawn, thumb] = await Promise.all([
      post<UploadInfo>("/api/uploads/from-media", { url: props.job.media[0].url }),
      maskPng(mask.value).then((blob) => upload(blob, "mask.png")),
      thumbnail(img.value, { mask: mask.value }),
    ]);
    close();
    composer.enterEdit({ task: "inpaint", url: URL.createObjectURL(thumb), parent: props.job.id,
                         values: { source: source.id, mask: drawn.id } });
    ui.toast("涂好了：写一句怎么改，回车开始");
  } catch (err) {
    ui.toast((err as Error).message, "bad");
  } finally {
    busy.value = false;
  }
}

function key(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key === "z") back();
}

onMounted(async () => {
  document.addEventListener("keydown", key);
  const media = props.job.media[0];
  try {
    img.value = await loadImage(media.url);
  } catch {
    ui.toast("这张图读不出来", "bad");
    close();
    return;
  }
  size.value = workSize(img.value.naturalWidth, img.value.naturalHeight);
  await nextTick();
  if (mask.value) {
    mask.value.width = size.value.w;
    mask.value.height = size.value.h;
  }
  layout();
  observer = new ResizeObserver(layout);
  if (stage.value) observer.observe(stage.value);
});

onBeforeUnmount(() => {
  document.removeEventListener("keydown", key);
  observer?.disconnect();
});
</script>

<template>
  <EditorShell title="局部重绘" hint="涂出要改的地方，涂好点完成" :busy="busy" :ready="Boolean(img)" @done="done">
    <div ref="stage" class="ed-stage">
      <div class="ed-canvas" :style="{ width: `${view.w}px`, height: `${view.h}px` }">
        <img v-if="img" :src="img.src" alt="" draggable="false" />
        <canvas ref="mask" class="ed-mask" @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="up"
                @pointerleave="ring.show = false"></canvas>
        <i v-if="ring.show" class="brush-ring"
           :style="{ left: `${ring.x}px`, top: `${ring.y}px`, width: `${brush}px`, height: `${brush}px` }"></i>
      </div>
    </div>
    <template #tools>
      <div class="seg">
        <button type="button" :class="{ on: !erase }" :aria-pressed="!erase" @click="erase = false">
          <Brush class="i" :size="16" :stroke-width="1.75" />画笔
        </button>
        <button type="button" :class="{ on: erase }" :aria-pressed="erase" @click="erase = true">
          <Eraser class="i" :size="16" :stroke-width="1.75" />橡皮
        </button>
      </div>
      <span class="ed-sep"></span>
      <label class="range ed-brush">
        <span class="k">笔刷</span>
        <input v-model.number="brush" class="ed-range" type="range" :min="BRUSH.min" :max="BRUSH.max" step="4"
               :style="{ '--p': fill }" />
        <output class="num">{{ brush }}</output>
      </label>
      <span class="ed-sep"></span>
      <button type="button" class="ib ed-undo" title="撤销（Ctrl+Z）" aria-label="撤销" :disabled="!undo.length" @click="back">
        <Undo2 class="i" :size="18" :stroke-width="1.75" />
      </button>
      <button type="button" class="ib" title="清空" aria-label="清空" @click="clear">
        <BrushCleaning class="i" :size="18" :stroke-width="1.75" />
      </button>
      <span class="ed-sep"></span>
      <span class="ed-size num" title="蒙版的工作尺寸">{{ size.w }} × {{ size.h }}</span>
    </template>
  </EditorShell>
</template>
