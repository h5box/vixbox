import type { EditTask, Engine } from "../types";

export const EDIT_NAMES: Record<EditTask, string> = { inpaint: "局部重绘", outpaint: "扩图" };

export function fmtDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 60) return `${Math.round(seconds)} 秒`;
  const m = Math.floor(seconds / 60);
  return `${m} 分 ${Math.round(seconds - m * 60)} 秒`;
}

export function gpuName(raw: string | null | undefined): string {
  // Comfy 给的是 "cuda:0 NVIDIA GeForce RTX 5060 Ti : cudaMallocAsync"
  return String(raw || "GPU")
    .replace(/^cuda:\d+\s*/, "")
    .replace(/\s*:\s*cuda\w*$/i, "")
    .replace(/^NVIDIA GeForce /, "")
    .trim() || "GPU";
}

export function engineGpu(e: Engine | null): string {
  if (!e || !e.gpu) return "";
  const vram = e.vram_total ? ` · ${(e.vram_total / 1024 ** 3).toFixed(0)}G` : "";
  return gpuName(e.gpu) + vram;
}

export const HOVER = typeof window !== "undefined" ? window.matchMedia("(hover: hover)") : null;
export const COARSE = typeof window !== "undefined" ? window.matchMedia("(pointer: coarse)") : null;
