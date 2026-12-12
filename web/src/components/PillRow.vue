<script setup lang="ts">
// 胶囊行：模型 → 常用参数（比例永远第一颗）→ 高级，顺序固定。放不下时横滑、两头渐隐，竖滚轮当横滑
import { CircleSlash, Clapperboard, ImageIcon, Lock, SlidersHorizontal } from "@lucide/vue";
import { computed, onBeforeUnmount, onMounted, onUpdated, reactive, ref } from "vue";
import { thumbUrl } from "../lib/api";
import { paramIcon } from "../lib/icons";
import { useApp } from "../stores/app";
import { useComposer } from "../stores/composer";
import { useUi } from "../stores/ui";

const emit = defineEmits<{ open: [pop: string]; tip: [text: string | null, el?: HTMLElement] }>();
const app = useApp();
const composer = useComposer();
const ui = useUi();
const box = ref<HTMLElement>();
const fade = reactive({ l: false, r: false });
let observer: ResizeObserver | null = null;

const modeIcon = computed(() => (app.mode === "video" ? Clapperboard : ImageIcon));
// 拿不到模型表（引擎连不上 / 没启动）时整颗变灰，其余胶囊收起；模型表里的「就绪」可能是上一份的，以连没连上为准
const model = computed(() => {
  const d = composer.data;
  const m = composer.model;
  if (d?.ok && m) return { text: m.short || m.label, title: m.label, cover: m.stats.cover ?? null, off: false };
  const text = !d ? "载入模型表…" : !d.ok ? (app.engine?.remote ? "拿不到模型表" : "引擎没启动") : "没有能用的模型";
  return { text, title: text, cover: null, off: true };
});

// 退了档的挂琥珀点：高级里的都挂在「高级」上，常用的挂在自己那颗上
const warn = computed(() => {
  const out = new Map<string, string>();
  for (const f of composer.warnings) {
    const pop = f.param.advanced ? "advanced" : f.param.pop ?? "";
    out.set(pop, out.has(pop) ? `${out.get(pop)}；${f.text}` : f.text);
  }
  return out;
});
const advTitle = computed(() => composer.advanced.map((p) => p.key || p.label).join("、"));

function tip(pop: string, e: MouseEvent) {
  emit("tip", warn.value.get(pop) ?? null, e.currentTarget as HTMLElement);
}

// 放不下时两头渐隐，看得出还能横着滑（滚动条是藏起来的）
function sync() {
  const c = box.value;
  if (!c) return;
  const max = c.scrollWidth - c.clientWidth;
  fade.l = max > 1 && c.scrollLeft > 1;
  fade.r = max > 1 && c.scrollLeft < max - 1;
}

// 桌面鼠标只有竖滚轮：放不下时把竖着滚当成横着滑
function wheel(e: WheelEvent) {
  const c = box.value;
  if (!c || Math.abs(e.deltaY) <= Math.abs(e.deltaX) || c.scrollWidth <= c.clientWidth) return;
  c.scrollLeft += e.deltaY;
  e.preventDefault();
}

onMounted(() => {
  observer = new ResizeObserver(sync);
  if (box.value) observer.observe(box.value);
  sync();
});
onUpdated(sync);
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <div ref="box" class="pills" :class="{ 'more-l': fade.l, 'more-r': fade.r }" @scroll.passive="sync" @wheel="wheel">
    <button type="button" class="pill pill-model" :class="{ open: ui.pop === 'model', off: model.off }" data-pop="model"
            :title="model.title" @click="emit('open', 'model')">
      <CircleSlash v-if="model.off" :size="16" class="i" />
      <template v-else>
        <!-- 最近一条成品的缩略图当封面（视频是第一帧）；手机上换成模式图标（图片 / 视频拨片并进了模型抽屉） -->
        <img v-if="model.cover" class="pill-thumb" :src="thumbUrl(model.cover)" alt="" />
        <component :is="modeIcon" v-else :size="16" class="i pill-ic" />
        <component :is="modeIcon" :size="16" class="i m-only" />
      </template>
      <span class="v">{{ model.text }}</span>
    </button>
    <template v-if="composer.ready">
      <button v-for="p in composer.pills" :key="p.pop" type="button" class="pill" :class="{ open: ui.pop === p.pop, off: p.off }"
              :data-pop="p.pop" :title="warn.has(p.pop) ? undefined : `${p.key ? `${p.key} ` : ''}${p.text}${p.tail}`"
              @click="emit('open', p.pop)" @mouseenter="tip(p.pop, $event)" @mouseleave="emit('tip', null)">
        <i v-if="p.shape" class="pill-shape" :style="{ width: `${p.shape.w}px`, height: `${p.shape.h}px` }"></i>
        <component :is="paramIcon(p.icon)" v-else-if="paramIcon(p.icon)" :size="16" class="i" />
        <span v-if="p.key" class="k">{{ p.key }}</span>
        <span class="v">{{ p.text }}<span v-if="p.tail" class="long">{{ p.tail }}</span></span>
        <i v-if="warn.has(p.pop)" class="pill-dot warn"></i>
      </button>
      <!-- 高级永远最后一颗：改过挂紫点、种子锁着挂小锁、记住的档这台没有挂琥珀点 -->
      <button v-if="composer.advanced.length" type="button" class="pill pill-adv" :class="{ open: ui.pop === 'advanced' }"
              data-pop="advanced" :title="warn.has('advanced') ? undefined : advTitle" aria-label="高级"
              @click="emit('open', 'advanced')" @mouseenter="tip('advanced', $event)" @mouseleave="emit('tip', null)">
        <SlidersHorizontal :size="16" class="i" /><span class="v">高级</span>
        <Lock v-if="composer.marks.locked" :size="12" :stroke-width="2" class="i mini" />
        <i v-if="warn.has('advanced')" class="pill-dot warn"></i>
        <i v-else-if="composer.marks.changed" class="pill-dot"></i>
      </button>
    </template>
  </div>
</template>
