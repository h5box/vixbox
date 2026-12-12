// Service Worker：界面里的图片地址照 imagine 的写法不变，由这里从 OPFS 的 files/ 读出来（本地服务写进去的，
// 见 src/local/files.ts）；页面导航补上 COOP/COEP，让静态托管也跨源隔离（h5box 要 SharedArrayBuffer）。
const ROOT = "files";
const TYPES = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const ROUTES = [
  [/^\/media\/([\w.-]+)$/, "media", "public, max-age=31536000, immutable"],
  [/^\/thumbs\/([\w.-]+)$/, "thumbs", "public, max-age=31536000, immutable"],
  [/^\/uploads\/([\w.-]+)$/, "uploads", "public, max-age=31536000, immutable"],
  [/^\/api\/jobs\/([\w-]+)\/preview$/, "previews", "no-store"],
];

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

async function read(folder, name) {
  try {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(ROOT);
    return await (await (await root.getDirectoryHandle(folder)).getFileHandle(name)).getFile();
  } catch {
    return null;
  }
}

async function serve(folder, name, cache, download) {
  const file = await read(folder, name);
  if (!file) return new Response("找不到", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const ext = name.split(".").pop();
  const headers = {
    "Content-Type": folder === "thumbs" ? "image/webp" : TYPES[ext] ?? "image/png",
    "Cache-Control": cache,
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  if (download) headers["Content-Disposition"] = `attachment; filename="${name}"`;
  return new Response(file, { headers });
}

async function isolated(request) {
  const res = await fetch(request);
  if (res.status === 0 || res.type === "opaqueredirect") return res;
  const headers = new Headers(res.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== "GET") return;
  if (e.request.mode === "navigate") return e.respondWith(isolated(e.request));
  const scope = new URL(self.registration.scope).pathname;
  const path = `/${url.pathname.slice(scope.length)}`;
  for (const [pattern, folder, cache] of ROUTES) {
    const m = path.match(pattern);
    if (m) return e.respondWith(serve(folder, m[1], cache, url.searchParams.has("download")));
  }
});
