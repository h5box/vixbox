<script setup lang="ts">
import {
  Brush, Clapperboard, Cloud, Ellipsis, Expand, FolderInput, Hourglass, ImageIcon, Play, Sparkles, TriangleAlert, X,
} from "@lucide/vue";
import { type Component, computed, nextTick, ref } from "vue";
import { type Action, useJobActions } from "../composables/jobActions";
import { thumbUrl } from "../lib/api";
import { EDIT_NAMES, fmtDuration, HOVER } from "../lib/format";
import { paramIcon } from "../lib/icons";
import { isActive, keyframesText, spreadTimes } from "../lib/params";
import { useApp } from "../stores/app";
import { useComposer } from "../stores/composer";
import { useJobs } from "../stores/jobs";
import { useUi } from "../stores/ui";
import type { ImagesParam, Job, TimesParam } from "../types";

const props = defineProps<{ job: Job }>();
const ui = useUi();
const app = useApp();
const jobs = useJobs();
const composer = useComposer();
const actions = useJobActions();
const more = ref<HTMLElement>();
const menu = ref<HTMLElement>();
const expanded = ref(false);
const previewing = ref(false);   // 桌面上悬停在视频卡片上：这时才建播放器

const STATUS: Record<string, string> = { done: "完成", error: "失败", canceled: "已取消", lost: "已丢失" };
const QUICK = new Set(["edit", "reuse", "download"]);   // 悬停直接给的三个，完整的在「⋯」里
const RING = 2 * Math.PI * 18;                            // 进度环周长（r = 18）

interface Tag { icon: Component; text: string }

const media = computed(() => props.job.media[0] ?? null);
// 成品尺寸：后处理的参数行写这个（卡片放的是缩略图，读不出原图多大）
const pixels = computed(() => media.value?.width ? `${media.value.width} × ${media.value.height}` : "");
const state = computed(() => media.value ? "done"
  : props.job.status === "running" ? "live" : props.job.status === "queued" ? "queue" : "failed");
const model = computed(() => composer.data?.models.find((m) => m.id === props.job.model) ?? null);
// 后处理作品没有自己的提示词，写原作品的；导入的写原文件名
const prompt = computed(() => {
  const j = props.job;
  const parent = j.parent ? jobs.byId(j.parent) : null;
  return j.prompt || parent?.prompt || j.name || parent?.name || j.model_label;
});
// 引擎表里找不到的，只可能是后来从 engines.json 拿掉的远端
const remote = computed(() => app.engines.find((e) => e.id === props.job.engine)?.remote ?? true);
// 远端名单独挂标签，服务端 summary 开头那一截就不再重复
const summary = computed(() => props.job.summary.split(" · ").filter((b) => b && b !== props.job.engine_label).join(" · "));
const meta = computed(() => (props.job.kind === "post" || props.job.kind === "import") && pixels.value ? pixels.value
  : [model.value?.short || props.job.model_label, summary.value].filter(Boolean).join(" · "));

// 用了哪些图就写上：「首帧」「3 张关键帧」「首帧 · 2 张参考图」（按 schema 找参数，不认参数 id）
const refs = computed(() => {
  const params = model.value?.params ?? [];
  const values = props.job.values;
  return params.filter((q): q is ImagesParam => q.kind === "images").flatMap((p) => {
    const ids = values[p.id];
    if (!Array.isArray(ids) || !ids.length) return [];
    // 关键帧按时间写，跟服务端 summary 一套；早先没存时间的作品就是均匀排的
    const t = params.find((q): q is TimesParam => q.kind === "times" && q.images === p.id && isActive(q, values, "generate"));
    if (t) {
      const total = Number(values[t.duration]) || 0;
      const times = values[t.id];
      return [keyframesText(Array.isArray(times) ? times.map(Number) : spreadTimes(ids.map(() => null), total), total)];
    }
    return [ids.length > 1 ? `${ids.length} 张${p.slots.label}` : p.slots.label];
  }).join(" · ");
});

// 左上角的类型标签：视频时长、局部重绘、扩图、导入、放大 ×2、远端跑的写远端名；在跑 / 排队的先写是图片还是视频
const tags = computed<Tag[]>(() => {
  const j = props.job;
  const list: Tag[] = [];
  if (media.value?.kind === "video") list.push({ icon: Play, text: clock.value });
  else if (!media.value && j.kind !== "post" && j.task === "generate") {
    const base = j.kind === "video" ? "视频" : "图片";
    list.push({ icon: j.kind === "video" ? Clapperboard : ImageIcon, text: refs.value ? `${base} · ${refs.value}` : base });
  }
  if (j.task !== "generate") list.push({ icon: j.task === "inpaint" ? Brush : Expand, text: EDIT_NAMES[j.task] });
  if (j.kind === "import") list.push({ icon: FolderInput, text: "导入" });
  if (j.kind === "post") {
    const icon = paramIcon(model.value?.params.find((p) => p.icon)?.icon) ?? Sparkles;
    list.push({ icon, text: `${model.value?.short || j.model_label} ${summary.value}`.trim() });
  }
  if (remote.value) list.push({ icon: Cloud, text: j.engine_label });
  return list;
});

