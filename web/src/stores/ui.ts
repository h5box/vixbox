import { defineStore } from "pinia";
import { computed, ref, shallowRef, watch } from "vue";
import type { Job, Media, Model } from "../types";

/** kind：""（做完了）、"info"（提醒一下，比如参考图收起来、放回来）、"bad"（出错） */
export interface Toast { id: number; message: string; kind: "" | "info" | "bad" }

export interface ViewerItem {
  url: string;
  kind: Media["kind"];
  title: string;
  bits: (string | null)[];
  job?: string;        // 作品
  trash?: boolean;     // 回收站里的作品（只能恢复、彻底删除）
  w?: number;          // 原图像素（作品记着的；参考图挑比例时读过的）：瓦片几何到之前先按它摆
  h?: number;
  thumb?: string;      // 缩略图：先垫在画布上、翻页时两边那张
  tiles?: string;      // 有瓦片的（outputs 下的图）：相对路径
  live?: string;       // 在拼的分块放大（任务号）：画布垫原图的瓦片，上面是拼到哪儿的
  ref?: number;        // 托盘里的第几张（lane 那一排里）
  lane?: number;       // 托盘的第几排（视频：0 关键帧、1 参考图）
}

export const useUi = defineStore("ui", () => {
  const pop = ref<string | null>(null);        // 开着的 chip 弹层（pop id，或 model / engine）
  const menu = ref<string | null>(null);       // 开着「⋯」菜单的那张卡
  const viewer = shallowRef<{ items: ViewerItem[]; index: number } | null>(null);
  const editor = shallowRef<{ mode: "mask" | "outpaint"; job: Job } | null>(null);
  const sheet = shallowRef<{ model: Model; job: Job } | null>(null);   // 后处理的参数单
  const model3d = shallowRef<Job | null>(null);   // 以前转 3D 的成品在 3D 视图里看（盖在查看器上面）
  const trash = ref(false);                    // 回收站页开着
  const toasts = ref<Toast[]>([]);
  let seq = 0;

  function toast(message: string, kind: Toast["kind"] = "", ms = 0): Toast {
    const t: Toast = { id: ++seq, message, kind };
    toasts.value.push(t);
    setTimeout(() => dismiss(t.id), ms || (kind === "bad" ? 6000 : 3200));
    return t;
  }

  function dismiss(id: number) {
    toasts.value = toasts.value.filter((t) => t.id !== id);
  }

  function togglePop(name: string) {
    menu.value = null;                  // 同一时间只开一个弹出的东西
    pop.value = pop.value === name ? null : name;
  }

  // 返回键关最上面那层：查看器、编辑器、弹层这些在回收站页上面，先关它们，回收站页留着
  function closeTop() {
    if (model3d.value) {   // 3D 视图盖在查看器上：先只关它
      model3d.value = null;
      return;
    }
    if (pop.value || menu.value || viewer.value || editor.value || sheet.value) {
      pop.value = null;
      menu.value = null;
      viewer.value = null;
      editor.value = null;
      sheet.value = null;
    } else {
      trash.value = false;
    }
  }

  // ── 手机返回键 ──
  // 弹层、菜单、查看器、编辑器、回收站开着时压一格历史：返回键 / 返回手势先关掉它们，而不是离开整页
  // （离开再回来是重新加载，托盘里的参考图就没了）。同一时间最多压一格：从弹层直接进查看器时
  // 那一格接着用——先退再压的话，异步的退和同步的压会打架。
  const overlay = computed(() => Boolean(pop.value || menu.value || viewer.value || editor.value || sheet.value
    || model3d.value || trash.value));
  let held = false;
  let backing = false;   // 自己调了 history.back()，还在等 popstate

  function hold() {
    if (held) return;
    held = true;
    // 上一格还在退：这时压的话，退会落到新压的这格上，刚打开的东西被当成返回键关掉。等 popstate 回来再补压
    if (!backing) history.pushState({ imagineOverlay: true }, "");
  }

  function release() {
    if (!held || overlay.value) return;
    held = false;
    if (backing) return;   // 这一格还没来得及补压，不用退
    backing = true;
    history.back();
  }

  watch(overlay, (open) => (open ? hold() : release()));

  window.addEventListener("popstate", () => {
    if (backing) {
      backing = false;
      if (held) history.pushState({ imagineOverlay: true }, "");
      return;
    }
    if (!held) return;
    held = false;       // 返回键已经把那一格退掉了，关的时候别再退一次
    closeTop();
    if (overlay.value) hold();   // 下面还有一层（回收站页）：再压一格给它
  });

  return { pop, menu, viewer, editor, sheet, model3d, trash, toasts, overlay, toast, dismiss, togglePop };
});
