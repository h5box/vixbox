import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api } from "../lib/api";
import { load, save } from "../lib/storage";
import type { AppInfo, Engine } from "../types";

export type Mode = "image" | "video";
export const MODES: { id: Mode; label: string }[] = [{ id: "image", label: "图片" }, { id: "video", label: "视频" }];

export const useApp = defineStore("app", () => {
  const limits = ref<AppInfo["limits"]>({ prompt_chars: 2000, upload_bytes: 16 * 1024 * 1024, edit_pixels: 8192 * 8192 });
  const engines = ref<Engine[]>([]);
  const engineId = ref(load("imagine.engine", "local"));
  const mode = ref<Mode>(load<string>("imagine.mode", "image") === "video" ? "video" : "image");
  const serverDown = ref(false);   // 事件流断了：界面服务自己没响应
  const trash = ref(0);            // 回收站里几条

  const engine = computed(() => engines.value.find((e) => e.id === engineId.value) ?? null);

  function setEngines(list: Engine[]) {
    engines.value = list;
    // 选过的那台已经从 engines.json 里拿掉了，回本机
    if (list.length && !list.some((e) => e.id === engineId.value)) setEngine("local");
  }

  function setEngine(id: string) {
    engineId.value = id;
    save("imagine.engine", id);
  }

  function setMode(m: Mode) {
    mode.value = m;
    save("imagine.mode", m);
  }

  async function boot() {
    const info = await api<AppInfo>("/api/app");
    limits.value = info.limits;
    trash.value = info.trash;
    setEngines(info.engines);
  }

  async function refreshEngines() {
    setEngines(await api<Engine[]>("/api/engines"));
  }

  return {
    limits, engines, engineId, engine, mode, serverDown, trash, setEngines, setEngine, setMode, boot, refreshEngines,
  };
});
