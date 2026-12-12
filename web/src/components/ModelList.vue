<script setup lang="ts">
import { Check, Clapperboard, Cpu, HardDriveDownload, ImageIcon } from "@lucide/vue";
import { thumbUrl } from "../lib/api";
import { EDIT_NAMES } from "../lib/format";
import { modelStat, modelSummary } from "../lib/params";
import { MODES, useApp } from "../stores/app";
import { useComposer } from "../stores/composer";
import { useUi } from "../stores/ui";
import type { Model } from "../types";

const app = useApp();
const composer = useComposer();
const ui = useUi();
const MODE_ICONS = { image: ImageIcon, video: Clapperboard };

function usable(m: Model): boolean {
  return m.ready && m.tasks.includes(composer.task);
}

function pick(m: Model) {
  composer.selectModel(m.id);
  ui.pop = null;
}
</script>

<template>
  <!-- 手机上「图片｜视频」拨片并进模型抽屉：切完接着在下面挑这个模式的模型 -->
  <div v-if="!composer.edit" class="seg mode-tabs m-only" role="tablist">
    <button v-for="m in MODES" :key="m.id" type="button" role="tab" :class="{ on: app.mode === m.id }"
            :aria-selected="app.mode === m.id" @click="composer.setMode(m.id)">
      <component :is="MODE_ICONS[m.id]" :size="16" />{{ m.label }}
    </button>
  </div>
  <!-- 远端关机时拿不到模型表：说清楚为什么，给「切回本机」 -->
  <div v-if="!composer.data?.ok || !composer.models.length" class="model-empty">
    <p>{{ composer.data && !composer.data.ok ? `${app.engine?.label || "引擎"}现在连不上，拿不到模型表` : "这台引擎上没有能用的模型" }}</p>
    <button v-if="app.engine?.remote && app.engines.some((e) => e.id === 'local')" type="button" class="btn model-empty-act"
            @click="composer.selectEngine('local')"><Cpu :size="14" />切回本机</button>
  </div>
  <div v-else class="mlist">
    <button v-for="m in composer.models" :key="m.id" type="button" class="mrow" :class="{ on: m.id === composer.model?.id }"
            :disabled="!usable(m)" :title="m.label" @click="pick(m)">
      <!-- 封面拿最近一条用它跑出来的成品，比放个占位图有用 -->
      <span class="mthumb">
        <img v-if="m.stats.cover" :src="thumbUrl(m.stats.cover)" loading="lazy" alt="" />
        <component :is="MODE_ICONS[m.kind === 'video' ? 'video' : 'image']" v-else :size="20" />
      </span>
      <span class="mtext">
        <span class="mname">
          <span>{{ m.label }}</span>
          <span v-if="m.primary" class="badge">默认</span>
          <span v-if="!m.ready" class="badge off"><HardDriveDownload :size="11" :stroke-width="2" />未下载</span>
          <span v-else-if="!usable(m)" class="badge off">不能{{ composer.task === "generate" ? "生成" : EDIT_NAMES[composer.task] }}</span>
        </span>
        <span class="msub">{{ modelSummary(m) }}</span>
        <span class="mstat">{{ modelStat(m) }}</span>
      </span>
      <Check v-if="m.id === composer.model?.id" class="check" :size="18" :stroke-width="2.2" />
    </button>
  </div>
</template>
