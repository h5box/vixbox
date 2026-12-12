<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useJobs } from "../stores/jobs";
import { useUi } from "../stores/ui";
import JobCard from "./JobCard.vue";

const jobs = useJobs();
const ui = useUi();
const box = ref<HTMLElement>();
const sentinel = ref<HTMLElement>();
let observer: IntersectionObserver | null = null;

// 第一次拉到列表之前不显示「还没有作品」（慢的时候会先闪一下）；拉不下来要照实说，不然看着像作品库被清空了
const blank = computed(() => {
  if (jobs.list.length) return null;
  if (jobs.failed) return { title: "作品列表拉不下来", sub: "界面服务没响应，正在重试" };
  return jobs.loaded ? { title: "还没有作品", sub: "在下面写一句描述，按回车发送" } : null;
});

onMounted(() => {
  // 翻到底前一屏就开始拉更早的
  observer = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) jobs.loadMore();
  }, { root: box.value, rootMargin: "0px 0px 600px 0px" });
  watch(sentinel, (el, old) => {
    if (old) observer?.unobserve(old);
    if (el) observer?.observe(el);
  }, { immediate: true });
});

onBeforeUnmount(() => observer?.disconnect());

// 滚回顶上：自己刚发的一条插在最前面，翻到下面再发的话它在视口上方（或压在顶栏底下），看着像什么都没发生
watch(() => jobs.revealed, () => {
  if (box.value?.scrollTop) box.value.scrollTo({ top: 0, behavior: "smooth" });
});
</script>

<template>
  <!-- 整页滚：顶栏、输入区都浮在上面；列表按 key 增量更新，正在播的视频不会被重建 -->
  <main ref="box" class="gallery" @scroll.passive="ui.menu = null">
    <div class="grid">
      <JobCard v-for="job in jobs.list" :key="job.id" :job="job" />
    </div>
    <div v-if="blank" class="blank">
      <p>{{ blank.title }}</p>
      <span>{{ blank.sub }}</span>
    </div>
    <div v-if="jobs.more" ref="sentinel" class="more">{{ jobs.loadingMore ? "加载更早的作品…" : "" }}</div>
  </main>
</template>
