<script setup lang="ts">
// 回收站页：整页盖在作品流上。删掉的作品放 30 天，到期服务端自动彻底删除；能恢复（回到作品流原来的位置）、
// 彻底删除、一键清空。找不回来的都要点两下。往下翻接着拉更早删的
import { ArrowLeft, Trash2 } from "@lucide/vue";
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useArm } from "../composables/arm";
import { useApp } from "../stores/app";
import { useTrash } from "../stores/trash";
import { useUi } from "../stores/ui";
import TrashCard from "./TrashCard.vue";

const app = useApp();
const trash = useTrash();
const ui = useUi();
const { armed, press } = useArm();
const box = ref<HTMLElement>();
const sentinel = ref<HTMLElement>();
let observer: IntersectionObserver | null = null;

onMounted(() => {
  trash.load();
  observer = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) trash.loadMore();
  }, { root: box.value, rootMargin: "0px 0px 600px 0px" });
  watch(sentinel, (el, old) => {
    if (old) observer?.unobserve(old);
    if (el) observer?.observe(el);
  }, { immediate: true });
});

onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <div class="trash" role="dialog" aria-modal="true" aria-label="回收站">
    <header class="trash-hd">
      <button type="button" class="ib" title="回到作品 (Esc)" aria-label="回到作品" @click="ui.trash = false">
        <ArrowLeft :size="20" :stroke-width="1.75" class="i" />
      </button>
      <div class="trash-t">
        <b>回收站</b>
        <span>{{ app.trash ? `${app.trash} 项 · ` : "" }}删除 {{ trash.days }} 天后自动清除</span>
      </div>
      <button v-if="app.trash" type="button" class="btn trash-empty" :class="{ armed }" @click="press(trash.empty)">
        <Trash2 :size="15" :stroke-width="1.75" class="i" />{{ armed ? "再点一次全部彻底删除" : "清空回收站" }}
      </button>
    </header>
    <main ref="box" class="trash-body">
      <div class="grid">
        <TrashCard v-for="job in trash.list" :key="job.id" :job="job" />
      </div>
      <div v-if="trash.loaded && !trash.list.length" class="trash-blank">
        <p>回收站是空的</p>
        <span>删除的作品在这里放 {{ trash.days }} 天，可以恢复</span>
      </div>
      <div v-if="trash.more" ref="sentinel" class="more">{{ trash.loadingMore ? "加载更早删除的…" : "" }}</div>
    </main>
  </div>
</template>
