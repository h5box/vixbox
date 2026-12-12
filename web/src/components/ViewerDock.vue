<script setup lang="ts">
// 查看器的信息栏：提示词两行（点一下展开全文，再点收起）、带图标的参数行、操作按钮（图标 + 字，
// 跟卡片「⋯」同一套、同一个顺序，删除靠右）。什么时候露出来由 MediaViewer 管。
import { Clapperboard, Cloud, Dice5, ImageIcon, Timer } from "@lucide/vue";
import { type Component, computed, ref, watch } from "vue";
import type { Action } from "../composables/jobActions";
import { fmtDuration } from "../lib/format";
import { useJobs } from "../stores/jobs";
import type { ViewerItem } from "../stores/ui";

const props = defineProps<{ item: ViewerItem; dims: string; buttons: Action[] }>();
defineEmits<{ act: [act: string] }>();
const jobs = useJobs();
const open = ref(false);

watch(() => props.item, () => { open.value = false; });

// 作品：模型全名 · 参数 · 成品尺寸 · 种子 · 耗时（导入的只有「导入」和尺寸）；参考图只有托盘给的那几句 + 尺寸
const bits = computed(() => {
  const it = props.item;
  const job = it.job ? jobs.byId(it.job) : null;
  const list: { icon: Component | null; text: string }[] = [];
  if (job) {
    list.push({ icon: it.kind === "video" ? Clapperboard : ImageIcon, text: job.model_label });
    // 远端跑的：服务端的 summary 以引擎名打头（「AutoDL 4080 · 1:1」），前面挂朵云
    if (job.summary) list.push({ icon: job.engine === "local" ? null : Cloud, text: job.summary });
  } else {
    for (const b of it.bits) if (b) list.push({ icon: null, text: b });
  }
  if (props.dims) list.push({ icon: null, text: props.dims });
  if (job?.seed) list.push({ icon: Dice5, text: `种子 ${job.seed}` });
  if (job?.finished_at && job.created_at && job.kind !== "import") {
    list.push({ icon: Timer, text: `耗时 ${fmtDuration(job.finished_at - job.created_at)}` });
  }
  return list;
});
</script>

<template>
  <div class="lb-dock">
    <p class="lb-prompt" :class="{ open }" title="点一下展开 / 收起" @click="open = !open">{{ item.title }}</p>
    <div class="lb-meta">
      <span v-for="(b, i) in bits" :key="i">
        <component :is="b.icon" v-if="b.icon" class="i" :size="13" :stroke-width="1.75" />{{ b.text }}
      </span>
    </div>
    <div v-if="buttons.length" class="lb-acts">
      <button v-for="a in buttons" :key="a.act" type="button" class="lb-act" :class="{ danger: a.danger, end: a.group === 2 }"
              :title="a.act === 'delete' || a.act === 'unref' ? `${a.label.replace(/…$/, '')} (Del)` : undefined"
              @click="$emit('act', a.act)">
        <component :is="a.icon" class="i" :size="16" :stroke-width="1.75" />
        <!-- 「放大…」的「…」是菜单里提示会弹参数单的，这里照设计稿不带 -->
        <span>{{ a.label.replace(/…$/, "") }}</span>
      </button>
    </div>
  </div>
</template>
