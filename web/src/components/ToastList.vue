<script setup lang="ts">
// 吐司：输入区上方居中，最多叠 3 条（新的在下面）。只用来确认「做完了」、提醒和报错
import { CircleCheck, Info, TriangleAlert } from "@lucide/vue";
import { computed } from "vue";
import { type Toast, useUi } from "../stores/ui";

const ui = useUi();
const shown = computed(() => ui.toasts.slice(-3));

function icon(t: Toast) {
  if (t.kind === "bad") return TriangleAlert;
  if (t.kind === "info") return Info;
  return CircleCheck;
}
</script>

<template>
  <div class="toasts" role="status" aria-live="polite">
    <div v-for="t in shown" :key="t.id" class="toast" :class="t.kind">
      <component :is="icon(t)" class="i" :size="16" :stroke-width="1.75" />
      <span>{{ t.message }}</span>
    </div>
  </div>
</template>
