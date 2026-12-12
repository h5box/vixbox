<script setup lang="ts">
// 「高级」面板：schema 里标了 advanced 的参数排成表单（左边名字、右边控件），控件还是 ParamControl
import { computed } from "vue";
import { useComposer } from "../stores/composer";
import ParamControl from "./ParamControl.vue";

const composer = useComposer();
// 记住的档这台上没下载：手机上没有悬停，就写在那一行下面
const warn = computed(() => new Map(composer.warnings.map((f) => [f.param.id, f.text])));
</script>

<template>
  <div class="form">
    <template v-for="p in composer.advanced" :key="p.id">
      <span class="flabel">{{ p.key || p.label }}</span>
      <div class="fctl" :data-param="p.id">
        <ParamControl :param="p" :values="composer.values" first compact @set="composer.setValue" />
        <p v-if="warn.get(p.id)" class="fnote warn">{{ warn.get(p.id) }}</p>
      </div>
    </template>
  </div>
</template>
