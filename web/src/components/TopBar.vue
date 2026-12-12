<script setup lang="ts">
import { HardDriveDownload, LoaderCircle, Trash2, TriangleAlert } from "@lucide/vue";
import { computed } from "vue";
import { useApp } from "../stores/app";
import { useJobs } from "../stores/jobs";
import { useUi } from "../stores/ui";
import Logo from "./Logo.vue";

const app = useApp();
const jobs = useJobs();
const ui = useUi();

// 右上角一颗：本机显卡的状态。模型没下好写下载进度，引擎没起来整颗红色；点开都是模型文件面板
const pill = computed(() => {
  const e = app.engine;
  const dl = app.downloading;
  if (dl) return { cls: "warm", text: `下载模型 ${dl.pct}%`, title: "点开看每个文件的进度" };
  if (!app.weightsReady) return { cls: "warm", text: "模型没下载", title: "点开下载（只下一次，存在这个浏览器里）" };
  if (e && !e.ok) return { cls: "bad", text: "引擎没起来", title: e.detail };
  return { cls: "", text: "本机", title: [e?.gpu, "点开看模型文件"].filter(Boolean).join(" · ") };
});

// 在跑几个：只在有任务时出现，点一下作品流滚回顶上（它们在最前面）
const busy = computed(() => {
  let run = 0;
  let wait = 0;
  for (const j of jobs.list) {
    if (j.status === "running") run += 1;
    else if (j.status === "queued") wait += 1;
  }
  return [run && `${run} 个在跑`, wait && `${wait} 个排队`].filter(Boolean).join(" · ");
});
</script>

<template>
  <header class="topbar">
    <button type="button" class="brand" title="回到顶上" aria-label="vixbox · 回到顶上" @click="jobs.reveal()">
      <Logo :size="18" />
    </button>
    <div class="top-r">
      <button v-if="busy" type="button" class="top-run" :title="`${busy} · 点一下回到顶上`" @click="jobs.reveal()">
        <LoaderCircle :size="14" :stroke-width="2" class="i" />
        <span>{{ busy }}</span>
      </button>
      <!-- 回收站：删掉的作品放 30 天；里面有东西时带个数 -->
      <button type="button" class="top-trash" :title="app.trash ? `回收站 · ${app.trash} 项` : '回收站'" aria-label="回收站"
              @click="ui.trash = true">
        <Trash2 :size="16" :stroke-width="1.75" class="i" />
        <span v-if="app.trash" class="top-n">{{ app.trash }}</span>
      </button>
      <button type="button" class="eng" :class="pill.cls" :title="pill.title" @click="ui.weights = true">
        <TriangleAlert v-if="pill.cls === 'bad'" :size="14" :stroke-width="2" class="i" />
        <HardDriveDownload v-else-if="pill.cls === 'warm'" :size="14" :stroke-width="2" class="i" />
        <span v-else class="eng-dot"></span>
        <span>{{ pill.text }}</span>
      </button>
    </div>
  </header>
</template>
