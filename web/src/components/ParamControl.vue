<script setup lang="ts">
// 一个参数的控件，按参数类型渲染：常用胶囊的弹层、「高级」面板的一行（compact）、后处理参数单都用它
import { Check } from "@lucide/vue";
import { computed, onMounted, ref } from "vue";
import { choiceSpec, type LoraValue, tierBlock } from "../lib/params";
import { useComposer } from "../stores/composer";
import type { ChoiceParam, OptionSchema, Param, Values } from "../types";
import LoraControl from "./LoraControl.vue";
import SeedControl from "./SeedControl.vue";
import SizeControl from "./SizeControl.vue";

const props = defineProps<{
  param: Param;
  values: Values;
  first: boolean;                          // 弹层里第一个参数的名字已经是标题，不再写
  compact?: boolean;                       // 高级面板：名字在左边一列，选项一律分段
  aside?: (o: OptionSchema) => string;     // 单选卡片右边的一句（参数单写结果尺寸）
}>();
const emit = defineEmits<{ set: [id: string, value: unknown] }>();
const composer = useComposer();

const choice = computed(() => (props.param.kind === "choice" ? props.param as ChoiceParam : null));
const spec = computed(() => (choice.value ? choiceSpec(choice.value, props.values) : { options: [], default: null }));
// 选项自带说明（模式、倍数）用单选卡片把说明摊开；没有说明的用分段。高级面板里一律分段，说明写在下面一行
const cards = computed(() => !props.compact && spec.value.options.some((o) => o.note));
// 只能光生图的档：改图时不出，托盘里有参考图点不了（写清怎么才能用）
const options = computed(() => spec.value.options.filter((o) => !o.bare || composer.task === "generate"));
function blocked(o: OptionSchema): string {
  if (!o.ready) return "未下载";
  return o.bare && composer.inputs ? "去掉参考图才能用" : "";
}
// 这档清晰度跑不了（超清 15 秒）：只置灰、不写字（手机上一排放不下），桌面悬停说一句
function capped(o: OptionSchema): string {
  const tier = composer.model ? tierBlock(composer.model, props.values, o) : "";
  return tier && `${tier}档跑不了`;
}
// 卡片多了列表自己滚（固定最高）：打开弹层时把选中的那张滚到中间，不用找
const cardList = ref<HTMLElement | null>(null);
onMounted(() => {
  const list = cardList.value;
  const on = list?.querySelector<HTMLElement>(".rcard.on");
  if (list && on && list.scrollHeight > list.clientHeight) list.scrollTop = on.offsetTop - (list.clientHeight - on.offsetHeight) / 2;
});

const note = computed(() => {
  const p = choice.value;
  if (!p) return props.param.note;
  const hit = spec.value.options.find((o) => o.id === props.values[p.id]);
  const by = p.by ? composer.model?.params.find((q) => q.id === p.by) : null;
  const def = spec.value.options.find((o) => o.id === spec.value.default);
  return [
    cards.value ? "" : hit?.note,
    by && def ? `这个${by.key || by.label}下默认 ${def.chip}` : "",   // 步数跟着速度走：换档会回到这一档的默认
    p.note,
  ].filter(Boolean).join(" · ");
});

const on = computed(() => Boolean(props.values[props.param.id]));
const slider = computed(() => {
  const p = props.param;
  if (p.kind !== "slider") return null;
  const v = Number(props.values[p.id]);
  return { v, pct: `${((v - p.min) / (p.max - p.min)) * 100}%`, warn: p.warn_at !== null && v >= p.warn_at };
});

function number(e: Event): number {
  return Number((e.target as HTMLInputElement).value);
}
</script>

<template>
  <SizeControl v-if="param.kind === 'size'" :param="param" />
  <SeedControl v-else-if="param.kind === 'seed'" />
  <template v-else-if="param.kind === 'choice'">
    <div v-if="!first && !compact" class="pop-label"><span>{{ param.label }}</span></div>
    <div v-if="cards" ref="cardList" class="rcards">
      <button v-for="o in options" :key="String(o.id)" type="button" class="rcard"
              :class="{ on: o.id === values[param.id] }" :disabled="Boolean(blocked(o) || capped(o))"
              :title="capped(o) || undefined" @click="emit('set', param.id, o.id)">
        <b>{{ o.label }}<i v-if="o.dot" class="odot" :class="o.dot"></i><span v-if="blocked(o)" class="otag">{{ blocked(o) }}</span></b>
        <span v-if="o.note" class="rnote">{{ o.note }}</span>
        <em v-if="aside">{{ aside(o) }}</em>
        <Check v-else-if="o.id === values[param.id]" class="check" :size="18" :stroke-width="2.2" />
      </button>
    </div>
    <div v-else class="seg">
      <button v-for="o in options" :key="String(o.id)" type="button" :class="{ on: o.id === values[param.id] }"
              :disabled="Boolean(blocked(o) || capped(o))" :title="capped(o) || undefined" @click="emit('set', param.id, o.id)">
        {{ o.label }}<i v-if="o.dot" class="odot" :class="o.dot"></i><span v-if="blocked(o)" class="otag">{{ blocked(o) }}</span>
      </button>
    </div>
    <p v-if="note" :class="compact ? 'fnote' : 'pop-note'">{{ note }}</p>
  </template>
  <template v-else-if="param.kind === 'toggle'">
    <div class="trow">
      <div>
        <b v-if="!compact">{{ param.label }}</b>
        <small v-if="param.note">{{ param.note }}</small>
      </div>
      <button type="button" class="switch" :class="{ on }" role="switch" :aria-checked="on" :aria-label="param.label"
              :disabled="!param.ready" @click="emit('set', param.id, !on)"></button>
    </div>
  </template>
  <template v-else-if="slider && param.kind === 'slider'">
    <div class="range">
      <span v-if="!compact" class="k">{{ param.label }}</span>
      <input type="range" class="slider" :min="param.min" :max="param.max" :step="param.step" :value="slider.v"
             :style="{ '--p': slider.pct }" :aria-label="param.label" @input="emit('set', param.id, number($event))" />
      <output>{{ slider.v.toFixed(param.digits) }}</output>
    </div>
    <p v-if="slider.warn" class="pop-note warn">{{ param.warn }}</p>
  </template>
  <LoraControl v-else-if="param.kind === 'lora'" :param="param" :value="values[param.id] as LoraValue | null"
               @set="(v) => emit('set', param.id, v)" />
</template>
