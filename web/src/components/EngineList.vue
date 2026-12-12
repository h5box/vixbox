<script setup lang="ts">
// 顶栏引擎下拉里的那几行：每台一行，当前那台打勾；远端开机就计费，挂琥珀标签
import { Check, Cloud, Coins, Cpu } from "@lucide/vue";
import { engineGpu } from "../lib/format";
import { useApp } from "../stores/app";
import { useComposer } from "../stores/composer";
import type { Engine } from "../types";

const app = useApp();
const composer = useComposer();

function stat(e: Engine): string {
  if (!e.ok) return e.remote ? "连不上 · 实例关了，或者地址换了" : "没启动 · 先跑 scripts\\start.ps1";
  const queue = e.queue_remaining ? `队列里还有 ${e.queue_remaining} 个` : "空闲";
  return [engineGpu(e), queue].filter(Boolean).join(" · ");
}
</script>

<template>
  <!-- 换引擎只重拉模型表，草稿、参考图都不动 -->
  <button v-for="e in app.engines" :key="e.id" type="button" role="menuitemradio" class="eng-row"
          :class="{ on: e.id === app.engineId, warm: e.remote, off: !e.ok }" :aria-checked="e.id === app.engineId"
          @click="composer.selectEngine(e.id)">
    <span class="eng-ic"><component :is="e.remote ? Cloud : Cpu" :size="18" class="i" /></span>
    <span class="eng-tx">
      <b>{{ e.label }}<span v-if="e.remote" class="badge warn"><Coins :size="11" :stroke-width="2" class="i" />开机计费</span></b>
      <small>{{ stat(e) }}</small>
    </span>
    <Check v-if="e.id === app.engineId" :size="18" :stroke-width="2.2" class="i check" />
    <i v-else class="eng-dot" :class="{ bad: !e.ok }"></i>
  </button>
  <p v-if="app.engines.some((e) => e.remote)" class="menu-note">参考图会先传过去，出完的成品自动下载回本机，跟本机的作品放在一起。</p>
</template>
