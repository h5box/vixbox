import { localService } from "../local";
import type { Media, UploadInfo } from "../types";

// 缩略图：跟 /media 同一个相对路径，成品落盘时就做好的长边 640 的 WebP；
// 卡片、封面、后处理面板用它，点开大图、下载才要原图
export function thumbUrl(m: Pick<Media, "url">): string {
  return m.url.replace(/^\/media\//, "/thumbs/");
}

// /api/* 交给页面里的本地服务（local/router.ts）。错误都是 {"error": "…"}（400 不认识 / 404 / 409 / 503 引擎或
// 权重），直接拿来当提示
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await (await localService()).fetch(path, init);
  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try { data = JSON.parse(text); } catch { data = { error: text.slice(0, 200) }; }
  }
  if (!res.ok) throw new Error((data as { error?: string }).error || `请求失败（${res.status}）`);
  return data as T;
}

export function post<T>(path: string, body?: unknown): Promise<T> {
  return api<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function upload(file: Blob, name = "image.png"): Promise<UploadInfo> {
  const form = new FormData();
  form.append("file", file, name);
  return api<UploadInfo>("/api/uploads", { method: "POST", body: form });
}
