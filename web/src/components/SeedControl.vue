<script setup lang="ts">
import { Dice5, Lock, LockOpen } from "@lucide/vue";
import { useComposer } from "../stores/composer";
import { useUi } from "../stores/ui";

const composer = useComposer();
const ui = useUi();

function input(e: Event) {
  const box = e.target as HTMLInputElement;
  composer.setSeed(box.value);
  if (box.value !== composer.seed) box.value = composer.seed;   // 只收数字，别的字当场去掉
}

// 种子框在表单里，回车（手机键盘上的「前往」）会直接提交开跑。这里回车只是填完了
function enter(e: KeyboardEvent) {
  if (e.isComposing) return;
  e.preventDefault();
  ui.pop = null;
}
</script>

<template>
  <div class="frow seed-row">
    <input class="inp" inputmode="numeric" placeholder="随机" aria-label="种子" :value="composer.seed"
           @input="input" @keydown.enter="enter" />
    <button type="button" class="sq" title="换一个" @click="composer.randomSeed()"><Dice5 :size="17" /></button>
    <button type="button" class="sq" :class="{ on: composer.seedLocked }" :title="composer.seedLocked ? '解锁种子' : '锁定种子'"
            :aria-pressed="composer.seedLocked" @click="composer.toggleLock()">
      <Lock v-if="composer.seedLocked" :size="16" /><LockOpen v-else :size="16" />
    </button>
  </div>
  <p class="fnote">{{ composer.seedLocked ? "已锁定：生成完不清空，方便同种子对照" : "留空每次随机；锁定后生成完不清空" }}</p>
</template>
