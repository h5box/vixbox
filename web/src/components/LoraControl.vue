<script setup lang="ts">
// 用户 LoRA：下拉按钮点开二级列表（多了带搜索），挂上以后出强度滑杆；一次只挂一个
import { Check, ChevronDown, Layers } from "@lucide/vue";
import { computed, ref } from "vue";
import type { LoraValue } from "../lib/params";
import type { LoraParam } from "../types";

const props = defineProps<{ param: LoraParam; value: LoraValue | null }>();
const emit = defineEmits<{ set: [value: LoraValue | null] }>();
const open = ref(false);
const query = ref("");

const current = computed(() => (props.value
  ? props.param.options.find((o) => o.id === props.value?.name)?.label ?? props.value.name : ""));
const shown = computed(() => {
  const q = query.value.trim().toLowerCase();
  return q ? props.param.options.filter((o) => o.id.toLowerCase().includes(q)) : props.param.options;
});
const pct = computed(() => props.value
  ? `${((props.value.strength - props.param.min) / (props.param.max - props.param.min)) * 100}%` : "0%");

function pick(name: string | null) {
  open.value = false;
  query.value = "";
  emit("set", name ? { name, strength: props.value?.strength ?? props.param.default } : null);
}
</script>

<template>
  <p v-if="!param.options.length" class="fnote empty">loras/{{ param.folder }}/ 下还没有</p>
  <template v-else>
    <button type="button" class="select" :aria-expanded="open" @click="open = !open">
      <Layers :size="15" /><span>{{ current || "不挂" }}</span><ChevronDown :size="15" />
    </button>
    <div v-if="open" class="opt-list">
      <!-- 在输入区的表单里：回车会直接提交开跑，这里只是搜完了 -->
      <input v-if="param.options.length > 8" v-model="query" class="inp" placeholder="搜索 LoRA" aria-label="搜索 LoRA"
             @keydown.enter.prevent />
      <button type="button" class="opt" :class="{ on: !value }" @click="pick(null)">
        <span>不挂</span><Check v-if="!value" :size="15" />
      </button>
      <button v-for="o in shown" :key="o.id" type="button" class="opt" :class="{ on: value?.name === o.id }" :title="o.id"
              @click="pick(o.id)">
        <span>{{ o.label }}</span><Check v-if="value?.name === o.id" :size="15" />
      </button>
    </div>
    <div v-if="value" class="range">
      <span class="k">强度</span>
      <input type="range" class="slider" :min="param.min" :max="param.max" :step="param.step" :value="value.strength"
             :style="{ '--p': pct }" aria-label="LoRA 强度"
             @input="emit('set', { name: value.name, strength: Number(($event.target as HTMLInputElement).value) })" />
      <output>{{ value.strength.toFixed(2) }}</output>
    </div>
    <p v-if="param.note" class="fnote">{{ param.note }}</p>
  </template>
</template>
