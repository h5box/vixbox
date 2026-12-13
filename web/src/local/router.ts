// 界面的 /api/* 请求在页面里直接交给本地服务（不出页面、不走网络）；返回跟 imagine 的 FastAPI 一样的 JSON。
// 错误一律 {"error": "…"}，状态码照 errors.ts。图片（/media、/thumbs、/uploads、/previews）由 sw.ts 从 OPFS 出。
import { HttpError, NotFound, RequestError } from "./errors";
import type { Service } from "./service";

type Handler = (m: RegExpMatchArray, q: URLSearchParams, init: RequestInit) => Promise<unknown> | unknown;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

function body(init: RequestInit): Record<string, unknown> {
  if (typeof init.body !== "string" || !init.body) return {};
  try {
    const parsed = JSON.parse(init.body);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return parsed;
  } catch { /* 下面报 */ }
  throw new RequestError("请求体要是 JSON 对象");
}

function file(init: RequestInit): File {
  const f = init.body instanceof FormData ? init.body.get("file") : null;
  if (!(f instanceof Blob)) throw new RequestError("缺少文件");
  return f as File;
}

const num = (q: URLSearchParams, key: string) => (q.has(key) ? Number(q.get(key)) : null);
const limit = (q: URLSearchParams) => num(q, "limit") ?? 40;

export function router(service: Service) {
  const routes: [string, RegExp, Handler][] = [
    ["GET", /^\/api\/app$/, () => service.app()],
    ["GET", /^\/api\/engines$/, () => service.engines()],
    ["POST", /^\/api\/engines\/vram$/, (_m, _q, init) => service.setVram(body(init).value)],
    ["GET", /^\/api\/models$/, () => service.models()],
    ["GET", /^\/api\/weights$/, () => service.weightList()],
    ["POST", /^\/api\/weights\/fetch$/, (_m, _q, init) => service.fetchWeights(body(init).keys)],
    ["POST", /^\/api\/weights\/cancel$/, () => service.cancelWeights()],
    ["POST", /^\/api\/uploads$/, (_m, _q, init) => service.saveUpload(file(init))],
    ["POST", /^\/api\/uploads\/from-media$/, (_m, _q, init) => {
      const b = body(init);
      return service.uploadFromMedia(String(b.url ?? ""), Boolean(b.ref));
    }],
    ["GET", /^\/api\/jobs$/, (_m, q) => service.jobs(num(q, "before"), limit(q))],
    ["POST", /^\/api\/jobs$/, (_m, _q, init) => service.create(body(init))],
    ["POST", /^\/api\/jobs\/import$/, (_m, _q, init) => {
      const f = file(init);
      return service.importFile(f.name ?? "", f);
    }],
    ["GET", /^\/api\/jobs\/([\w-]+)$/, (m) => service.job(m[1])],
    ["POST", /^\/api\/jobs\/([\w-]+)\/cancel$/, (m) => service.cancel(m[1])],
    ["DELETE", /^\/api\/jobs\/([\w-]+)$/, async (m) => { await service.delete(m[1]); return { ok: true }; }],
    ["GET", /^\/api\/trash$/, (_m, q) => service.trashPage(num(q, "before"), limit(q))],
    ["POST", /^\/api\/trash\/([\w-]+)\/restore$/, (m) => service.restore(m[1])],
    ["DELETE", /^\/api\/trash\/([\w-]+)$/, async (m) => { await service.purgeOne(m[1]); return { ok: true }; }],
    ["DELETE", /^\/api\/trash$/, async () => { await service.emptyTrash(); return { ok: true }; }],
  ];

  return async function localFetch(path: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(path, "http://local");
    const method = (init.method ?? "GET").toUpperCase();
    try {
      for (const [verb, pattern, handle] of routes) {
        const m = url.pathname.match(pattern);
        if (m && verb === method) return json(await handle(m, url.searchParams, init));
      }
      throw new NotFound(`没有这个接口：${method} ${url.pathname}`);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: (e as Error).message || String(e) }, 500);
    }
  };
}
