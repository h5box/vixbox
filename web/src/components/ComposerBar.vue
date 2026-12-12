<script setup lang="ts">
// 输入区：五个区位置固定——A 素材（左上）、B 描述、C 控制行（模式 → 模型 → 比例 → 常用参数 → 高级）、D 发送（右下）。
// 引擎在顶栏右上角，这里只给被动提示：远端时卡片描边带琥珀、发送键挂云朵。弹层都走 ui.pop（一次一个、压一格历史）
import {
  ArrowUp, Brush, Clapperboard, Cloud, Cpu, Expand, ImageIcon, LoaderCircle, Power, RefreshCw, RotateCcw,
  TriangleAlert, WifiOff, X,
} from "@lucide/vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { COARSE, EDIT_NAMES, HOVER } from "../lib/format";
import { isActive } from "../lib/params";
import { MODES, useApp } from "../stores/app";
import { useComposer } from "../stores/composer";
import { useRefs, useTray } from "../stores/refs";
import { useUi } from "../stores/ui";
import AdvancedPanel from "./AdvancedPanel.vue";
import ModelList from "./ModelList.vue";
import ParamControl from "./ParamControl.vue";
import PillRow from "./PillRow.vue";
import RefSlot from "./RefSlot.vue";
import RefTray from "./RefTray.vue";

const app = useApp();
const composer = useComposer();
const refs = useRefs();   // 第一排（只有一排时弹层头上写它的张数）
const tray = useTray();
const ui = useUi();
const pickLane = ref(0);  // 文件选择框选好的图放哪一排（素材位、托盘各排的「＋」点开时记下）
const inner = ref<HTMLElement>();
const card = ref<HTMLElement>();
const popEl = ref<HTMLElement>();
const box = ref<HTMLTextAreaElement>();
const file = ref<HTMLInputElement>();
const focused = ref(false);
const dropTarget = ref(false);
const tip = ref<{ text: string; x: number } | null>(null);
let observer: ResizeObserver | null = null;

const PHONE = window.matchMedia("(max-width: 640px)");
const CALM = window.matchMedia("(prefers-reduced-motion: reduce)");
const MODE_ICONS = { image: ImageIcon, video: Clapperboard };

// ── 弹层 ──
// 输入区自己的：模型、各颗常用胶囊、高级、参考图托盘（关键帧的时间也在里面改）。别的名字（顶栏的引擎下拉…）不归这里画
const owned = computed(() => {
  const list = ["model", ...composer.pills.map((p) => p.pop)];
  if (composer.advanced.length) list.push("advanced");
  if (tray.stacked) list.push("tray");
  return list;
});
const popParams = computed(() => {
  const m = composer.model;
  if (!m || !ui.pop) return [];
  return m.params.filter((p) => p.pop === ui.pop && !p.advanced && isActive(p, composer.values, composer.task))
    .sort((a, b) => a.order - b.order);
});
const kind = computed(() => {
  const pop = ui.pop;
  if (!pop || !owned.value.includes(pop)) return null;
  if (pop === "model" || pop === "advanced" || pop === "tray") return pop;
  return popParams.value.some((p) => p.kind === "size") ? "size" : "param";
});
const popTitle = computed(() => {
  if (kind.value === "model") return app.mode === "video" ? "视频模型" : "图片模型";
  if (kind.value === "advanced") return "高级";
  if (kind.value === "tray") return tray.active.map((l) => l.what).join(" · ") || "参考图";
  if (kind.value === "size") return "比例 · 清晰度";
  const p = popParams.value[0];
  return !p ? "" : p.key || (p.kind === "toggle" ? p.chip_on : p.label);
});
const where = computed(() => (app.engine?.remote ? { icon: Cloud, text: `在 ${app.engine.label} 上` } : { icon: Cpu, text: "在本机上" }));
// 一排：写这排怎么用；两排：各排排头写自己的，这里说怎么换排（触屏上拖不了，换排在点开的大图底下）
const traySub = computed(() => (tray.active.length > 1
  ? (COARSE?.matches ? "点开大图能换到另一排" : "两排之间拖一下就换用途") : refs.howTo));

// 换了模型 / 模式 / 任务以后，开着的那个弹层可能已经没有了
watch(owned, (now, before) => {
  if (ui.pop && before.includes(ui.pop) && !now.includes(ui.pop)) ui.pop = null;
});

function openPop(name: string) {
  const opening = ui.pop !== name;
  ui.togglePop(name);
  if (opening && name === "model") composer.loadModels();   // 封面、耗时、下没下好都会随历史变
}

