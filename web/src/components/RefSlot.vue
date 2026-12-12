<script setup lang="ts">
// 输入区左上角的素材位：没有图是一张「＋」卡（加第一排：视频的关键帧、图片的参考图）；有了叠成一摞（几排的图叠在一起，
// 悬停 / 点一下浮出托盘，一排一排改，视频的参考图在托盘第二排加）。视频跟图片一样只有这一块。
// 改图时是那张底图。模型不吃图就整块不出
import { ImagePlus } from "@lucide/vue";
import { computed } from "vue";
import { thumbUrl } from "../lib/api";
import { EDIT_NAMES } from "../lib/format";
import { useComposer } from "../stores/composer";
import { useTray } from "../stores/refs";
import { useUi } from "../stores/ui";

const emit = defineEmits<{ pick: [lane: number]; tray: []; hover: [inside: boolean] }>();
const composer = useComposer();
const tray = useTray();
const ui = useUi();

const first = computed(() => tray.active[0] ?? null);
const hint = computed(() => (first.value?.param?.hint ? `（${first.value.param.hint}）` : ""));   // 插件写的「拖进来 · 粘贴 · 点击选择」
// 一摞上写「2 张关键帧、1 张参考图」
const told = computed(() => tray.active.filter((l) => l.items.length).map((l) => `${l.items.length} 张${l.what}`).join("、"));
const shown = computed(() => Boolean(composer.edit) || first.value !== null || !composer.ready);

function viewEdit() {
  const e = composer.edit;
  if (e) ui.viewer = { items: [{ url: e.url, kind: "image", title: EDIT_NAMES[e.task], bits: [] }], index: 0 };
}
</script>

<template>
  <div v-if="shown" class="cmp-media">
    <!-- 改图中：底图（重绘叠着涂的红、扩图补了灰边，跟模型看到的一样），紫色描边说明「现在在改这张」 -->
    <button v-if="composer.edit" type="button" class="edit-src" :class="{ op: composer.edit.task === 'outpaint' }"
            :title="`${EDIT_NAMES[composer.edit.task]} · 点开看大图`" @click="viewEdit">
      <img :src="composer.edit.url" :alt="EDIT_NAMES[composer.edit.task]" />
      <span class="edit-l">{{ composer.edit.task === "outpaint" ? "扩图" : "重绘" }}</span>
    </button>
    <template v-else-if="first">
      <button v-if="tray.stacked" type="button" class="ref-stack" :class="{ open: ui.pop === 'tray', uploading: tray.uploading }"
              data-pop="tray" :title="`${told} · 悬停或点一下展开`" @click="emit('tray')"
              @mouseenter="emit('hover', true)" @mouseleave="emit('hover', false)">
        <img v-for="item in tray.items.slice(-3)" :key="item.key" class="rs" :src="thumbUrl(item)" alt="" draggable="false" />
        <i v-if="tray.uploading" class="upl"></i>
        <span class="ref-n">{{ tray.items.length }}</span>
      </button>
      <button v-else type="button" class="ref-add" :title="`添加${first.what}${hint}`" @click="emit('pick', first.lane)">
        <ImagePlus :size="20" /><small>{{ first.what }}</small>
      </button>
    </template>
    <button v-else type="button" class="ref-add" disabled title="引擎连上以后才能加参考图">
      <ImagePlus :size="20" /><small>参考图</small>
    </button>
  </div>
</template>
