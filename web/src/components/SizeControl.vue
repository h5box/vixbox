<script setup lang="ts">
// 「比例 · 清晰度」合一：比例块画出形状，清晰度分段里写这个比例下的像素（服务端算好的，界面不自己算）
import { Link } from "@lucide/vue";
import { computed } from "vue";
import { sizeRows, type SizeValue } from "../lib/params";
import { shapeBox } from "../lib/size";
import { useComposer } from "../stores/composer";
import { useTray } from "../stores/refs";
import type { SizeParam } from "../types";

const props = defineProps<{ param: SizeParam }>();
const composer = useComposer();
const tray = useTray();

const value = computed(() => composer.values[props.param.id] as SizeValue);
const current = computed(() => sizeRows(props.param, value.value));
const tiers = computed(() => current.value.row?.sizes ?? []);
const boxes = computed(() => props.param.aspects.map((a) => ({ a, box: shapeBox(a.width, a.height, 28) })));
// 比例默认跟第 1 张图（有关键帧跟关键帧，没有跟参考图）；手动选过就钉住（清空托盘解开）
const whom = computed(() => tray.active.find((l) => l.items.length)?.what ?? "参考图");
const pinned = computed(() => tray.stacked && composer.aspectPinned);

const note = computed(() => {
  const tier = current.value.tier;
  const bits = [tier ? (tier.note === "默认" ? "默认档" : `${tier.label}：${tier.note}`) : ""];
  // 生成尺寸一律听用户的（不锁比例）；代价是比例和参考图差太多时改出来会偏，这句要写在这里
  if (tray.stacked) bits.push(`清晰度不跟${whom.value}，按你选的；比例和${whom.value}差太多，改出来会偏一些`);
  return bits.filter(Boolean).join(" · ");
});
</script>

<template>
  <div class="pop-sec">
    <div class="pop-label">
      <span>{{ param.label }}</span>
      <span v-if="tray.followed" class="pop-aside ac"><Link :size="12" :stroke-width="2" />跟着第 1 张{{ whom }}</span>
      <span v-else-if="pinned" class="pop-aside">手动选的，清空{{ whom }}后再跟</span>
    </div>
    <div class="ratios">
      <button v-for="{ a, box } in boxes" :key="a.id" type="button" class="ratio" :class="{ on: a.id === value.aspect }"
              :title="`${a.width}×${a.height}`" @click="composer.setSize({ aspect: a.id })">
        <span class="box"><i :style="{ width: `${box.w}px`, height: `${box.h}px` }"></i></span>
        <b>{{ a.id }}</b><small>{{ a.name }}</small>
      </button>
    </div>
  </div>
  <div class="pop-sec">
    <div class="pop-label">
      <span>清晰度</span>
      <span v-if="current.tier" class="pop-aside num">{{ current.tier.width }} × {{ current.tier.height }}</span>
    </div>
    <div class="seg seg-tall">
      <button v-for="t in tiers" :key="t.id" type="button" :class="{ on: t.id === value.tier }" :disabled="!t.ready"
              :title="t.ready ? t.note : `${t.label}要的模型这台上没下载`" @click="composer.setSize({ tier: t.id }, false)">
        {{ t.label }}<small>{{ t.ready ? `${t.width}×${t.height}` : "未下载" }}</small>
      </button>
    </div>
    <p v-if="note" class="pop-note">{{ note }}</p>
  </div>
</template>
