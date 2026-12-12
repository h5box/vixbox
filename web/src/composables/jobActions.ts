// 作品上的操作：卡片「⋯」菜单和查看器底部用同一套

import { Brush, CircleStop, Download, Expand, ImagePlus, Images, RotateCcw, Sparkles, Trash2 } from "@lucide/vue";
import type { Component } from "vue";
import { thumbUrl } from "../lib/api";
import { paramIcon } from "../lib/icons";
import { useApp } from "../stores/app";
import { useComposer } from "../stores/composer";
import { ACTIVE, useJobs } from "../stores/jobs";
import { useRefs, useTray } from "../stores/refs";
import { useUi, type ViewerItem } from "../stores/ui";
import type { Job } from "../types";

/** group：菜单里分组画分隔线（0 改图和后处理、1 复用和下载、2 删除取消） */
export interface Action { act: string; label: string; icon: Component; group: number; danger?: boolean }

export function useJobActions() {
  const app = useApp();
  const ui = useUi();
  const jobs = useJobs();
  const composer = useComposer();
  const tray = useTray();

  function menu(job: Job): Action[] {
    const media = job.media[0];
    const image = media?.kind === "image";
    const list: Action[] = [];
    const [first, second] = tray.active;
    if (image) list.push({ act: "edit", label: `当${first?.what ?? "参考图"}`, icon: ImagePlus, group: 0 });
    if (image && second) list.push({ act: "ref", label: `当${second.what}`, icon: Images, group: 0 });
    // 改图要整张读进编辑器、引擎：放大出来的大图不给
    const editable = image && (media.width ?? 0) * (media.height ?? 0) <= app.limits.edit_pixels;
    if (editable && composer.canInpaint) list.push({ act: "inpaint", label: "局部重绘", icon: Brush, group: 0 });
    if (editable && composer.canOutpaint) list.push({ act: "outpaint", label: "扩图", icon: Expand, group: 0 });
    if (media) {
      for (const m of composer.postModels) {
        if (m.accepts !== media.kind) continue;
        // 有能调的参数（放大倍数）先弹参数单，名字后面带「…」
        const more = m.params.some((p) => p.pop) ? "…" : "";
        const icon = paramIcon(m.params.find((p) => p.icon)?.icon) ?? Sparkles;   // 插件参数上标的图标
        list.push({ act: `post:${m.id}`, label: m.label + more, icon, group: 0 });
      }
    }
    // 后处理、导入的没有自己的参数可复用
    if (job.kind !== "post" && job.kind !== "import") list.push({ act: "reuse", label: "复用参数", icon: RotateCcw, group: 1 });
    if (media) list.push({ act: "download", label: "下载", icon: Download, group: 1 });
    if (ACTIVE.has(job.status)) list.push({ act: "cancel", label: "取消", icon: CircleStop, group: 2 });
    else list.push({ act: "delete", label: "删除", icon: Trash2, group: 2, danger: true });
    return list;
  }

  function download(job: Job) {
    const media = job.media[0];
    if (!media) return;
    const a = document.createElement("a");
    a.href = `${media.url}?download=1`;
    a.download = media.filename;
    a.click();
  }

  function run(act: string, job: Job) {
    ui.menu = null;
    if (act === "edit") return (tray.active[0] ?? useRefs()).addJob(job);   // 不吃图的模型：那一排会说不支持
    if (act === "ref") return tray.active[1]?.addJob(job);
    if (act === "inpaint") ui.editor = { mode: "mask", job };
    else if (act === "outpaint") ui.editor = { mode: "outpaint", job };
    else if (act === "reuse") composer.reuse(job);
    else if (act === "download") download(job);
    else if (act === "cancel") jobs.cancel(job);
    else if (act === "delete") jobs.remove(job);
    else if (act.startsWith("post:")) {
      const m = composer.postModels.find((x) => `post:${x.id}` === act);
      if (!m) return;
      // 有能调的参数（放大倍数）先弹一张参数单，没有就直接开跑
      if (m.params.some((p) => p.pop)) ui.sheet = { model: m, job };
      else composer.runPost(m, job, {});
    }
  }

  function viewerItem(job: Job): ViewerItem {
    const media = job.media[0];
    // 信息行（模型、参数、尺寸、种子、耗时，带图标）查看器按作品自己算，成品尺寸要等加载完才知道
    return {
      job: job.id, url: media.url, kind: media.kind, title: job.prompt || job.name || job.model_label, bits: [],
      w: media.width, h: media.height, thumb: thumbUrl(media),
    };
  }

  /** 查看器：作品库里有成品的那些，从这一张开始看 */
  function open(job: Job) {
    const items = jobs.list.filter((j) => j.media.length).map(viewerItem);
    const index = items.findIndex((it) => it.job === job.id);
    if (index < 0) return;
    ui.pop = null;
    ui.menu = null;
    ui.viewer = { items, index };
  }

  return { menu, run, open, viewerItem };
}
