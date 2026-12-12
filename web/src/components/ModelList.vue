<script setup lang="ts">
import { Check, HardDriveDownload, ImageIcon } from "@lucide/vue";
import { thumbUrl } from "../lib/api";
import { EDIT_NAMES } from "../lib/format";
import { modelStat, modelSummary } from "../lib/params";
import { useComposer } from "../stores/composer";
import { useUi } from "../stores/ui";
import type { Model } from "../types";

const composer = useComposer();
const ui = useUi();

function usable(m: Model): boolean {
  return m.ready && m.tasks.includes(composer.task);
}

function pick(m: Model) {
  composer.selectModel(m.id);
  ui.pop = null;
}
</script>

<template>
  <div v-if="!composer.models.length" class="model-empty"><p>没有能用的模型</p></div>
  <div v-else class="mlist">
    <button v-for="m in composer.models" :key="m.id" type="button" class="mrow" :class="{ on: m.id === composer.model?.id }"
            :disabled="!usable(m)" :title="m.label" @click="pick(m)">
      <!-- 封面拿最近一条用它跑出来的成品，比放个占位图有用 -->
      <span class="mthumb">
        <img v-if="m.stats.cover" :src="thumbUrl(m.stats.cover)" loading="lazy" alt="" />
        <ImageIcon v-else :size="20" />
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
