import { describe, expect, it } from "vitest";
import { DownloadQueue } from "./weights";
import type { WeightKey } from "./models";

/** 每个下载等外面放行；记下顺序 */
function harness(fail: Partial<Record<WeightKey, string>> = {}) {
  const order: WeightKey[] = [];
  const gates = new Map<WeightKey, () => void>();
  let changes = 0;
  const queue = new DownloadQueue((key, on, signal) => new Promise<void>((resolve, reject) => {
    order.push(key);
    on(1);
    signal.addEventListener("abort", () => reject(new DOMException("已取消", "AbortError")));
    gates.set(key, () => (fail[key] ? reject(new Error(fail[key])) : resolve()));
  }), () => { changes++; });
  const release = async (key: WeightKey) => {
    await Promise.resolve();
    gates.get(key)!();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { queue, order, release, changes: () => changes };
}

describe("DownloadQueue", () => {
  it("一次下一个，按排进来的顺序；重复排不重复下", async () => {
    const h = harness();
    h.queue.add(["dit", "te"]);
    h.queue.add(["te", "vae"]);
    await Promise.resolve();
    expect(h.queue.state("dit").state).toBe("loading");
    expect(h.queue.state("te").state).toBe("queued");
    await h.release("dit");
    expect(h.queue.state("dit").state).toBe(null);
    expect(h.queue.state("te").state).toBe("loading");
    await h.release("te");
    await h.release("vae");
    await h.queue.idle();
    expect(h.order).toEqual(["dit", "te", "vae"]);
    expect(h.changes()).toBeGreaterThan(3);
  });

  it("下失败的记原因，接着下后面的；再排一次清掉原因", async () => {
    const h = harness({ dit: "哈希对不上" });
    h.queue.add(["dit", "vae"]);
    await h.release("dit");
    expect(h.queue.state("dit")).toEqual({ state: "failed", error: "哈希对不上" });
    expect(h.queue.state("vae").state).toBe("loading");
    await h.release("vae");
    await h.queue.idle();
    h.queue.add(["dit"]);
    expect(h.queue.state("dit").state).not.toBe("failed");
  });

  it("取消：停下在下的、清掉排着的，不算失败", async () => {
    const h = harness();
    h.queue.add(["dit", "te"]);
    await Promise.resolve();
    h.queue.cancel();
    await h.queue.idle();
    expect(h.order).toEqual(["dit"]);
    expect(h.queue.state("dit")).toEqual({ state: null, error: null });
    expect(h.queue.state("te").state).toBe(null);
  });
});
