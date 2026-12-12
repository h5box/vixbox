// 回收站：删掉的作品放 30 天（服务端到期自动彻底删除），能恢复、彻底删除、清空。
// 打开回收站页才拉列表；条数一直跟着事件流走（顶栏按钮上的数字）。

import { defineStore } from "pinia";
import { ref } from "vue";
import { api, post } from "../lib/api";
import type { Job, TrashedJob } from "../types";
import { useApp } from "./app";
import { PAGE, useJobs } from "./jobs";
import { useUi } from "./ui";

export const useTrash = defineStore("trash", () => {
  const app = useApp();
  const ui = useUi();
  const jobs = useJobs();
  const list = ref<TrashedJob[]>([]);
  const days = ref(30);
  const loaded = ref(false);
  const more = ref(false);
  const loadingMore = ref(false);

  async function load() {
    try {
      const data = await api<{ jobs: TrashedJob[]; total: number; days: number }>(`/api/trash?limit=${PAGE}`);
      list.value = data.jobs;
      days.value = data.days;
      app.trash = data.total;
      more.value = data.jobs.length === PAGE;
      loaded.value = true;
    } catch (err) {
      ui.toast((err as Error).message, "bad");
    }
  }

  async function loadMore() {
    const oldest = list.value[list.value.length - 1];
    if (!more.value || loadingMore.value || !oldest) return;
    loadingMore.value = true;
    try {
      const data = await api<{ jobs: TrashedJob[] }>(`/api/trash?limit=${PAGE}&before=${oldest.deleted_at}`);
      const seen = new Set(list.value.map((j) => j.id));
      list.value.push(...data.jobs.filter((j) => !seen.has(j.id)));
      more.value = data.jobs.length === PAGE;
    } catch {
      /* 下次滚到底再试 */
    } finally {
      loadingMore.value = false;
    }
  }

  /** 先从页面上拿掉；服务端没办成再放回原位、说一声 */
  async function drop(job: TrashedJob, work: () => Promise<void>) {
    const at = list.value.findIndex((j) => j.id === job.id);
    if (at < 0) return;
    list.value.splice(at, 1);
    try {
      await work();
    } catch (err) {
      list.value.splice(Math.min(at, list.value.length), 0, job);
      ui.toast((err as Error).message, "bad");
    }
  }

  /** 恢复：回到作品流原来的位置（按出图时间排） */
  function restore(job: TrashedJob) {
    return drop(job, async () => jobs.upsert(await post<Job>(`/api/trash/${job.id}/restore`)));
  }

  /** 彻底删除：连文件删，找不回来 */
  function purge(job: TrashedJob) {
    return drop(job, () => api(`/api/trash/${job.id}`, { method: "DELETE" }));
  }

  async function empty() {
    const before = list.value;
    list.value = [];
    more.value = false;
    try {
      await api("/api/trash", { method: "DELETE" });
    } catch (err) {
      list.value = before;
      ui.toast((err as Error).message, "bad");
    }
  }

  /** 事件流说回收站变了：页面开着就重拉（别的设备删了、恢复了，或者到期清掉了） */
  function changed(count: number) {
    app.trash = count;
    if (ui.trash) load();
  }

  return { list, days, loaded, more, loadingMore, load, loadMore, restore, purge, empty, changed };
});
