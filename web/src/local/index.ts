// 本地服务的入口：页面打开时起一次，界面的 api()、事件都经这里。?engine=fake 用不要显卡的假引擎（开发、测试）。
import { BoxEngine } from "./box";
import { type Engine, fakeEngine } from "./engine";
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
  let service: Service | null = null;
  const engine: Engine = fake ? fakeEngine() : new BoxEngine({
    h5box: new URL("h5box/", location.href).href,
    apps: new URL("engine/", location.href).href,
    models: weights.directory,
    files: () => weights.files(),
    // 4096 起即 wasm32 记账的顶（4 GiB），sd.cpp 当作不设预算：DiT 整块常驻、一段跑完；设小了每步分段重传权重
    env: { GGML_WEBGPU_MEMORY_MIB: "4096" },
    onChange: () => service?.engineChanged(),
    log: (line) => console.debug(`[sd] ${line}`),
  });
  service = new Service({ store, files, raster: canvasRaster, engine, weights });
  weights.onChange(() => service?.weightsChanged());
  await service.start();
  return { fetch: router(service), on: (l) => service!.on(l) };
}
