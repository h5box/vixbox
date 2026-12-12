import { localService } from "../local";
import type { Engine, Job, WeightView } from "../types";

export interface EventHandlers {
  job(job: Job): void;
  deleted(id: string): void;       // 移到回收站了
  trash(count: number): void;      // 回收站里的条数变了（删进去、恢复、彻底删除、过期清掉）
  engines(list: Engine[]): void;
  weights(list: WeightView[]): void;
}

/** 任务一有变化、引擎状态一变，本地服务就发过来（同一个页面里，不会断线）。返回取消订阅 */
export async function connectEvents(on: EventHandlers): Promise<() => void> {
  return (await localService()).on((event, data) => {
    if (event === "job") on.job(data as Job);
    else if (event === "deleted") on.deleted((data as { id: string }).id);
    else if (event === "trash") on.trash((data as { count: number }).count);
    else if (event === "engines") on.engines(data as Engine[]);
    else if (event === "weights") on.weights(data as WeightView[]);
  });
}
