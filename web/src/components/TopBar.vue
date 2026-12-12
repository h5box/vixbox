<script setup lang="ts">
import { ChevronDown, Cloud, LoaderCircle, Trash2, TriangleAlert } from "@lucide/vue";
import { computed, nextTick, ref, watch } from "vue";
import { engineGpu } from "../lib/format";
import { useApp } from "../stores/app";
import { useComposer } from "../stores/composer";
import { useJobs } from "../stores/jobs";
import { useUi } from "../stores/ui";
import EngineList from "./EngineList.vue";
import Logo from "./Logo.vue";

const app = useApp();
const composer = useComposer();
const jobs = useJobs();
const ui = useUi();
const pillEl = ref<HTMLElement>();
const menuEl = ref<HTMLElement>();

// 只配了一台（或界面服务自己没响应）就没得选：胶囊不带箭头，点一下是重新检测
const pick = computed(() => app.engines.length > 1 && !app.serverDown);
const open = computed(() => pick.value && ui.pop === "engine");

// 引擎胶囊固定在最右，状态变了只改内容和颜色：本机中性；远端开机就计费，整颗琥珀色；
// 出了问题整颗红色，写明是哪台。显卡、显存、Comfy 版本放进悬停提示
const pill = computed(() => {
  const e = app.engine;
  if (app.serverDown) return { cls: "bad", text: "界面服务没响应", title: "事件流断了 · 点一下重新检测" };
  if (!e) return null;
  const tail = pick.value ? "点开换一台" : "点一下重新检测";
  if (!e.ok) {
    const why = e.remote ? "实例关了，或者地址换了（.secret/engines.json）" : "先跑 scripts\\start.ps1";
    return { cls: "bad", text: e.remote ? `${e.label} 连不上` : `${e.label}引擎没启动`, title: `${why} · ${tail}` };
  }
  const bits = [e.label, engineGpu(e), e.comfy && `ComfyUI ${e.comfy}`, !e.live && "进度不可用", e.remote && "开机计费", tail];
  return { cls: e.remote ? "remote" : "", text: e.label, title: bits.filter(Boolean).join(" · ") };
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

async function recheck() {
  await app.refreshEngines().catch(() => {});
  await composer.loadModels();
}

function clickPill() {
  if (pick.value) ui.togglePop("engine");
  else recheck();
}

// 下拉挂在 body 上：放在顶栏里会被顶栏的毛玻璃截住，自己的毛玻璃透不出后面的作品。贴着胶囊右下
watch(open, (v) => v && nextTick(() => {
  const b = pillEl.value?.getBoundingClientRect();
  if (!menuEl.value || !b) return;
  menuEl.value.style.top = `${b.bottom + 8}px`;
  menuEl.value.style.right = `${Math.max(8, window.innerWidth - b.right)}px`;
}));
</script>

<template>
  <header class="topbar">
    <button type="button" class="brand" title="回到顶上" aria-label="Imagine · 回到顶上" @click="jobs.reveal()">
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
      <button v-if="pill" ref="pillEl" type="button" class="eng" :class="[pill.cls, { open }]" :title="pill.title"
              :data-pop="pick ? 'engine' : null" :aria-haspopup="pick ? 'menu' : undefined"
              :aria-expanded="pick ? open : undefined" @click="clickPill">
        <TriangleAlert v-if="pill.cls === 'bad'" :size="14" :stroke-width="2" class="i" />
        <span v-else class="eng-dot"></span>
        <Cloud v-if="pill.cls === 'remote'" :size="15" class="i" />
        <span>{{ pill.text }}</span>
        <span v-if="pill.cls === 'remote'" class="eng-fee">计费中</span>
        <ChevronDown v-if="pick" :size="14" :stroke-width="2" class="i chev" />
      </button>
    </div>
  </header>
  <Teleport to="body">
    <div v-if="open" ref="menuEl" class="menu eng-menu" role="menu" data-pop="engine">
      <div class="menu-hd">在哪台上跑</div>
      <EngineList />
    </div>
  </Teleport>
</template>
