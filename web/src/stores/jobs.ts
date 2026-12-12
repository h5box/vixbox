// 作品库：按页拉（新的在前，往下翻再拉更早的），之后的变化全靠事件流推过来，不轮询。

import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { api, post } from "../lib/api";
import type { Job } from "../types";
import { useUi } from "./ui";

export const PAGE = 40;
export const ACTIVE = new Set(["queued", "running"]);
const BASE_TITLE = document.title;

/** 同一条任务的两份，留改得晚的那份（提交的返回可能比事件流推来的「开始跑了」还晚到） */
function newer(have: Job | undefined, got: Job): Job {
  return have && have.rev > got.rev ? have : got;
}

export const useJobs = defineStore("jobs", () => {
  const ui = useUi();
  const list = ref<Job[]>([]);
  const loaded = ref(false);     // 拉到过一次（之前不显示「还没有作品」，慢的时候会先闪一下）
  const failed = ref(false);
  const more = ref(false);       // 还有更早的没拉
  const loadingMore = ref(false);
  const now = ref(Date.now() / 1000);
  const revealed = ref(0);       // 作品流滚回顶上：自己刚发了一条，或者点了顶栏的 logo、「在跑几个」
  let ticker = 0;

  const running = computed(() => list.value.filter((j) => ACTIVE.has(j.status)).length);

  // 切到别的标签页也看得见还有几个在跑；在跑的卡片上的秒数每秒走一下
  watch(running, (n) => {
    document.title = n ? `(${n}) ${BASE_TITLE}` : BASE_TITLE;
    if (n && !ticker) ticker = window.setInterval(() => { now.value = Date.now() / 1000; }, 1000);
    if (!n && ticker) { clearInterval(ticker); ticker = 0; }
  });

  function byId(id: string): Job | null {
    return list.value.find((j) => j.id === id) ?? null;
  }

  async function loadFirst() {
    try {
      const data = await api<{ jobs: Job[] }>(`/api/jobs?limit=${PAGE}`);
      const known = new Map(list.value.map((j) => [j.id, j]));
      list.value = data.jobs.map((j) => newer(known.get(j.id), j));
      more.value = data.jobs.length === PAGE;
      failed.value = false;
      loaded.value = true;
    } catch {
      failed.value = true;   // 一张卡都还没有的时候在空状态里照实说
      window.setTimeout(loadFirst, 3000);
    }
  }

  async function loadMore() {
    const oldest = list.value[list.value.length - 1];
    if (!more.value || loadingMore.value || !oldest) return;
    loadingMore.value = true;
    try {
      const data = await api<{ jobs: Job[] }>(`/api/jobs?limit=${PAGE}&before=${oldest.created_at}`);
      const seen = new Set(list.value.map((j) => j.id));
      list.value.push(...data.jobs.filter((j) => !seen.has(j.id)));
      more.value = data.jobs.length === PAGE;
    } catch {
      /* 下次滚到底再试 */
    } finally {
      loadingMore.value = false;
    }
  }

  function upsert(job: Job) {
    const i = list.value.findIndex((j) => j.id === job.id);
    if (i >= 0) {
      list.value[i] = newer(list.value[i], job);
      return;
    }
    const at = list.value.findIndex((j) => j.created_at < job.created_at);
    if (at < 0 && more.value) return;   // 比已经拉到的都早，翻到那儿自然会拉到
    list.value.splice(at < 0 ? list.value.length : at, 0, job);
  }

  function reveal() {
    revealed.value += 1;
  }

  /** 自己刚提交的 */
  function added(job: Job) {
    upsert(job);
    reveal();
  }

  /** 排队的这条前面还有几个：同一台引擎上正在跑的，加上比它早提交、还在排的 */
  function ahead(job: Job): number {
    return list.value.filter((j) => j.engine === job.engine && j.id !== job.id
      && (j.status === "running" || (j.status === "queued" && j.created_at < job.created_at))).length;
  }

  function dropped(id: string) {
    const i = list.value.findIndex((j) => j.id === id);
    if (i >= 0) list.value.splice(i, 1);
  }

  /** 删除 = 移到回收站：不确认、不提示，卡片直接拿掉（回收站里 30 天内能恢复）；没删成再放回来 */
  async function remove(job: Job) {
    dropped(job.id);
    try {
      await api(`/api/jobs/${job.id}`, { method: "DELETE" });
    } catch (err) {
      upsert(job);
      ui.toast((err as Error).message, "bad");
    }
  }

  /** 拖进作品库的图片、视频：按顺序一个个传，传完就是一条完成的作品（「导入」），滚回顶上看它。
   *  收不收、存成什么格式服务端按内容认 */
  async function importFiles(files: File[]) {
    let done = 0;
    const failed: string[] = [];
    for (const file of files) {
      const form = new FormData();
      form.append("file", file, file.name);
      try {
        added(await api<Job>("/api/jobs/import", { method: "POST", body: form }));
        done += 1;
      } catch (err) {
        failed.push(`${file.name}：${(err as Error).message}`);
      }
    }
    if (failed.length) ui.toast(failed.length > 1 ? `有 ${failed.length} 个没加上（${failed[0]}）` : `没加上 ${failed[0]}`, "bad");
    else if (done) ui.toast(done > 1 ? `已加到作品库（${done} 个）` : "已加到作品库");
  }

  async function cancel(job: Job) {
    try {
      upsert(await post<Job>(`/api/jobs/${job.id}/cancel`));
      ui.toast("已取消");
    } catch (err) {
      ui.toast((err as Error).message, "bad");
    }
  }

  return {
    list, loaded, failed, more, loadingMore, now, revealed, running,
    byId, loadFirst, loadMore, upsert, reveal, added, ahead, dropped, remove, importFiles, cancel,
  };
});
