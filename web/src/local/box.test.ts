import { describe, expect, it } from "vitest";
import { readProgress, type SdJob, serverArgs, tierEnv } from "./box";

const job = (stage: string, unit: string | null, completed: number | null, total: number | null,
  preview?: { step: number; total_steps: number }): Pick<SdJob, "progress" | "preview"> => ({
  progress: { stage, unit, completed, total },
  preview: preview ? { pass: 1, b64_json: "", ...preview } : null,
});

describe("sd-server 进度换成卡片阶段", () => {
  it("采样前的 loading 是载入模型", () => {
    const r = readProgress(job("loading", "tensors", 10, 900), null);
    expect(r).toEqual({ stage: "载入模型", steps: null, seen: null });
  });

  it("采样开始后每步重载权重的 loading 仍算采样，步数取最近的", () => {
    let r = readProgress(job("sampling", "steps", 0, 8), null);
    expect(r.stage).toBe("采样");
    expect(r.steps).toEqual({ value: 0, max: 8 });
    // 轮询错过了第 1、2 步的采样事件，只赶上 loading，但预览带着步数
    r = readProgress(job("loading", "tensors", 300, 900, { step: 2, total_steps: 8 }), r.seen);
    expect(r).toMatchObject({ stage: "采样", steps: { value: 2, max: 8 } });
    // 没有新预览时沿用上次的步数
    r = readProgress(job("loading", "tensors", 600, 900), r.seen);
    expect(r).toMatchObject({ stage: "采样", steps: { value: 2, max: 8 } });
  });

  it("采样前的分块是编码原图、参考图", () => {
    expect(readProgress(job("tiling", "tiles", 1, 4), null).stage).toBe("编码原图");
  });

  it("只见过预览也认得出在采样；步数走满后的 loading 是载入 VAE", () => {
    let r = readProgress(job("loading", "tensors", 1, 900, { step: 1, total_steps: 8 }), null);
    expect(r).toMatchObject({ stage: "采样", steps: { value: 1, max: 8 } });
    r = readProgress(job("loading", "tensors", 1, 2, { step: 8, total_steps: 8 }), r.seen);
    expect(r).toMatchObject({ stage: "解码", steps: null });
    r = readProgress(job("tiling", "tiles", 3, 16), r.seen);
    expect(r.stage).toBe("解码");
  });
});

describe("显存档", () => {
  const files = { dit: "d.gguf", te: "t.gguf", vae: "v.safetensors" };
  it("8–12 GB：各段跑完放掉权重；16 GB：权重常驻、预算更大", () => {
    expect(serverArgs(files, "8g").join(" ")).toContain("--params-backend disk");
    expect(serverArgs(files, "16g")).not.toContain("--params-backend");
    expect(Number(tierEnv("16g").GGML_WEBGPU_MEMORY_MIB)).toBeGreaterThan(Number(tierEnv("8g").GGML_WEBGPU_MEMORY_MIB));
  });
});