// 视频时长：服务端取回成品时记的（平时不建播放器，读不到元数据）；早先的作品没记就只画图标
const clock = computed(() => {
  const t = Math.round(media.value?.duration ?? 0);
  return Number.isFinite(t) && t > 0 ? `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}` : "";
});

// ── 在跑 / 排队 / 失败 ──
// 引擎发来的采样预览（每步一张，生成才有）：有就铺满卡片，一步步变清楚；带上第几张，换了才重新取
const preview = computed(() => (props.job.status === "running" && props.job.preview
  ? `/api/jobs/${props.job.id}/preview?n=${props.job.preview}` : null));
// 还没有预览时的垫底图：首帧、第一张参考图，改图是原图（按参数类型找，不认 id）；
// 分块放大的原图可能有 16384²，垫原作品的缩略图
const cover = computed(() => {
  const b = props.job.blocks;
  if (b) return b.base ? thumbUrl({ url: b.base }) : null;
  const v = props.job.values;
  for (const p of model.value?.params ?? []) {
    const id = p.kind === "images" ? (v[p.id] as string[] | undefined)?.[0] : p.kind === "picture" ? v[p.id] : null;
    if (typeof id === "string" && id) return `/uploads/${id}`;
  }
  return null;
});
// 分块放大的阶段服务端写好了「第 12 / 64 块」，进度只给进度环用
const stage = computed(() => {
  const p = props.job.progress;
  const name = props.job.stage || "生成中";
  return p && p.max && !props.job.blocks ? `${name} ${p.value} / ${p.max}` : name;
});
// 进度环还差多少；没有进度（加载模型、取回成品）就是 null，转圈
const gap = computed(() => {
  const p = props.job.progress;
  return p && p.max ? RING * (1 - Math.max(0, Math.min(1, p.value / p.max))) : null;
});
const elapsed = computed(() => {
  const since = props.job.started_at || props.job.created_at;
  const took = since ? fmtDuration(jobs.now - since) : "";
  return took ? `已用 ${took}` : "";
});
const waiting = computed(() => {
  const n = jobs.ahead(props.job);
  return n ? `前面还有 ${n} 个` : "等引擎接手";
});
const failLabel = computed(() => STATUS[props.job.status] ?? "失败");
// 报错跟状态是同一句时（「已取消」）别写两遍
const error = computed(() => props.job.error && props.job.error !== failLabel.value ? props.job.error : "");

// 卡片底部常驻的按钮（它们没有成品，进不了预览器）：在跑、排队给取消，停了的给复用参数、删除
const foot = computed<Action[]>(() => {
  const list = actions.menu(props.job);
  if (state.value === "failed") return list.filter((a) => a.act === "reuse" || a.act === "delete");
  const cancel = list.find((a) => a.act === "cancel");
  if (!cancel) return [];
  return [state.value === "queue" ? { ...cancel, icon: X } : cancel];
});

// ── 完成的：悬停出操作，点画面进预览器 ──
const items = computed(() => actions.menu(props.job));
const quick = computed(() => items.value.filter((a) => QUICK.has(a.act)));
const menuOpen = computed(() => ui.menu === props.job.id);

// 桌面上鼠标停在视频卡片上才建播放器静音循环预览，移开就拆掉（作品多了也不会开出一堆播放器）；
// 触屏没有悬停，点开再看
function enter() {
  if (media.value?.kind === "video" && HOVER?.matches) previewing.value = true;
}

function leave() {
  previewing.value = false;
}

function toggleMenu() {
  const opening = !menuOpen.value;
  ui.pop = null;   // 同一时间只开一个弹出的东西
  ui.menu = opening ? props.job.id : null;
  if (opening) nextTick(place);
}

// 菜单挂在 body 上（卡片 overflow: hidden，项一多就被裁掉），贴着「⋯」右缘；
// 上面放得下（不压到顶栏）往上开，不然往下
function place() {
  const m = menu.value;
  const b = more.value?.getBoundingClientRect();
  if (!m || !b) return;
  const w = m.offsetWidth;
  const h = m.offsetHeight;
  const top = b.top - h - 6 >= 64 ? b.top - h - 6 : Math.min(b.bottom + 6, window.innerHeight - h - 8);
  m.style.left = `${Math.max(8, Math.min(b.right - w, window.innerWidth - w - 8))}px`;
  m.style.top = `${Math.max(8, top)}px`;
}
</script>

