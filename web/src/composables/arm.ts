// 点两下才算：第一下按钮变成「再点一次…」，3 秒内再点才真做。给找不回来的操作用（彻底删除、清空回收站）
import { onBeforeUnmount, ref } from "vue";

export function useArm(ms = 3000) {
  const armed = ref(false);
  let timer = 0;

  function press(run: () => void) {
    clearTimeout(timer);
    if (armed.value) {
      armed.value = false;
      run();
      return;
    }
    armed.value = true;
    timer = window.setTimeout(() => { armed.value = false; }, ms);
  }

  onBeforeUnmount(() => clearTimeout(timer));
  return { armed, press };
}
