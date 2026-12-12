<script setup lang="ts">
// 局部重绘 / 扩图共用的整屏外壳：画布（默认插槽）居中，「取消 / 标题 / 完成」浮在上面，工具条浮在下面。
// Esc 同「取消」；Ctrl+Z 这类各编辑器自己的快捷键在各自组件里
import { Check, LoaderCircle, X } from "@lucide/vue";
import { onBeforeUnmount, onMounted } from "vue";
import { useUi } from "../stores/ui";

defineProps<{ title: string; hint: string; busy: boolean; ready: boolean }>();
const emit = defineEmits<{ done: [] }>();
const ui = useUi();

function close() {
  ui.editor = null;
}

function key(e: KeyboardEvent) {
  if (e.key === "Escape") close();
}

onMounted(() => document.addEventListener("keydown", key));
onBeforeUnmount(() => document.removeEventListener("keydown", key));
</script>

<template>
  <div class="editor" role="dialog" aria-modal="true" :aria-label="title">
    <slot />
    <div class="ed-top">
      <button type="button" class="btn ed-cancel" title="取消（Esc）" @click="close">
        <X class="i" :size="18" :stroke-width="1.75" />取消
      </button>
      <div class="ed-title"><b>{{ title }}</b><span>{{ hint }}</span></div>
      <button type="button" class="btn btn-primary ed-done" :disabled="busy || !ready" @click="emit('done')">
        <LoaderCircle v-if="busy" class="i spin" :size="18" :stroke-width="2" />
        <Check v-else class="i" :size="18" :stroke-width="2" />完成
      </button>
    </div>
    <div class="ed-tools"><slot name="tools" /></div>
  </div>
</template>
