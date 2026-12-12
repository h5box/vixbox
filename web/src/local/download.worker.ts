// 下一个权重文件：OPFS 同步句柄原地写（页面关了也留着已下的部分），已有的部分先读一遍补进哈希，再按 Range
// 接着下；下完核 SHA-256，对上了写 <文件>.ok。对不上就删掉重来（不留坏文件）。
import { sha256 } from "@noble/hashes/sha2.js";

interface Job { directory: string; file: string; url: string; size: number; sha256: string }
/** 只在 Worker 里有的同步句柄（tsconfig 用的是 DOM 的类型） */
interface SyncHandle {
  getSize(): number;
  truncate(size: number): void;
  read(buf: Uint8Array, opts: { at: number }): number;
  write(buf: Uint8Array, opts: { at: number }): number;
  flush(): void;
  close(): void;
}

const CHUNK = 8 << 20;
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

self.onmessage = async (e: MessageEvent<Job>) => {
  const job = e.data;
  try {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(job.directory, { create: true });
    await dir.removeEntry(`${job.file}.ok`).catch(() => {});
    const file = await dir.getFileHandle(job.file, { create: true });
    const handle = await (file as unknown as { createSyncAccessHandle(): Promise<SyncHandle> }).createSyncAccessHandle();
    try {
      let have = handle.getSize();
      if (have > job.size) {
        handle.truncate(0);
        have = 0;
      }
      let hash = sha256.create();
      const buf = new Uint8Array(CHUNK);
      for (let at = 0; at < have; at += CHUNK) {
        const n = handle.read(buf, { at });
        hash.update(buf.subarray(0, n));
      }
      self.postMessage({ done: have });
      if (have < job.size) {
        let res = await fetch(job.url, { headers: have ? { Range: `bytes=${have}-` } : {} });
        if (have && res.status !== 206) {
          // 不给续传：从头来
          await res.body?.cancel();
          handle.truncate(0);
          have = 0;
          hash = sha256.create();
          res = await fetch(job.url);
        }
        if (!res.ok || !res.body) throw new Error(`下载失败：HTTP ${res.status}`);
        const reader = res.body.getReader();
        let last = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          handle.write(value, { at: have });
          hash.update(value);
          have += value.byteLength;
          if (have - last >= CHUNK) {
            handle.flush();
            last = have;
            self.postMessage({ done: have });
          }
        }
        handle.flush();
      }
      if (have !== job.size) throw new Error(`大小不对：${have}，应为 ${job.size}`);
      const got = hex(hash.digest());
      if (got !== job.sha256) {
        handle.truncate(0);
        throw new Error(`${job.file} 校验不对（SHA-256 ${got.slice(0, 12)}…），已删掉，请重下`);
      }
    } finally {
      handle.close();
    }
    const mark = await (await dir.getFileHandle(`${job.file}.ok`, { create: true })).createWritable();
    await mark.write(job.sha256);
    await mark.close();
    self.postMessage({ ok: true });
  } catch (err) {
    self.postMessage({ error: (err as Error).message || String(err) });
  }
};
