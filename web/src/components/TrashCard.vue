<script setup lang="ts">
// 回收站里的一张：画面（点开看大图）、名字、还剩几天、恢复、彻底删除（点两下）
import { Play, RotateCcw, Trash2, TriangleAlert } from "@lucide/vue";
import { computed } from "vue";
import { useArm } from "../composables/arm";
import { thumbUrl } from "../lib/api";
import { tilesOf } from "../lib/tiles/source";
import { useTrash } from "../stores/trash";
import { useUi } from "../stores/ui";
import type { TrashedJob } from "../types";

const props = defineProps<{ job: TrashedJob }>();
const trash = useTrash();
const ui = useUi();
const { armed, press } = useArm();

const media = computed(() => props.job.media[0] ?? null);
const title = computed(() => props.job.prompt || props.job.name || props.job.model_label);
const left = computed(() => daysLeft(props.job));

function daysLeft(job: TrashedJob): number {
  return Math.max(1, Math.ceil((job.purge_at - Date.now() / 1000) / 86400));
}

// 看大图：回收站里有成品的那些连着看，查看器底下只有恢复、彻底删除
function open() {
  const items = trash.list.filter((j) => j.media.length).map((j) => {
    const m = j.media[0];
    return {
      job: j.id, trash: true, url: m.url, kind: m.kind, title: j.prompt || j.name || j.model_label,
      bits: [j.model_label, j.summary, `还剩 ${daysLeft(j)} 天自动清除`],
      w: m.width, h: m.height, thumb: thumbUrl(m), tiles: m.kind === "image" ? tilesOf(m.url) : undefined,
    };
  });
  ui.viewer = { items, index: Math.max(0, items.findIndex((it) => it.job === props.job.id)) };
}
</script>

<template>
  <article class="card tcard">
    <img v-if="media" class="card-img" :src="thumbUrl(media)" :alt="title" loading="lazy" draggable="false" @click="open" />
    <div v-else class="tcard-fail"><TriangleAlert :size="20" :stroke-width="2" class="i" /></div>
    <span v-if="media?.kind === 'video'" class="tag card-badge"><Play :size="11" :stroke-width="2.4" class="i" /></span>
    <div class="tcard-ov">
      <p class="tcard-t" :title="title">{{ title }}</p>
      <div class="tcard-row">
        <span class="tcard-left">还剩 {{ left }} 天</span>
        <button type="button" class="ib ib-g" title="恢复到作品" aria-label="恢复" @click="trash.restore(job)">
          <RotateCcw :size="15" :stroke-width="1.75" class="i" />
        </button>
        <button type="button" class="ib ib-g tcard-x" :class="{ armed }" :title="armed ? '再点一次彻底删除' : '彻底删除'"
                aria-label="彻底删除" @click="press(() => trash.purge(job))">
          <Trash2 :size="15" :stroke-width="1.75" class="i" /><span v-if="armed">确定？</span>
        </button>
      </div>
    </div>
  </article>
</template>
