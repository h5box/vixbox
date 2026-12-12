import type { EditTask } from "../types";

export const EDIT_NAMES: Record<EditTask, string> = { inpaint: "局部重绘", outpaint: "扩图" };

export function fmtDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 60) return `${Math.round(seconds)} 秒`;
  const m = Math.floor(seconds / 60);
  return `${m} 分 ${Math.round(seconds - m * 60)} 秒`;
}

/** 字节数写成 GB / MB（下载面板、提示条） */
export function fmtBytes(n: number): string {
  return n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(0, Math.round(n / 1e6))} MB`;
}

export const HOVER = typeof window !== "undefined" ? window.matchMedia("(hover: hover)") : null;
export const COARSE = typeof window !== "undefined" ? window.matchMedia("(pointer: coarse)") : null;