// 桌面：贴着触发它的胶囊左缘，超出输入区右缘就往回推；露了一半的胶囊先滑进来。手机上是底部抽屉，不用算
function place() {
  const node = popEl.value;
  const host = inner.value;
  if (!node || !host || !ui.pop) return;
  node.style.left = "";
  if (PHONE.matches) return;
  // data-pop 同时挂在开关和弹层本身上（全局点击靠它认），这里找的是开关
  const anchor = host.querySelector<HTMLElement>(`[data-pop="${CSS.escape(ui.pop)}"]:not(.pop)`);
  if (!anchor) return;
  anchor.scrollIntoView({ block: "nearest", inline: "nearest" });
  const a = anchor.getBoundingClientRect();
  const h = host.getBoundingClientRect();
  node.style.left = `${Math.max(0, Math.min(a.left - h.left - 6, h.width - node.offsetWidth))}px`;
}

// 从一颗胶囊直接换到另一颗（同一类弹层）也要重新贴
watch(() => [ui.pop, kind.value], () => nextTick(place));

// ── 参考图托盘：桌面悬停那一摞 150ms 浮出，离开摞和托盘 300ms 收；点过那一摞、在托盘里按过（选关键帧、拖滑杆、
//    移出）就钉住，点外面才收（拖滑杆拖出托盘外也不收）。触屏点一下开关 ──
let trayTimer = 0;
let pinned = false;
watch(() => ui.pop, (pop) => { if (pop !== "tray") pinned = false; });

function trayHover(inside: boolean) {
  if (!HOVER?.matches) return;
  window.clearTimeout(trayTimer);
  if (inside && !ui.pop && !ui.menu) {
    trayTimer = window.setTimeout(() => { if (!ui.pop && !ui.menu && tray.stacked) ui.togglePop("tray"); }, 150);
  } else if (!inside && ui.pop === "tray" && !pinned) {
    trayTimer = window.setTimeout(() => {
      // 正从托盘里往外拖（排序、拖进描述）时不收，不然拖着的那张没了
      if (ui.pop === "tray" && !pinned && tray.dragging === null) ui.pop = null;
    }, 300);
  }
}

function trayClick() {
  window.clearTimeout(trayTimer);
  if (ui.pop === "tray" && pinned) {
    ui.pop = null;
    return;
  }
  if (ui.pop !== "tray") ui.togglePop("tray");
  pinned = true;
}

function trayHold() {
  window.clearTimeout(trayTimer);
  pinned = true;
}

// ── 退档说明：悬停挂着琥珀点的胶囊时，在它上方浮一句 ──
function showTip(text: string | null, el?: HTMLElement) {
  const host = inner.value;
  if (!text || !el || !host || !HOVER?.matches) {
    tip.value = null;
    return;
  }
  const a = el.getBoundingClientRect();
  tip.value = { text, x: a.left - host.getBoundingClientRect().left + a.width / 2 };
}

// ── 引擎不可用：卡片顶上一条，写清楚为什么发不出去、怎么办 ──
const notice = computed(() => {
  const d = composer.data;
  const e = app.engine;
  if (!d) return null;
  const back = Boolean(e?.remote && app.engines.some((x) => x.id === "local"));
  if (!d.ok) {
    return e?.remote
      ? { warm: false, icon: WifiOff, text: `${e.label} 连不上，拿不到模型表`, sub: "实例关了，或者地址换了", act: back ? "back" : "" }
      : { warm: false, icon: Power, text: "本机引擎没启动", sub: "先跑 scripts\\start.ps1", act: "retry" };
  }
  if (!composer.model) {
    const what = MODES.find((m) => m.id === app.mode)?.label ?? "";
    return { warm: true, icon: TriangleAlert, text: `这台上没有能用的${what}模型`, sub: "", act: back ? "back" : "" };
  }
  return null;
});

async function retry() {
  await app.refreshEngines().catch(() => {});
  await composer.loadModels();
}

// ── 描述 ──
const PLACEHOLDERS = { image: "描述画面、构图、光线和风格", video: "描述镜头、动作、对白和音效" };
const placeholder = computed(() => {
  if (composer.nagged) return "先写一句描述，再按回车";
  if (composer.task === "inpaint") return "写一句怎么改涂红的地方，比如：把拉花换成一片枫叶";
  if (composer.task === "outpaint") return "描述整张画面，扩出来的地方照着补";
  return PLACEHOLDERS[app.mode];
});
const count = computed(() => composer.prompt.length);
const limit = computed(() => app.limits.prompt_chars);

