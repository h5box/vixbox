<script setup lang="ts">
// 后处理的参数单（放大倍数…）：看一眼原图，选完开跑，出一条新作品挂在原作品下面。
// 插件带描述（放大的千问重画）就给一个输入框，可以不写：灰字是插件默认的那句
import { Sparkles, X } from "@lucide/vue";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { thumbUrl } from "../lib/api";
import { fmtDuration } from "../lib/format";
import { paramIcon } from "../lib/icons";
import { choiceSpec, effective, isActive } from "../lib/params";
import { useApp } from "../stores/app";
import { useComposer } from "../stores/composer";
import { useUi } from "../stores/ui";
import type { ChoiceParam, Job, Model, OptionSchema } from "../types";
import ParamControl from "./ParamControl.vue";

const props = defineProps<{ model: Model; job: Job }>();
const ui = useUi();
const app = useApp();
const composer = useComposer();
const text = ref("");
// 原图多大：服务端取回成品时记的（这里放的是缩略图，读不出来）；早先的作品没记就不写结果尺寸
const natural = computed(() => {
  const m = props.job.media[0];
  return m?.width && m.height ? { w: m.width, h: m.height } : null;
});

const values = computed(() => effective(props.model, composer.picked[props.model.id] ?? {}));
const params = computed(() => props.model.params.filter((p) => (p.pop || p.kind === "prompt")
  && isActive(p, values.value, "generate")));
const icon = computed(() => paramIcon(props.model.params.find((p) => p.icon)?.icon) ?? Sparkles);
const note = computed(() => {
  const median = props.model.stats.median;
  const took = median != null ? `${app.engine?.label ?? ""}中位 ${fmtDuration(median)}` : "";
  const source = props.job.media[0]?.kind === "video" ? "原视频" : "原图";
  return [took, `出一条新作品挂在${source}下面`].filter(Boolean).join(" · ");
});

function options(p: ChoiceParam): OptionSchema[] {
  return choiceSpec(p, values.value).options;
}

// 成品多大：插件没单独声明倍数，写成「×2」的选项就按倍数乘原图（跟用户读到的一个意思）；看不出倍数就不写
function result(o: OptionSchema): string {
  const k = Number(/^[×x]\s*(\d+(?:\.\d+)?)/i.exec(o.label.trim())?.[1]);
  const n = natural.value;
  return k && n ? `${Math.round(n.w * k)} × ${Math.round(n.h * k)}` : "";
}

function close() {
  ui.sheet = null;
}

function go() {
  close();
  composer.runPost(props.model, props.job, composer.picked[props.model.id] ?? {}, text.value.trim());   // 不是千问重画时 payload 不带描述
}

function key(e: KeyboardEvent) {
  if (e.key === "Escape") close();
}

onMounted(() => document.addEventListener("keydown", key));
onBeforeUnmount(() => document.removeEventListener("keydown", key));
</script>

<template>
  <div class="sheet-veil" @click.self="close">
    <div class="sheet" role="dialog" aria-modal="true" :aria-label="model.label">
      <div class="sheet-hd">
        <span class="sheet-ic"><component :is="icon" class="i" :size="18" :stroke-width="1.75" /></span>
        <div class="sheet-name"><b>{{ model.label }}</b><small>{{ note }}</small></div>
        <button type="button" class="ib" title="关闭（Esc）" aria-label="关闭" @click="close">
          <X class="i" :size="18" :stroke-width="1.75" />
        </button>
      </div>
      <div class="sheet-src">
        <img v-if="job.media[0]" :src="thumbUrl(job.media[0])" alt="" />
        <div>
          <p>{{ job.prompt || job.name || job.model_label }}</p>
          <small v-if="natural" class="num">{{ natural.w }} × {{ natural.h }}</small>
        </div>
      </div>
      <template v-for="p in params" :key="p.id">
        <!-- 选项自带说明、要写结果尺寸：画成单选卡片；别的参数类型照输入区弹层的控件 -->
        <div v-if="p.kind === 'choice'" class="sheet-param" role="radiogroup" :aria-label="p.label">
          <div class="sheet-k">{{ p.label }}</div>
          <button v-for="o in options(p)" :key="String(o.id)" type="button" role="radio" class="rcard"
                  :class="{ on: o.id === values[p.id] }" :aria-checked="o.id === values[p.id]" :disabled="!o.ready"
                  @click="composer.setValue(p.id, o.id, model)">
            <b>{{ o.label }}<small v-if="!o.ready" class="otag">未下载</small></b>
            <span v-if="o.note">{{ o.note }}</span>
            <em v-if="result(o)" class="num">{{ result(o) }}</em>
          </button>
          <p v-if="p.note" class="sheet-note">{{ p.note }}</p>
        </div>
        <label v-else-if="p.kind === 'prompt'" class="sheet-param">
          <span class="sheet-k">{{ p.label }}<small v-if="p.optional">（可不写）</small></span>
          <textarea v-model="text" class="sheet-ta" rows="3" spellcheck="false" :placeholder="p.placeholder"
                    :maxlength="app.limits.prompt_chars"></textarea>
          <span v-if="p.note" class="sheet-note">{{ p.note }}</span>
        </label>
        <ParamControl v-else :param="p" :values="values" :first="false" @set="(id, v) => composer.setValue(id, v, model)" />
      </template>
      <button type="button" class="btn btn-primary btn-block sheet-go" @click="go">
        <component :is="icon" class="i" :size="18" :stroke-width="1.75" />开始{{ model.label }}
      </button>
    </div>
  </div>
</template>