<template>
  <article class="card" :class="[`is-${state}`, { 'menu-open': menuOpen }]">
    <div v-if="media" class="card-media has-media" :class="{ previewing }" @click="actions.open(job)"
         @mouseenter="enter" @mouseleave="leave">
      <!-- 卡片只放缩略图（视频是第一帧）；悬停的视频盖一层播放器，不给控件（点击交给格子开预览器） -->
      <img class="card-img" :src="thumbUrl(media)" :alt="prompt" loading="lazy" draggable="false" />
      <video v-if="previewing" class="card-img" :src="media.url" autoplay muted loop playsinline></video>
      <!-- 平时只有画面；唯一常驻的是视频角标（封面是静帧，得知道它是视频） -->
      <span v-if="media.kind === 'video'" class="tag card-badge"><Play :size="11" :stroke-width="2.4" class="i" />{{ clock }}</span>
      <div class="card-ov">
        <div class="card-tags">
          <span v-for="(t, i) in tags" :key="i" class="tag"><component :is="t.icon" :size="12" :stroke-width="2" class="i" /><span v-if="t.text">{{ t.text }}</span></span>
        </div>
        <div class="card-bot">
          <p class="card-prompt">{{ prompt }}</p>
          <div class="card-row">
            <span class="card-meta" :title="meta">{{ meta }}</span>
            <span class="card-acts">
              <button v-for="a in quick" :key="a.act" type="button" class="ib ib-g" :title="a.label" :aria-label="a.label"
                      @click.stop="actions.run(a.act, job)"><component :is="a.icon" :size="16" :stroke-width="1.75" class="i" /></button>
              <button ref="more" type="button" class="ib ib-g card-more" :class="{ on: menuOpen }" data-more
                      title="更多操作" aria-label="更多操作" aria-haspopup="menu" :aria-expanded="menuOpen"
                      @click.stop="toggleMenu"><Ellipsis :size="16" :stroke-width="2" class="i" /></button>
            </span>
          </div>
        </div>
      </div>
    </div>

    <div v-else class="card-media" :class="{ 'can-open': job.blocks && state !== 'failed' }"
         @click="job.blocks && actions.open(job)">
      <!-- 失败 / 已取消 / 已丢失：不转圈；报错最多三行，点一下看全文（手机上看不到悬停提示） -->
      <div v-if="state === 'failed'" class="fail-c" :class="{ expanded }" @click="expanded = !expanded">
        <TriangleAlert :size="20" :stroke-width="2" class="i" />
        <b data-stage>{{ failLabel }}</b>
        <p v-if="error" data-elapsed :title="error">{{ error }}</p>
      </div>
      <template v-else>
        <img v-if="state === 'live' && preview" class="card-preview" :src="preview" alt="" draggable="false" />
        <img v-else-if="state === 'live' && cover" class="card-blur" :src="cover" alt="" draggable="false" />
        <div v-if="state === 'live'" class="sheen"></div>
        <div class="card-tags">
          <span v-for="(t, i) in tags" :key="i" class="tag"><component :is="t.icon" :size="12" :stroke-width="2" class="i" /><span v-if="t.text">{{ t.text }}</span></span>
        </div>
        <div class="live-c">
          <svg v-if="state === 'live'" class="ring" :class="{ spin: gap === null }" viewBox="0 0 44 44" aria-hidden="true">
            <g transform="rotate(-90 22 22)">
              <circle class="bg" cx="22" cy="22" r="18" />
              <circle class="fg" cx="22" cy="22" r="18" :stroke-dasharray="RING" :stroke-dashoffset="gap ?? RING * 0.72" />
            </g>
          </svg>
          <Hourglass v-else :size="22" class="i" />
          <b data-stage>{{ state === "live" ? stage : "排队中" }}</b>
          <span data-elapsed>{{ state === "live" ? elapsed : waiting }}</span>
        </div>
      </template>
      <div class="card-foot">
        <p :title="prompt">{{ prompt }}</p>
        <span class="card-acts">
          <button v-for="a in foot" :key="a.act" type="button" class="ib" :class="{ danger: a.danger }" :title="a.label"
                  :aria-label="a.label" @click.stop="actions.run(a.act, job)"><component :is="a.icon" :size="16" class="i" /></button>
        </span>
      </div>
    </div>

    <Teleport to="body">
      <div v-if="menuOpen" ref="menu" class="menu card-menu" role="menu">
        <template v-for="(a, i) in items" :key="a.act">
          <hr v-if="i && a.group !== items[i - 1].group" />
          <button type="button" role="menuitem" :class="{ danger: a.danger }" @click.stop="actions.run(a.act, job)">
            <component :is="a.icon" :size="16" :stroke-width="1.75" class="i" />{{ a.label }}
          </button>
        </template>
      </div>
    </Teleport>
  </article>
</template>
