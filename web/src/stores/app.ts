import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api, post } from "../lib/api";
import type { AppInfo, Engine, WeightKey, WeightView } from "../types";

export const useApp = defineStore("app", () => {
  const limits = ref<AppInfo["limits"]>({ prompt_chars: 2000, upload_bytes: 50 << 20, edit_pixels: 8192 * 8192 });
  const engine = ref<Engine | null>(null);     // 本机（盒子里的 sd-server）
  const weights = ref<WeightView[]>([]);       // 模型文件：下好没有、在下多少
  const trash = ref(0);                        // 回收站里几条

  /** 出图必需的都下好了 */
  const weightsReady = computed(() => weights.value.length > 0
    && weights.value.every((w) => w.use !== "出图" || w.state === "ready"));
  /** 在下或排着：顶栏写进度 */
  const downloading = computed(() => {
    const busy = weights.value.filter((w) => w.state === "loading" || w.state === "queued");
    if (!busy.length) return null;
    const size = busy.reduce((n, w) => n + w.size, 0);
    const have = busy.reduce((n, w) => n + w.have, 0);
    return { have, size, pct: Math.floor((have / Math.max(1, size)) * 100) };
  });

  function setEngines(list: Engine[]) {
    engine.value = list[0] ?? null;
  }

  async function boot() {
    const [info, list] = await Promise.all([api<AppInfo>("/api/app"), api<WeightView[]>("/api/weights")]);
    limits.value = info.limits;
    trash.value = info.trash;
    setEngines(info.engines);
    weights.value = list;
  }

  async function fetchWeights(keys: WeightKey[]) {
    await post("/api/weights/fetch", { keys });
  }

  async function cancelWeights() {
    await post("/api/weights/cancel");
  }

  return { limits, engine, weights, weightsReady, downloading, trash, setEngines, boot, fetchWeights, cancelWeights };
});
