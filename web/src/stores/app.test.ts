import { describe, expect, it } from "vitest";
import type { WeightKey, WeightView } from "../types";
import { batchProgress, nextBatch } from "./app";

const row = (key: WeightKey, size: number, have: number, state: WeightView["state"]): WeightView => ({
  key, use: "出图", label: key, file: `${key}.gguf`, size, have, license: "", available: true, state, error: null,
});

describe("下载进度按整轮算", () => {
  it("一个文件下完后百分比不往回跳", () => {
    let batch: WeightKey[] = [];
    const step = (list: WeightView[]) => {
      batch = nextBatch(list, batch);
      return batchProgress(list, batch)?.pct ?? null;
    };
    expect(step([row("dit", 100, 50, "loading"), row("te", 100, 0, "queued"), row("vae", 10, 10, "ready")])).toBe(25);
    // dit 下完、te 刚开始：只算在下的会掉到 0%
    expect(step([row("dit", 100, 100, "ready"), row("te", 100, 0, "loading"), row("vae", 10, 10, "ready")])).toBe(50);
    expect(step([row("dit", 100, 100, "ready"), row("te", 100, 50, "loading"), row("vae", 10, 10, "ready")])).toBe(75);
  });

  it("都下完清空这一轮，下回从新的一轮算", () => {
    const done = [row("dit", 100, 100, "ready"), row("te", 100, 100, "ready")];
    expect(nextBatch(done, ["dit", "te"])).toEqual([]);
    expect(batchProgress(done, [])).toBeNull();
    const again = [row("dit", 100, 100, "ready"), row("te", 100, 100, "ready"), row("vision", 40, 10, "loading")];
    expect(batchProgress(again, nextBatch(again, []))?.pct).toBe(25);
  });
});