function enter(e: KeyboardEvent) {
  // 中文输入法选词时也会发回车（isComposing / keyCode 229），那一下是确认候选词，不能当成发送
  if (e.isComposing || e.keyCode === 229 || e.shiftKey) return;
  e.preventDefault();
  composer.submit();
}

// 最少两行，长了往下撑，216px 以后里面滚。宽度变了行数会变，resize 时也要重算
function grow() {
  const b = box.value;
  if (!b) return;
  b.style.height = "auto";
  b.style.height = `${Math.min(b.scrollHeight, 216)}px`;
}

watch(() => composer.prompt, () => nextTick(grow));

// 空着描述按了发送：不弹吐司，占位字变琥珀色、卡片轻轻抖两下
watch(() => composer.nagged, (n) => {
  if (n && !CALM.matches) {
    card.value?.animate([{ transform: "translateX(0)" }, { transform: "translateX(-4px)" },
      { transform: "translateX(4px)" }, { transform: "translateX(0)" }], { duration: 120, iterations: 2 });
  }
});

// ── 参考图拖进描述：在落点插入它的指代 ──
function caretFromPoint(x: number, y: number): number | null {
  // Chromium 真拖时不会把 textarea 的 selectionStart 挪到落点（实测会插到末尾），自己从坐标算
  const at = document.caretPositionFromPoint?.(x, y);
  return at && box.value && (at.offsetNode === box.value || box.value.contains(at.offsetNode)) ? at.offset : null;
}

function dragOver(e: DragEvent) {
  if (tray.dragging === null) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  dropTarget.value = true;
}

function drop(e: DragEvent) {
  const from = tray.dragging;
  if (from === null) return;
  e.preventDefault();
  e.stopPropagation();
  dropTarget.value = false;
  tray.dragging = null;
  const lane = useRefs(from.lane);
  const token = lane.token(from.index);
  if (!token) {
    ui.toast(`描述里不用指代${lane.what}`, "bad");
    return;
  }
  composer.insertText(token, caretFromPoint(e.clientX, e.clientY) ?? box.value?.selectionStart ?? null);
  ui.toast(`已插入第 ${from.index + 1} 张${lane.what}的指代`);
}

function pick(lane: number) {
  pickLane.value = lane;
  file.value?.click();
}

function pickFiles() {
  const input = file.value;
  if (!input?.files) return;
  useRefs(pickLane.value).addFiles(input.files);
  input.value = "";
  pickLane.value = 0;
}

// ── 发送 ──
const idle = computed(() => composer.needsPrompt && !composer.prompt.trim());
const remote = computed(() => Boolean(app.engine?.remote && composer.data?.ok));   // 连不上时是红条，不再提计费
const what = computed(() => (composer.task !== "generate" ? `开始${composer.task === "inpaint" ? "重绘" : "扩图"}`
  : app.mode === "video" ? "生成视频" : "生成图片"));
const sendTitle = computed(() => {
  if (!composer.ready) return !composer.data ? "模型表还没拿到" : !composer.data.ok ? "引擎连不上，发不出去" : "这台上没有能用的模型";
  // 触屏键盘上没有 Shift + 回车，别写
  const keys = COARSE?.matches ? "" : "（Enter；Shift + Enter 换行）";
  const fee = app.engine?.remote ? ` · 在 ${app.engine.label} 上跑，开机计费` : "";
  return what.value + keys + fee;
});

onMounted(() => {
  grow();
  // 输入区是 fixed 的：作品流底部留白、吐司位置、背后的渐隐都跟着卡片实际高度走
  observer = new ResizeObserver(() => {
    if (card.value) document.documentElement.style.setProperty("--cmp-h", `${card.value.offsetHeight}px`);
  });
  if (card.value) observer.observe(card.value);
  window.addEventListener("resize", grow);
});

onBeforeUnmount(() => {
  observer?.disconnect();
  window.removeEventListener("resize", grow);
  window.clearTimeout(trayTimer);
});
</script>

