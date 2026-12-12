<script setup lang="ts">
// 扩图：选往哪边扩、扩多少。只把原图和四边各扩几成交给服务端：补灰边、照指令补全、按原图分辨率贴回都在那边
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from "@lucide/vue";
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from "vue";
import { post } from "../lib/api";
import { loadImage, outpaintSize, type Pads, type Size, thumbnail } from "../lib/canvas";
import { useComposer } from "../stores/composer";
import { useUi } from "../stores/ui";
import type { Job, UploadInfo } from "../types";
import EditorShell from "./EditorShell.vue";

const props = defineProps<{ job: Job }>();
const ui = useUi();
const composer = useComposer();
const stage = ref<HTMLElement>();
const img = shallowRef<HTMLImageElement | null>(null);
const box = ref<Size>({ w: 0, h: 0 });
const sides = reactive({ l: true, r: true, t: false, b: false });
const amount = ref(0.5);
const busy = ref(false);
let observer: ResizeObserver | null = null;

const SIDES = [
  { id: "l", name: "左", icon: ArrowLeft },
  { id: "t", name: "上", icon: ArrowUp },
  { id: "b", name: "下", icon: ArrowDown },
  { id: "r", name: "右", icon: ArrowRight },
] as const;
const AMOUNTS = [{ v: 0.25, label: "一点 · 25%" }, { v: 0.5, label: "一半 · 50%" }];

// 四边各扩原图的几成；预览框按这个比例画，成品尺寸按服务端的算法算
const pads = computed<Pads>(() => {
  const f = (on: boolean) => (on ? amount.value : 0);
  return { left: f(sides.l), right: f(sides.r), top: f(sides.t), bottom: f(sides.b) };
});
const w0 = computed(() => img.value?.naturalWidth ?? 0);
const h0 = computed(() => img.value?.naturalHeight ?? 0);
const size = computed<Size>(() => (w0.value ? outpaintSize(w0.value, h0.value, pads.value) : { w: 0, h: 0 }));
const any = computed(() => sides.l || sides.r || sides.t || sides.b);

// 屏幕上的摆法：原图 + 扩出去的几块整个塞进画布区。左右两块占满整高，上下两块夹在原图正上、正下；
// 开关贴在原图那条边的中点，直接点边选方向
const geo = computed(() => {
  const p = pads.value;
  const k = w0.value ? Math.min(box.value.w / (w0.value * (1 + p.left + p.right)),
                                box.value.h / (h0.value * (1 + p.top + p.bottom))) : 0;
  const w = w0.value * k;   // 原图在屏幕上多大，四边各扩出去多少
  const h = h0.value * k;
  const [l, r, t, b] = [w * p.left, w * p.right, h * p.top, h * p.bottom];
  const H = t + h + b;
  const place = {           // 各边：扩出去那块 [左, 上, 宽, 高]，开关的中心 [x, y]
    l: { pad: [0, 0, l, H], dot: [l, t + h / 2] },
    r: { pad: [l + w, 0, r, H], dot: [l + w, t + h / 2] },
    t: { pad: [l, 0, w, t], dot: [l + w / 2, t] },
    b: { pad: [l, t + h, w, b], dot: [l + w / 2, t + h] },
  };
  return {
    frame: { width: `${l + w + r}px`, height: `${H}px` },
    img: rect([l, t, w, h]),
    sides: SIDES.map((s) => {
      const [x, y] = place[s.id].dot;
      return { ...s, on: sides[s.id], pad: rect(place[s.id].pad), dot: { left: `${x}px`, top: `${y}px` } };
    }),
  };
});

function rect([left, top, width, height]: number[]) {
  return { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` };
}

function close() {
  ui.editor = null;
}

function measure() {
  const r = stage.value?.getBoundingClientRect();
  if (r) box.value = { w: r.width, h: r.height };
}

async function done() {
  const im = img.value;
  if (!im || busy.value) return;
  if (!any.value) {
    ui.toast("先选往哪边扩", "bad");
    return;
  }
  busy.value = true;
  try {
    const [source, thumb] = await Promise.all([
      post<UploadInfo>("/api/uploads/from-media", { url: props.job.media[0].url }),
      thumbnail(im, { pads: pads.value }),
    ]);
    close();
    if (props.job.prompt) composer.prompt = props.job.prompt;   // 原来的描述告诉模型画面里是什么
    composer.enterEdit({ task: "outpaint", url: URL.createObjectURL(thumb), parent: props.job.id,
                         values: { source: source.id, ...pads.value } });
    ui.toast("选好了：描述写扩出来的部分要有什么（已填上原来的描述），回车开始");
  } catch (err) {
    ui.toast((err as Error).message, "bad");
  } finally {
    busy.value = false;
  }
}

onMounted(async () => {
  try {
    img.value = await loadImage(props.job.media[0].url);
  } catch {
    ui.toast("这张图读不出来", "bad");
    close();
    return;
  }
  measure();
  observer = new ResizeObserver(measure);
  if (stage.value) observer.observe(stage.value);
});

onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <EditorShell title="扩图" hint="点四边的箭头选往哪扩；原图一个像素都不动" :busy="busy" :ready="Boolean(img)" @done="done">
    <div ref="stage" class="ed-stage op-stage">
      <div v-if="img" class="op-frame" :style="geo.frame">
        <template v-for="s in geo.sides" :key="s.id">
          <div v-if="s.on" class="op-pad" :data-side="s.id" :style="s.pad"><span>往{{ s.name }}扩 {{ amount * 100 }}%</span></div>
        </template>
        <img class="op-img" :src="img.src" alt="" draggable="false" :style="geo.img" />
        <button v-for="s in geo.sides" :key="s.id" type="button" class="op-side" :class="{ on: s.on }" :data-side="s.id"
                :style="s.dot" :aria-pressed="s.on" :aria-label="`往${s.name}扩`" :title="s.on ? '不往这边扩' : '往这边扩'"
                @click="sides[s.id] = !sides[s.id]">
          <component :is="s.icon" class="i" :size="18" :stroke-width="2" />
        </button>
      </div>
    </div>
    <template #tools>
      <span class="ed-k">扩多少</span>
      <div class="seg">
        <button v-for="a in AMOUNTS" :key="a.v" type="button" :class="{ on: amount === a.v }" :aria-pressed="amount === a.v"
                @click="amount = a.v">{{ a.label }}</button>
      </div>
      <span class="ed-sep"></span>
      <span class="ed-size num">{{ w0 }} × {{ h0 }} → <b>{{ size.w }} × {{ size.h }}</b></span>
    </template>
  </EditorShell>
</template>
