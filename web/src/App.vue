<script setup lang="ts">
import { onMounted, ref } from "vue";
import ComposerBar from "./components/ComposerBar.vue";
import DropVeil from "./components/DropVeil.vue";
import GalleryGrid from "./components/GalleryGrid.vue";
import MaskEditor from "./components/MaskEditor.vue";
import OutpaintEditor from "./components/OutpaintEditor.vue";
import PostSheet from "./components/PostSheet.vue";
import ToastList from "./components/ToastList.vue";
import TopBar from "./components/TopBar.vue";
import MediaViewer from "./components/MediaViewer.vue";
import TrashView from "./components/TrashView.vue";
import WeightsSheet from "./components/WeightsSheet.vue";
import { connectEvents } from "./lib/events";
import { useApp } from "./stores/app";
import { useComposer } from "./stores/composer";
import { useJobs } from "./stores/jobs";
import { useTray } from "./stores/refs";
import { useTrash } from "./stores/trash";
import { useUi } from "./stores/ui";

const app = useApp();
const ui = useUi();
const composer = useComposer();
const tray = useTray();
const jobs = useJobs();
const trash = useTrash();
const bootFailed = ref(false);

/** 点击时经过的元素（点完之后被重新渲染掉的节点也算在里面） */
function inside(e: Event, selector: string): boolean {
  return e.composedPath().some((n) => n instanceof Element && n.matches(selector));
}

onMounted(async () => {
  try {
    await app.boot();
  } catch {
    bootFailed.value = true;
    return;
  }
  await Promise.all([composer.loadModels(), jobs.loadFirst()]);
  await connectEvents({
    job: jobs.upsert,
    deleted: jobs.dropped,
    trash: trash.changed,
    engines(list) {
      app.setEngines(list);
      composer.loadModels();   // 模型下好、引擎起来 / 挂了：模型表、就绪状态跟着变
    },
    weights(list) {
      app.weights = list;
    },
  });
  if (!app.weightsReady && !app.downloading) ui.weights = true;   // 头一回打开：先下模型
});

// 弹层或卡片菜单开着时点作品区：只把它收起来，这一下不再顺带点中底下的卡片
// （手机上常常一下就进了查看器，或者点到了别的卡片）。输入条里的点击照常走；
// [data-pop] 是弹层的开关和弹层本身（顶栏的引擎胶囊和下拉也是）
document.addEventListener("click", (e) => {
  if (!ui.pop && !ui.menu) return;
  if (ui.viewer || ui.editor || ui.sheet || ui.weights) return;
  if (inside(e, ".composer, .card-menu, [data-more], [data-pop], .toasts")) return;
  e.stopPropagation();
  e.preventDefault();
  ui.pop = null;
  ui.menu = null;
}, true);

// 点弹层和它的开关以外的地方收起弹层；菜单外面点一下收起菜单
document.addEventListener("click", (e) => {
  if (ui.pop && !inside(e, ".pop, [data-pop]")) ui.pop = null;
  if (ui.menu && !inside(e, ".card-menu, [data-more]")) ui.menu = null;
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || ui.viewer || ui.editor || ui.sheet || ui.weights) return;   // 那几个自己管 Esc
  if (ui.menu) ui.menu = null;
  else if (ui.pop) ui.pop = null;
  else ui.trash = false;
});

// 粘贴的图放进托盘：第一排还放得下就第一排，不然下一排
document.addEventListener("paste", (e) => {
  if (!tray.active.length || ui.editor || ui.sheet) return;
  const files = [...(e.clipboardData?.items ?? [])]
    .filter((i) => i.type.startsWith("image/"))
    .map((i) => i.getAsFile())
    .filter((f): f is File => f !== null);
  if (files.length) tray.addFiles(files);
});

// 手机弹键盘只改高度，这时关弹层的话种子框就没法输了；宽度变了（转屏、拉窗口）才关，弹层位置是按 chip 算的
let lastWidth = window.innerWidth;
window.addEventListener("resize", () => {
  if (window.innerWidth === lastWidth) return;
  lastWidth = window.innerWidth;
  ui.pop = null;
});
</script>

<template>
  <p v-if="bootFailed" class="boot-fail">本地服务没起来：这个浏览器可能不支持 OPFS 或 IndexedDB</p>
  <template v-else>
    <TopBar />
    <GalleryGrid />
    <!-- 作品滚到输入区后面时沉进暗处：从底色渐隐到透明，输入区始终压得住 -->
    <div class="cmp-fade" aria-hidden="true"></div>
    <ComposerBar />
    <TrashView v-if="ui.trash" />
    <MediaViewer v-if="ui.viewer" />
    <MaskEditor v-if="ui.editor?.mode === 'mask'" :job="ui.editor.job" />
    <OutpaintEditor v-if="ui.editor?.mode === 'outpaint'" :job="ui.editor.job" />
    <PostSheet v-if="ui.sheet" :model="ui.sheet.model" :job="ui.sheet.job" />
    <WeightsSheet v-if="ui.weights" />
    <DropVeil />
    <ToastList />
  </template>
</template>
