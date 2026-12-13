// 本地服务的入口：页面打开时起一次，界面的 api()、事件都经这里。?engine=fake 用不要显卡的假引擎（开发、测试）。
import { load, save } from "../lib/storage";
import { BoxEngine } from "./box";
import { type Engine, fakeEngine, isVramTier, type VramTier } from "./engine";
import { opfsFiles } from "./files";
import { canvasRaster } from "./raster";
import { router } from "./router";
import { type EventName, Service } from "./service";
import { indexedDbPersist, JobStore } from "./store";
import { weightStore } from "./weights";

export interface Local {
  fetch(path: string, init?: RequestInit): Promise<Response>;
  on(listener: (event: EventName, data: unknown) => void): () => void;
}

let local: Promise<Local> | null = null;

export function localService(): Promise<Local> {
  local ??= open();
  return local;
}

async function open(): Promise<Local> {
  const fake = new URLSearchParams(location.search).get("engine") === "fake";
  const [files, store, weights] = await Promise.all([opfsFiles(), JobStore.open(indexedDbPersist()), weightStore(fake)]);
  const vram = {
    get: (): VramTier => { const v = load("vixbox.vram", "8g"); return isVramTier(v) ? v : "8g"; },
    set: (v: VramTier) => save("vixbox.vram", v),
  };
  let service: Service | null = null;
  const engine: Engine = fake ? fakeEngine() : new BoxEngine({
    h5box: new URL("h5box/", location.href).href,
    apps: new URL("engine/", location.href).href,
    models: weights.directory,
    files: () => weights.files(),
    vram: vram.get,
    onChange: () => service?.engineChanged(),
    log: (line) => console.debug(`[sd] ${line}`),
  });
  service = new Service({ store, files, raster: canvasRaster, engine, weights, vram });
  weights.onChange(() => service?.weightsChanged());
  await service.start();
  return { fetch: router(service), on: (l) => service!.on(l) };
}
