<script setup lang="ts">
// 托盘（悬停 / 点那一摞浮出来）：一排一排（视频上面关键帧、下面参考图，图片模型就一排），每排拖动排序、移出、
// 再加一张（「＋」永远在最后）；两排之间拖一下就换用途；参考图拖进描述插指代；点缩略图进查看器。
// 关键帧：缩略图上写时间，点一张选中、下面改它的时间，再点才进查看器
import { Plus, X } from "@lucide/vue";
import { computed, ref } from "vue";
import { thumbUrl } from "../lib/api";
import { useComposer } from "../stores/composer";
import { type RefLane, useTray } from "../stores/refs";
import KeyframeTime from "./KeyframeTime.vue";

const emit = defineEmits<{ pick: [lane: number] }>();
const composer = useComposer();
const tray = useTray();
const boxes: Record<number, HTMLElement | null> = {};
const mark = ref<{ lane: number; at: number } | null>(null);   // 拖动时的落点：插到哪一排的第几张前面

const many = computed(() => tray.active.length > 1);   // 两排才写排头，一排的标题在弹层头上
const aspect = computed(() => (tray.followed ? `比例已跟着第 1 张设成 ${tray.followed}，手动改过就不再跟`
  : composer.aspectPinned ? "比例是手动选的，不跟图走；托盘清空后再跟" : ""));
// 只有一排：说明和比例写在一起放最下面；两排：各排的说明放在排头的悬停提示里（弹层要放得进输入区上面），比例单独一行
const note = computed(() => {
  const bits = [many.value ? "" : tray.active[0]?.slots?.note ?? "", aspect.value].filter(Boolean);
  return bits.length ? `${bits.join("。")}。` : "";
});

function dropIndex(lane: number, x: number): number {
  const items = [...(boxes[lane]?.querySelectorAll(".tray-it") ?? [])];
  const i = items.findIndex((node) => {
    const rect = node.getBoundingClientRect();
    return x < rect.left + rect.width / 2;
  });
  return i < 0 ? items.length : i;
}

function start(e: DragEvent, l: RefLane, index: number) {
  tray.dragging = { lane: l.lane, index };
  if (!e.dataTransfer) return;
  e.dataTransfer.effectAllowed = "copyMove";
  // 带上 text/plain，拖到描述里时浏览器会给出插入光标
  e.dataTransfer.setData("text/plain", l.token(index) ?? "");
}

function end() {
  tray.dragging = null;
  mark.value = null;
}

function over(e: DragEvent, lane: number) {
  if (tray.dragging === null) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
  mark.value = { lane, at: dropIndex(lane, e.clientX) };
}

function leave(e: DragEvent, lane: number) {
  if (tray.dragging !== null && mark.value?.lane === lane && !boxes[lane]?.contains(e.relatedTarget as Node | null)) {
    mark.value = null;
  }
}

function drop(e: DragEvent, l: RefLane) {
  const from = tray.dragging;
  if (from === null) return;
  e.preventDefault();
  e.stopPropagation();
  const at = dropIndex(l.lane, e.clientX);
  if (from.lane === l.lane) l.move(from.index, at);
  else tray.transfer(from, l.lane, at);   // 拖到另一排：换用途，落在拖到的位置
  end();
}

// 拖动排序、换排、拖进描述插指代都靠 HTML5 拖放，手机上用不了：查看器底部给按钮
function view(l: RefLane, index: number) {
  if (l.keyframes && index !== l.editing) {
    l.editing = index;
    return;
  }
  tray.view(l.lane, index);
}

function title(l: RefLane, index: number): string {
  const other = many.value ? `，拖到另一排换成${tray.active.find((o) => o !== l)?.what}` : "";
  if (l.keyframes) return `${l.label(index)} · ${index === l.editing ? "点开看大图" : "点一下改它的时间"} · 拖动排序${other}`;
  const token = l.token(index);
  return `${l.items[index].name || l.what} · 点开看大图 · 拖动排序${token ? `，拖进描述插入 ${token}` : ""}${other}`;
}

function marked(lane: number, i: number, count: number): Record<string, boolean> {
  const m = mark.value;
  return { drop: m?.lane === lane && m.at === i, "drop-end": m?.lane === lane && m.at === count && i === count - 1 };
}
</script>

<template>
  <section v-for="l in tray.active" :key="l.lane" class="tray-row" :data-lane="l.lane">
    <div v-if="many" class="tray-hd" :title="l.slots?.note">
      <b>{{ l.what }}</b><em>{{ l.items.length }} / {{ l.cap }}</em>
      <span v-if="l.items.length" class="pop-sub">{{ l.howTo }}</span>
    </div>
    <!-- 别的排拖过来、这排又是空的：整排描一圈虚线 -->
    <div :ref="(el) => { boxes[l.lane] = el as HTMLElement | null; }" class="tray"
         :class="{ 'drop-in': mark?.lane === l.lane && tray.dragging?.lane !== l.lane && !l.items.length }"
         @dragover="over($event, l.lane)" @dragleave="leave($event, l.lane)" @drop="drop($event, l)">
      <div v-for="(item, i) in l.items" :key="item.key" class="tray-it"
           :class="{ sel: l.keyframes && l.editing === i, drag: tray.dragging?.lane === l.lane && tray.dragging.index === i,
                     uploading: item.uploading, ...marked(l.lane, i, l.items.length) }"
           draggable="true" :title="title(l, i)" @click="view(l, i)" @dragstart="start($event, l, i)" @dragend="end">
        <img :src="thumbUrl(item)" :alt="item.name" draggable="false" />
        <i v-if="item.uploading" class="upl"></i>
        <span class="tray-n">{{ l.label(i) }}</span>
        <button type="button" class="tray-x" title="移出" @click.stop="l.remove(i)"><X :size="12" :stroke-width="2.6" /></button>
      </div>
      <button v-if="l.items.length < l.cap" type="button" class="tray-add"
              :title="`再加一张${l.what}（拖进来 · 粘贴 · 点击选择）`" @click="emit('pick', l.lane)"><Plus :size="20" /></button>
    </div>
    <KeyframeTime v-if="l.keyframes" :lane="l.lane" />
  </section>
  <p v-if="note" class="pop-note">{{ note }}</p>
</template>
