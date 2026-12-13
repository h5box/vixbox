<script setup lang="ts">
// 模型文件面板：哪些下好了、在下多少，出图要的一键下（先勾许可），改图、放大用的单独下。
// 文件存在这个浏览器的 OPFS 里，断点续传，下完核 SHA-256（local/weights.ts）
import { HardDriveDownload, RotateCw, Square, X } from "@lucide/vue";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { fmtBytes } from "../lib/format";
import { load, save } from "../lib/storage";
import { useApp } from "../stores/app";
import { useUi } from "../stores/ui";
import type { WeightKey, WeightView } from "../types";

const app = useApp();
const ui = useUi();
const agreed = ref(load("vixbox.license", false));
const free = ref<number | null>(null);   // 浏览器给这个站点还能用多少

const USES = { 出图: "出图必需", 改图: "改图、参考图用", 放大: "放大用" } as const;
const groups = computed(() => (Object.keys(USES) as (keyof typeof USES)[])
  .map((use) => ({ use, title: USES[use], rows: app.weights.filter((w) => w.use === use) }))
  .filter((g) => g.rows.length));

const missing = (w: WeightView) => w.state !== "ready" && w.available;
/** 一键下的：出图必需；其余按用途单独下 */
const inBase = (w: WeightView) => w.use === "出图";
const base = computed(() => app.weights.filter((w) => inBase(w) && missing(w)));
const baseBytes = computed(() => base.value.reduce((n, w) => n + w.size - w.have, 0));
const unavailable = computed(() => app.weights.filter((w) => w.use === "出图" && w.state !== "ready" && !w.available));
const licenses = computed(() => [...new Set(app.weights.map((w) => w.license))]);

function status(w: WeightView): string {
  if (w.state === "ready") return "已下好";
  if (w.state === "loading") return `${Math.floor((w.have / w.size) * 100)}% · ${fmtBytes(w.have)} / ${fmtBytes(w.size)}`;
  if (w.state === "queued") return "排着";
  if (w.state === "failed") return w.error ?? "没下成";
  if (!w.available) return "还没有下载地址";
  return w.have ? `下了 ${fmtBytes(w.have)}，接着下` : "未下载";
}

function agree(e: Event) {
  agreed.value = (e.target as HTMLInputElement).checked;
  save("vixbox.license", agreed.value);
}

function fetch(keys: WeightKey[]) {
  app.fetchWeights(keys).catch((err: Error) => ui.toast(err.message, "bad"));
}

function setVram(id: string) {
  app.setVram(id).catch((err: Error) => ui.toast(err.message, "bad"));
}

function close() {
  ui.weights = false;
}

function key(e: KeyboardEvent) {
  if (e.key === "Escape") close();
}

onMounted(async () => {
  document.addEventListener("keydown", key);
  const est = await navigator.storage?.estimate?.();
  if (est?.quota !== undefined) free.value = est.quota - (est.usage ?? 0);
});
onBeforeUnmount(() => document.removeEventListener("keydown", key));
</script>

<template>
  <div class="sheet-veil" @click.self="close">
    <div class="sheet weights" role="dialog" aria-modal="true" aria-label="模型文件">
      <div class="sheet-hd">
        <span class="sheet-ic"><HardDriveDownload class="i" :size="18" :stroke-width="1.75" /></span>
        <div class="sheet-name">
          <b>模型文件</b>
          <small>存在这个浏览器里，只下一次；断了下回接着下<template v-if="free !== null"> · 还能放 {{ fmtBytes(free) }}</template></small>
        </div>
        <button type="button" class="ib" title="关闭（Esc）" aria-label="关闭" @click="close">
          <X class="i" :size="18" :stroke-width="1.75" />
        </button>
      </div>
      <section v-for="g in groups" :key="g.use" class="w-group">
        <div class="sheet-k">{{ g.title }}</div>
        <div v-for="w in g.rows" :key="w.key" class="w-row" :class="w.state">
          <div class="w-tx">
            <b>{{ w.label }}</b>
            <small>{{ fmtBytes(w.size) }} · {{ w.license }}</small>
            <small class="w-st">{{ status(w) }}</small>
            <span v-if="w.state === 'loading'" class="w-bar"><i :style="{ width: `${(w.have / w.size) * 100}%` }"></i></span>
          </div>
          <button v-if="!inBase(w) && missing(w) && w.state !== 'loading' && w.state !== 'queued'" type="button" class="btn"
                  :disabled="!agreed" @click="fetch([w.key])">
            <HardDriveDownload :size="14" />下载
          </button>
          <button v-else-if="w.state === 'failed'" type="button" class="btn" :disabled="!agreed" @click="fetch([w.key])">
            <RotateCw :size="14" />重试
          </button>
        </div>
      </section>
      <section v-if="app.engine" class="w-group sheet-param" role="radiogroup" aria-label="显存">
        <div class="sheet-k">显存 <small>浏览器问不到显卡多大，按自己的选；换了下一张起生效</small></div>
        <button v-for="o in app.engine.vram.options" :key="o.id" type="button" role="radio" class="rcard"
                :class="{ on: o.id === app.engine.vram.value }" :aria-checked="o.id === app.engine.vram.value"
                @click="setVram(o.id)">
          <b>{{ o.label }}</b>
          <span>{{ o.note }}</span>
        </button>
      </section>
      <label class="w-license">
        <input type="checkbox" :checked="agreed" @change="agree" />
        <span>模型按各自的许可发布：{{ licenses.join("、") }}。我知道主模型和 VAE 只能非商用，同意后下载</span>
      </label>
      <p v-if="unavailable.length" class="sheet-note">{{ unavailable.map((w) => w.label).join("、") }}还没有下载地址，暂时下不全</p>
      <button v-if="app.downloading" type="button" class="btn btn-block sheet-go" @click="app.cancelWeights()">
        <Square :size="15" />停止下载（已下的留着）
      </button>
      <button v-else-if="base.length" type="button" class="btn btn-primary btn-block sheet-go" :disabled="!agreed"
              @click="fetch(base.map((w) => w.key))">
        <HardDriveDownload :size="18" :stroke-width="1.75" />下载出图要的模型（{{ fmtBytes(baseBytes) }}）
      </button>
    </div>
  </div>
</template>
