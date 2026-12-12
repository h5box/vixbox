<script setup lang="ts">
// 拖文件进来：整页压暗给反馈。落在输入卡片上当参考图（几排的进第一排还有空的，跟粘贴一样），
// 落在别处加到作品库（图片、视频原样存一份）。查看器、编辑器、参数单开着时输入区被盖住，落哪儿都进作品库。
// dragenter / dragleave 会在子元素之间反复触发，用计数抵消，不然蒙层会闪
import { Ban, FolderInput, ImageDown } from "@lucide/vue";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { EDIT_NAMES } from "../lib/format";
import { useComposer } from "../stores/composer";
import { useJobs } from "../stores/jobs";
import { useTray } from "../stores/refs";
import { useUi } from "../stores/ui";

const composer = useComposer();
const jobs = useJobs();
const tray = useTray();
const ui = useUi();
const shown = ref(false);
const card = ref<DOMRect | null>(null);   // 输入卡片在屏幕上的框，落在这里面当参考图
const onCard = ref(false);
let depth = 0;

const name = computed(() => composer.model?.short || composer.model?.label || "当前模型");
// 放进哪一排：第一排还放得下就第一排，不然下一排有空的（跟 tray.addFiles 一样）
const lane = computed(() => tray.active.find((l) => l.items.length < l.cap) ?? null);
const tip = computed(() => {
  const l = lane.value;
  if (l) return { title: `松开当${l.what}`, sub: `还能放 ${l.cap - l.items.length} 张 · PNG / JPEG / WebP` };
  if (composer.task !== "generate") return { title: `${EDIT_NAMES[composer.task]}时不收参考图`, sub: "" };
  if (!tray.active.length) return { title: `${name.value} 不支持参考图`, sub: "" };
  return { title: "已经放满了", sub: `${name.value} 最多 ${tray.active.map((x) => `${x.cap} 张${x.what}`).join("、")}` };
});
// 作品库那张卡摆在输入卡片上面那块的正中
const above = computed(() => (card.value ? { bottom: `${window.innerHeight - card.value.top}px` } : {}));
const box = computed(() => {
  const r = card.value;
  return r ? { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` } : {};
});

function hasFiles(e: DragEvent): boolean {
  return [...(e.dataTransfer?.types ?? [])].includes("Files");
}

function cardRect(): DOMRect | null {
  if (ui.viewer || ui.editor || ui.sheet) return null;
  return document.querySelector(".cmp-card")?.getBoundingClientRect() ?? null;
}

function inside(e: DragEvent): boolean {
  const r = card.value;
  return Boolean(r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom);
}

function enter(e: DragEvent) {
  if (!hasFiles(e)) return;
  e.preventDefault();
  if (!depth) card.value = cardRect();
  depth += 1;
  shown.value = true;
  onCard.value = inside(e);
}

function over(e: DragEvent) {
  if (!hasFiles(e)) return;
  e.preventDefault();
  onCard.value = inside(e);
}

function leave(e: DragEvent) {
  if (!hasFiles(e)) return;
  depth = Math.max(0, depth - 1);
  if (!depth) shown.value = false;
}

function drop(e: DragEvent) {
  if (!hasFiles(e)) return;
  e.preventDefault();
  depth = 0;
  shown.value = false;
  card.value = cardRect();
  const files = [...(e.dataTransfer?.files ?? [])];
  if (!inside(e)) jobs.importFiles(files);
  else if (lane.value) tray.addFiles(files);
  else ui.toast(tip.value.title, "bad");
}

onMounted(() => {
  window.addEventListener("dragenter", enter);
  window.addEventListener("dragover", over);
  window.addEventListener("dragleave", leave);
  window.addEventListener("drop", drop);
});

onBeforeUnmount(() => {
  window.removeEventListener("dragenter", enter);
  window.removeEventListener("dragover", over);
  window.removeEventListener("dragleave", leave);
  window.removeEventListener("drop", drop);
});
</script>

<template>
  <div v-if="shown" class="drop-veil">
    <div class="drop-gal" :style="above">
      <div class="drop-card" :class="{ hot: !onCard }">
        <FolderInput :size="26" class="i" />
        <b>松开加到作品库</b>
        <small>原样存一份 · 图片 PNG / JPEG / WebP、视频 MP4 / WebM</small>
      </div>
    </div>
    <div v-if="card" class="drop-cmp" :class="{ hot: onCard, bad: !lane }" :style="box">
      <Ban v-if="!lane" :size="20" class="i" />
      <ImageDown v-else :size="20" class="i" />
      <b>{{ tip.title }}</b>
      <small v-if="tip.sub">{{ tip.sub }}</small>
    </div>
  </div>
</template>
