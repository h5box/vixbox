// 作品库：启动时整个读进内存（几千条也就几 MB），改一条写一条进 IndexedDB。
// 回收站不另建表：作品上记 deleted_at（在回收站里才有）。照 imagine server/store.py 的查询。
import type { Job } from "../types";

export const TERMINAL = new Set(["done", "error", "canceled", "lost"]);

export type Stored = Job & { deleted_at?: number | null };

/** 落盘：读全部、写一条、删一条 */
export interface Persist {
  all(): Promise<Stored[]>;
  put(job: Stored): Promise<void>;
  delete(id: string): Promise<void>;
}

export class JobStore {
  private constructor(private readonly persist: Persist, private readonly jobs: Map<string, Stored>) {}

  static async open(persist: Persist): Promise<JobStore> {
    return new JobStore(persist, new Map((await persist.all()).map((j) => [j.id, j])));
  }

  async save(job: Stored): Promise<void> {
    const copy = structuredClone(job);
    this.jobs.set(job.id, copy);
    await this.persist.put(copy);
  }

  get(id: string): Stored | null {
    const job = this.jobs.get(id);
    return job ? structuredClone(job) : null;
  }

  private list(keep: (j: Stored) => boolean, key: (j: Stored) => number, desc = true): Stored[] {
    return [...this.jobs.values()].filter(keep).sort((a, b) => (desc ? key(b) - key(a) : key(a) - key(b)))
      .map((j) => structuredClone(j));
  }

  /** 作品流：新的在前，回收站里的不算；before 是上一页最后一条的 created_at */
  page(before: number | null, limit: number): Stored[] {
    return this.list((j) => !j.deleted_at && (before === null || j.created_at < before), (j) => j.created_at).slice(0, limit);
  }

  count(): number {
    return [...this.jobs.values()].filter((j) => !j.deleted_at).length;
  }

  /** 排队、在跑的，先交的在前 */
  active(): Stored[] {
    return this.list((j) => !TERMINAL.has(j.status), (j) => j.created_at, false);
  }

  /** 跑完的，新的在前（模型面板挑封面、算耗时） */
  finished(): Stored[] {
    return this.list((j) => j.status === "done" && !j.deleted_at && j.kind !== "import", (j) => j.created_at);
  }

  async trash(id: string, when: number): Promise<void> {
    const job = this.jobs.get(id);
    if (job) await this.save({ ...job, deleted_at: when });
  }

  async restore(id: string): Promise<boolean> {
    const job = this.jobs.get(id);
    if (!job?.deleted_at) return false;
    await this.save({ ...job, deleted_at: null });
    return true;
  }

  /** 回收站：后删的在前；before 是上一页最后一条的 deleted_at */
  trashed(before: number | null, limit: number): (Stored & { deleted_at: number })[] {
    return this.list((j) => !!j.deleted_at && (before === null || j.deleted_at < before), (j) => j.deleted_at!)
      .slice(0, limit) as (Stored & { deleted_at: number })[];
  }

  /** 回收站里的 id；给了 before 只要删进去早于它的（过期自动清） */
  trashIds(before: number | null = null): string[] {
    return [...this.jobs.values()].filter((j) => j.deleted_at && (before === null || j.deleted_at < before)).map((j) => j.id);
  }

  inTrash(id: string): boolean {
    return !!this.jobs.get(id)?.deleted_at;
  }

  trashCount(): number {
    return this.trashIds().length;
  }

  async delete(id: string): Promise<void> {
    this.jobs.delete(id);
    await this.persist.delete(id);
  }
}

/** IndexedDB 落盘：一个库、一张表，按 id 存 */
export function indexedDbPersist(name = "vixbox"): Persist {
  const open = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("jobs", { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const run = async <T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open;
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction("jobs", mode);
      const req = op(tx.objectStore("jobs"));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  };
  return {
    all: () => run("readonly", (s) => s.getAll() as IDBRequest<Stored[]>),
    put: async (job) => { await run("readwrite", (s) => s.put(job)); },
    delete: async (id) => { await run("readwrite", (s) => s.delete(id)); },
  };
}

/** 测试、没有 IndexedDB 时：只在内存里 */
export function memoryPersist(seed: Stored[] = []): Persist & { rows: Map<string, Stored> } {
  const rows = new Map(seed.map((j) => [j.id, structuredClone(j)]));
  return {
    rows,
    all: async () => [...rows.values()].map((j) => structuredClone(j)),
    put: async (job) => { rows.set(job.id, structuredClone(job)); },
    delete: async (id) => { rows.delete(id); },
  };
}
