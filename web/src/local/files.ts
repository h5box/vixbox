// 文件区：成品 media/、缩略图 thumbs/、上传 uploads/、生成中的预览 previews/。浏览器里放 OPFS 的 files/ 下
// （模型在 models/，不归这里管）；Service Worker 按同样的路径读出来给 <img>（见 sw.ts）。
export const ROOT = "files";

export interface Files {
  put(path: string, data: Blob): Promise<void>;
  get(path: string): Promise<Blob | null>;
  remove(path: string): Promise<void>;
  list(folder: string): Promise<string[]>;
}

async function folderOf(root: FileSystemDirectoryHandle, parts: string[], create: boolean) {
  let dir = root;
  for (const part of parts) dir = await dir.getDirectoryHandle(part, { create });
  return dir;
}

function split(path: string): [string[], string] {
  const parts = path.split("/").filter(Boolean);
  if (!parts.length || parts.some((p) => p === "." || p === "..")) throw new Error(`路径不对：${path}`);
  return [parts.slice(0, -1), parts[parts.length - 1]];
}

const missing = (e: unknown) => e instanceof DOMException && (e.name === "NotFoundError" || e.name === "TypeMismatchError");

/** OPFS：先写同目录的 .part 再改名，写到一半的文件不会被读到 */
export async function opfsFiles(): Promise<Files> {
  const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(ROOT, { create: true });
  return {
    async put(path, data) {
      const [dirs, name] = split(path);
      const dir = await folderOf(root, dirs, true);
      const tmp = await dir.getFileHandle(`.${name}.part`, { create: true });
      const w = await tmp.createWritable();
      await w.write(data);
      await w.close();
      await (tmp as FileSystemFileHandle & { move(name: string): Promise<void> }).move(name);
    },
    async get(path) {
      const [dirs, name] = split(path);
      try {
        return await (await (await folderOf(root, dirs, false)).getFileHandle(name)).getFile();
      } catch (e) {
        if (missing(e)) return null;
        throw e;
      }
    },
    async remove(path) {
      const [dirs, name] = split(path);
      try {
        await (await folderOf(root, dirs, false)).removeEntry(name);
      } catch (e) {
        if (!missing(e)) throw e;
      }
    },
    async list(folder) {
      try {
        const dir = await folderOf(root, folder.split("/").filter(Boolean), false);
        const out: string[] = [];
        for await (const [name, handle] of (dir as unknown as AsyncIterable<[string, FileSystemHandle]>)) {
          if (handle.kind === "file" && !name.endsWith(".part")) out.push(name);
        }
        return out.sort();
      } catch (e) {
        if (missing(e)) return [];
        throw e;
      }
    },
  };
}

export function memoryFiles(): Files & { map: Map<string, Blob> } {
  const map = new Map<string, Blob>();
  return {
    map,
    put: async (path, data) => { split(path); map.set(path, data); },
    get: async (path) => map.get(path) ?? null,
    remove: async (path) => { map.delete(path); },
    list: async (folder) => [...map.keys()].filter((k) => k.startsWith(`${folder}/`) && !k.slice(folder.length + 1).includes("/"))
      .map((k) => k.slice(folder.length + 1)).sort(),
  };
}
