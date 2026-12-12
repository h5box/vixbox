// 瓦片源：照 @pixstudio/tiles-kit 的 TileSource 约定（meta 描述金字塔，getTile 给一块，没有给 null）。
// 作品的瓦片在服务端（outputs/.tiles 里的 PMTiles）按块给：每块一个地址、永久缓存，看过的地方第二次不再下载；
// 分块放大边跑边看的是服务端现拼的（还没拼的地方透明），不缓存。

export interface TileSourceMeta {
  width: number;      // 最高层（原图）的像素
  height: number;
  tileSize: number;
  minZoom: number;
  maxZoom: number;
}

export type TileData = Blob | ImageBitmap;

export interface TileSource {
  readonly meta: TileSourceMeta;
  getTile(z: number, x: number, y: number): Promise<TileData | null>;
}

/** 网络错误和 5xx 退避重试（照 tiles-kit 的 HttpRangeSource：弱网下瓦片请求偶尔被重置），4xx 不重试 */
async function fetchWithRetry(url: string, retries = 2): Promise<Response> {
  let last: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 300 * 2 ** (attempt - 1)));
    try {
      const res = await fetch(url);
      if (res.status >= 500 && attempt < retries) continue;
      return res;
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

/** 按地址要瓦片：先要一次几何，之后每块一个地址（404 是这块没有） */
export class UrlTileSource implements TileSource {
  constructor(private tileUrl: (z: number, x: number, y: number) => string, readonly meta: TileSourceMeta) {}

  static async open(metaUrl: string, tileUrl: (z: number, x: number, y: number) => string): Promise<UrlTileSource> {
    const res = await fetchWithRetry(metaUrl);
    if (!res.ok) throw new Error(`瓦片几何：${res.status}`);
    return new UrlTileSource(tileUrl, await res.json());
  }

  async getTile(z: number, x: number, y: number): Promise<Blob | null> {
    const res = await fetchWithRetry(this.tileUrl(z, x, y));
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`瓦片 ${z}/${x}/${y}：${res.status}`);
    return res.blob();
  }
}

/** 作品的瓦片：rel 是成品在 outputs 下的相对路径（/media/ 后面那截）；服务端没切过的，要几何时现切 */
export function mediaTiles(rel: string): Promise<UrlTileSource> {
  return UrlTileSource.open(`/tiles/meta/${rel}`, (z, x, y) => `/tiles/${z}/${x}/${y}/${rel}`);
}

/** 在拼的分块放大：拼到哪儿的瓦片（还没拼的地方透明，一块都没拼的 404）；不缓存，拼好一块就重取盖住它的 */
export function liveTiles(job: string): Promise<UrlTileSource> {
  return UrlTileSource.open(`/api/jobs/${job}/live`, (z, x, y) => `/api/jobs/${job}/live/${z}/${x}/${y}`);
}

/** /media/ 下的图片才有瓦片（作品、从作品放进托盘的参考图）；本地 blob、上传的参考图没有 */
export function tilesOf(url: string): string | undefined {
  return url.startsWith("/media/") ? url.slice("/media/".length) : undefined;
}
