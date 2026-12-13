import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api, post } from "../lib/api";
import type { AppInfo, Engine, WeightKey, WeightView } from "../types";

const isBusy = (w: WeightView) => w.state === "loading" || w.state === "queued";

/** 一轮下载 = 从有文件排进来到全都下完：新列表里在下的并进来，没有在下的就清空 */
export function nextBatch(list: WeightView[], batch: readonly WeightKey[]): WeightKey[] {
  const busy = list.filter(isBusy).map((w) => w.key);
  return busy.length ? [...new Set([...batch, ...busy])] : [];
}

/** 这一轮的进度，轮内下完的也算进去（只算在下的，下完一个百分比就往回跳）；没有在下的返回 null */
export function batchProgress(list: WeightView[], batch: readonly WeightKey[]) {
  if (!list.some(isBusy)) return null;
  const rows = list.filter((w) => isBusy(w) || batch.includes(w.key));
  const size = rows.reduce((n, w) => n + w.size, 0);
  const have = rows.reduce((n, w) => n + (w.state === "ready" ? w.size : w.have), 0);
  return { have, size, pct: Math.floor((have / Math.max(1, size)) * 100) };
}

export const useApp = defineStore("app", () => {
  const limits = ref<AppInfo["limits"]>({ prompt_chars: 2000, upload_bytes: 50 << 20, edit_pixels: 8192 * 8192 });
  const engine = ref<Engine | null>(null);     // 本机（盒子里的 sd-server）
  const weights = ref<WeightView[]>([]);       // 模型文件：下好没有、在下多少
  const trash = ref(0);                        // 回收站里几条

  /** 出图必需的都下好了 */
  const weightsReady = computed(() => weights.value.length > 0
    && weights.value.every((w) => w.use !== "出图" || w.state === "ready"));
  const batch = ref<WeightKey[]>([]);
  /** 在下或排着：顶栏写这一轮的进度 */
  const downloading = computed(() => batchProgress(weights.value, batch.value));

  function setWeights(list: WeightView[]) {
    weights.value = list;
    batch.value = nextBatch(list, batch.value);
  }

  function setEngines(list: Engine[]) {
    engine.value = list[0] ?? null;
  }

  async function boot() {
    const [info, list] = await Promise.all([api<AppInfo>("/api/app"), api<WeightView[]>("/api/weights")]);
    limits.value = info.limits;
    trash.value = info.trash;
    setEngines(info.engines);
    setWeights(list);
  }

  async function fetchWeights(keys: WeightKey[]) {
    await post("/api/weights/fetch", { keys });
  }

  async function cancelWeights() {
    await post("/api/weights/cancel");
  }

  async function setVram(value: string) {
    await post("/api/engines/vram", { value });
  }

  return { limits, engine, weights, weightsReady, downloading, trash, setEngines, setWeights, boot, fetchWeights,
    cancelWeights, setVram };
});