<template>
  <form class="composer" :data-mode="app.mode" @submit.prevent="composer.submit()">
    <div ref="inner" class="cmp">
      <!-- 手机上弹层是底部抽屉，背后压暗；点暗处关 -->
      <div v-if="kind" class="pop-veil" @click="ui.pop = null"></div>
      <div v-if="kind" ref="popEl" class="pop" :class="`pop-${kind}`" role="dialog" :aria-label="popTitle" :data-pop="ui.pop"
           @mouseenter="kind === 'tray' && trayHover(true)" @mouseleave="kind === 'tray' && trayHover(false)"
           @pointerdown="kind === 'tray' && trayHold()">
        <!-- 桌面上比例弹层不要标题（两段自己有小标题），手机抽屉上要 -->
        <div class="pop-hd" :class="{ 'm-only': kind === 'size' }">
          <span class="pop-title">{{ popTitle }}<em v-if="kind === 'tray' && tray.active.length === 1">{{ refs.items.length }} / {{ refs.cap }}</em></span>
          <span v-if="kind === 'model'" class="pop-sub"><component :is="where.icon" :size="12" />{{ where.text }}</span>
          <span v-else-if="kind === 'tray'" class="pop-sub">{{ traySub }}</span>
          <button v-else-if="kind === 'advanced'" type="button" class="txt-btn" title="清掉这个模型记住的高级项（常用项、种子锁不动）"
                  @click="composer.resetAdvanced()"><RotateCcw :size="13" />恢复默认</button>
          <button type="button" class="ib pop-x" title="关闭" @click="ui.pop = null"><X :size="18" /></button>
        </div>
        <ModelList v-if="kind === 'model'" />
        <AdvancedPanel v-else-if="kind === 'advanced'" />
        <RefTray v-else-if="kind === 'tray'" @pick="pick" />
        <ParamControl v-for="(p, i) in popParams" v-else :key="p.id" :param="p" :values="composer.values" :first="i === 0"
                      @set="composer.setValue" />
      </div>
      <div v-if="tip && !kind" class="tip" :style="{ left: `${tip.x}px` }"><TriangleAlert :size="13" />{{ tip.text }}</div>

      <div ref="card" class="cmp-card"
           :class="{ focus: focused, remote, nag: composer.nagged > 0 }">
        <div v-if="notice" class="cmp-notice" :class="{ warm: notice.warm }">
          <component :is="notice.icon" :size="16" />
          <span>{{ notice.text }}<small v-if="notice.sub">{{ notice.sub }}</small></span>
          <button v-if="notice.act === 'back'" type="button" class="btn" @click="composer.selectEngine('local')">
            <Cpu :size="14" />切回本机
          </button>
          <button v-else-if="notice.act === 'retry'" type="button" class="btn" @click="retry"><RefreshCw :size="14" />重新检测</button>
        </div>
        <div class="cmp-main">
          <RefSlot @pick="pick" @tray="trayClick" @hover="trayHover" />
          <!-- 托盘里的「＋」程序点它：这一下不往外冒，不然全局点击当成点了弹层外面，把托盘收了 -->
          <input ref="file" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden @click.stop
                 @change="pickFiles" @cancel="pickLane = 0" />
          <textarea id="prompt" ref="box" v-model="composer.prompt" class="cmp-text" rows="2" enterkeyhint="send"
                    spellcheck="false" :placeholder="placeholder" :maxlength="limit"
                    :class="{ nag: composer.nagged > 0, 'drop-target': dropTarget }"
                    @keydown.enter="enter" @focus="focused = true" @blur="focused = false"
                    @dragover="dragOver" @dragleave="dropTarget = false" @drop="drop"></textarea>
        </div>
        <div class="cmp-bar">
          <!-- C1：改图时换成一颗带退出的紫色标签；切到视频也会退出改图 -->
          <div v-if="composer.edit" class="edit-chip">
            <component :is="composer.edit.task === 'inpaint' ? Brush : Expand" :size="15" class="i" />
            <span>{{ EDIT_NAMES[composer.edit.task] }}</span>
            <button type="button" class="x" :title="`退出${EDIT_NAMES[composer.edit.task]}，回到生成`" @click="composer.exitEdit()">
              <X :size="14" :stroke-width="2" />
            </button>
          </div>
          <div v-else class="seg seg-mode" role="tablist">
            <button v-for="m in MODES" :key="m.id" type="button" role="tab" :class="{ on: app.mode === m.id }"
                    :aria-selected="app.mode === m.id" @click="composer.setMode(m.id)">
              <component :is="MODE_ICONS[m.id]" :size="16" /><span>{{ m.label }}</span>
            </button>
          </div>
          <span class="vsep"></span>
          <PillRow @open="openPop" @tip="showTip" />
          <div class="cmp-go">
            <span v-if="count >= limit * 0.9" class="cmp-count" :class="{ over: count > limit }">{{ count }}/{{ limit }}</span>
            <button type="submit" class="send" :class="{ idle }" :disabled="!composer.ready" :aria-busy="composer.busy"
                    :title="sendTitle" :aria-label="what">
              <LoaderCircle v-if="composer.busy" class="spin" :size="20" />
              <ArrowUp v-else :size="20" :stroke-width="2.25" />
              <span v-if="remote" class="send-fee"><Cloud :size="10" :stroke-width="2.8" /></span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </form>
</template>
