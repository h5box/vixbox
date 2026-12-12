<script setup lang="ts">
// 托盘里改关键帧的时间（改的是托盘里选中的那张）：一条时间轴（每张一个缩略图点，选中的亮；点别的点换着改），下面滑杆拖。
// 拖不出前后定住的那两张之间（中间没钉的几张各留 step，时间轴上那段亮着）；「这张跟着均匀」放开这一张，「全部均匀」全放开
import { computed } from "vue";
import { thumbUrl } from "../lib/api";
import { timeRange } from "../lib/params";
import { useRefs } from "../stores/refs";

const props = defineProps<{ lane: number }>();   // 托盘里带时间的那一排（视频的关键帧）
const refs = useRefs(props.lane);
const k = computed(() => refs.keyframes);
const t = computed(() => k.value?.times[refs.editing] ?? 0);
const range = computed(() => (k.value ? timeRange(k.value.pins, k.value.total, refs.editing, k.value.step) : [0, 0]));
const pct = (v: number) => `${k.value?.total ? (v / k.value.total) * 100 : 0}%`;

function set(e: Event) {
  const input = e.target as HTMLInputElement;
  const [lo, hi] = range.value;
  const v = Math.round(Math.min(hi, Math.max(lo, Number(input.value))) * 1000) / 1000;
  refs.pin(refs.editing, v);
  input.value = String(v);   // 拖出能到的范围就弹回边上
}
</script>

<template>
  <div v-if="k && refs.items.length" class="kf-edit">
    <div class="pop-label">
      <span>第 {{ refs.editing + 1 }} 张的时间</span>
      <span class="kf-acts">
        <button type="button" class="txt-btn" :disabled="k.pins[refs.editing] === null"
                @click="refs.pin(refs.editing, null)">这张跟着均匀</button>
        <button type="button" class="txt-btn" :disabled="k.pins.every((p) => p === null)" @click="refs.unpinAll()">全部均匀</button>
      </span>
    </div>
    <div class="kf-track">
      <span class="kf-span" :style="{ left: pct(range[0]), width: `calc(${pct(range[1])} - ${pct(range[0])})` }"></span>
      <button v-for="(v, i) in k.times" :key="refs.items[i]?.key ?? i" type="button" class="kf-dot"
              :class="{ on: i === refs.editing, pinned: k.pins[i] !== null }" :style="{ left: pct(v) }"
              :title="`第 ${i + 1} 张 · ${refs.label(i)}`" @click="refs.editing = i">
        <img v-if="refs.items[i]" :src="thumbUrl(refs.items[i])" alt="" draggable="false" />
      </button>
    </div>
    <div class="kf-scale"><span>0 秒</span><span>{{ k.total }} 秒</span></div>
    <div class="range">
      <input type="range" class="slider" min="0" :max="k.total" :step="k.step" :value="t" :style="{ '--p': pct(t) }"
             aria-label="这一张在第几秒" @input="set" />
      <output>{{ t.toFixed(1) }}s</output>
    </div>
  </div>
</template>
