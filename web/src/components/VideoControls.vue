<script setup lang="ts">
// 查看器里视频的控件条：自己画，不用原生 controls（原生的进度条贴底，被信息栏挡住就拖不动）。
// 显隐跟轻控件走（MediaViewer 的 .lit），暂停时常驻；收起时最底下留一道 2px 的进度细线。
// 空格、M 两个快捷键在 MediaViewer 里直接改视频，这里只照着视频自己的状态画。
import { Pause, Play, Repeat, Volume2, VolumeX } from "@lucide/vue";
import { computed, onBeforeUnmount, ref, watch } from "vue";

const props = defineProps<{ video: HTMLVideoElement }>();
const t = ref(0);
const d = ref(0);
const paused = ref(true);
const muted = ref(false);
const loop = ref(true);
const seeking = ref(false);
const track = ref<HTMLElement>();
let raf = 0;

const pct = computed(() => `${d.value ? Math.min(100, (t.value / d.value) * 100) : 0}%`);

function clock(s: number): string {
  const n = Math.floor(s);
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
}

function sync() {
  const v = props.video;
  t.value = v.currentTime;
  d.value = Number.isFinite(v.duration) ? v.duration : 0;
  paused.value = v.paused;
  muted.value = v.muted;
  loop.value = v.loop;
}

// 播放中每帧读一次进度：timeupdate 一秒才四次，几秒长的片子进度条会一跳一跳
function frame() {
  sync();
  raf = props.video.paused ? 0 : requestAnimationFrame(frame);
}

function changed() {
  cancelAnimationFrame(raf);
  frame();
}

const EVENTS = ["play", "pause", "seeked", "durationchange", "volumechange"];
watch(() => props.video, (v, old) => {
  for (const name of EVENTS) {
    old?.removeEventListener(name, changed);
    v.addEventListener(name, changed);
  }
  changed();
}, { immediate: true });

onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  for (const name of EVENTS) props.video.removeEventListener(name, changed);
});

function toggle() {
  const v = props.video;
  if (v.paused) v.play().catch(() => {});
  else v.pause();
}

function mute() {
  props.video.muted = !props.video.muted;
}

function repeat() {
  props.video.loop = !props.video.loop;
  loop.value = props.video.loop;   // loop 变了没有事件
}

// 整条都能点、能拖：按下就跳过去，抓住指针接着跟手
function seek(e: PointerEvent) {
  const r = track.value?.getBoundingClientRect();
  if (!r || !r.width || !d.value) return;
  t.value = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * d.value;
  props.video.currentTime = t.value;
}

function grab(e: PointerEvent) {
  if (e.button !== 0) return;
  track.value?.setPointerCapture(e.pointerId);
  seeking.value = true;
  seek(e);
}

function drag(e: PointerEvent) {
  if (seeking.value) seek(e);
}
</script>

<template>
  <div class="lb-ctrl" :class="{ paused }">
    <button type="button" class="vc" :title="paused ? '播放 (空格)' : '暂停 (空格)'" :aria-label="paused ? '播放' : '暂停'"
            @click="toggle">
      <Play v-if="paused" class="i" :size="18" :stroke-width="2" />
      <Pause v-else class="i" :size="18" :stroke-width="2" />
    </button>
    <span class="vt">{{ clock(t) }}</span>
    <div ref="track" class="vtrack" :class="{ seeking }" title="拖动跳转" @pointerdown="grab" @pointermove="drag"
         @pointerup="seeking = false" @pointercancel="seeking = false">
      <i class="vfill" :style="{ width: pct }"></i>
      <i class="vknob" :style="{ left: pct }"></i>
    </div>
    <span class="vt">{{ clock(d) }}</span>
    <button type="button" class="vc" :title="muted ? '打开声音 (M)' : '静音 (M)'" :aria-label="muted ? '打开声音' : '静音'"
            @click="mute">
      <VolumeX v-if="muted" class="i" :size="18" :stroke-width="1.75" />
      <Volume2 v-else class="i" :size="18" :stroke-width="1.75" />
    </button>
    <button type="button" class="vc" :class="{ on: loop }" title="循环播放" aria-label="循环播放" :aria-pressed="loop"
            @click="repeat">
      <Repeat class="i" :size="18" :stroke-width="1.75" />
    </button>
  </div>
  <i class="lb-line" :style="{ width: pct }"></i>
</template>
