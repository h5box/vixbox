// 跟页面里的本地服务（local/）下发的 JSON 一一对应：参数 schema 见 local/params.ts，模型见 local/models.ts，
// 任务、引擎见 local/service.ts，模型文件见 local/weights.ts
export type { WeightKey } from "./local/models";
export type { WeightView } from "./local/weights";

export type Dot = "ok" | "warn" | null;
export type Kind = "image" | "video" | "post" | "import";   // import：拖进作品库的图片、视频
export type Task = "generate" | "inpaint" | "outpaint";
export type EditTask = Exclude<Task, "generate">;
export type Values = Record<string, unknown>;

export interface OptionSchema {
  id: string | number;
  label: string;
  chip: string;
  note: string;
  ready: boolean;
  dot: Dot;
  bare: boolean;      // 只能光生图：局部重绘、扩图不出，放了参考图点不了
  tiers: string[];    // 只在这几档清晰度能选（长视频大档跑不动）；空着都行
}

interface ParamBase {
  id: string;
  label: string;
  pop: string | null;
  key: string | null;
  order: number;
  note: string;
  when: Values | null;
  tasks: string[];
  advanced: boolean;      // 收进输入区的「高级」面板
  icon: string | null;    // 胶囊上的图标（lib/icons.ts 里认得的 Lucide 名）
}

export interface PromptParam extends ParamBase {
  kind: "prompt";
  optional: boolean;      // 可以不写（放大的千问重画：不写就按 placeholder 那句）
  placeholder: string;
}
export interface SeedParam extends ParamBase { kind: "seed" }
export interface PictureParam extends ParamBase { kind: "picture" }

export interface ChoiceVariant { options: OptionSchema[]; default: string | number | null }
export interface ChoiceParam extends ParamBase {
  kind: "choice";
  by: string | null;
  options?: OptionSchema[];
  default?: string | number | null;
  variants?: Record<string, ChoiceVariant>;
}

export interface ToggleParam extends ParamBase {
  kind: "toggle";
  default: boolean;
  ready: boolean;
  chip_on: string;
  chip_off: string;
  dot: Dot;
}

export interface SliderParam extends ParamBase {
  kind: "slider";
  min: number;
  max: number;
  step: number;
  default: number;
  digits: number;
  warn_at: number | null;
  warn: string;
}

export interface TierRow { id: string; label: string; note: string; ready: boolean; width: number; height: number }
export interface AspectRow { id: string; name: string; width: number; height: number; sizes: TierRow[] }
export interface SizeParam extends ParamBase {
  kind: "size";
  aspects: AspectRow[];
  default: { aspect: string; tier: string };
}

export interface Slots { max: number; label: string; tag: string; token: string | null; note: string }
/** 一组输入图，托盘里的一排（视频有两组：关键帧、参考图） */
export interface ImagesParam extends ParamBase {
  kind: "images";
  hint: string;
  slots: Slots;
}

/** 关键帧钉在第几秒：跟 images 那个参数一张一张对应，时长看 duration 那个参数（秒） */
export interface TimesParam extends ParamBase {
  kind: "times";
  images: string;
  duration: string;
  step: number;
}

export interface LoraParam extends ParamBase {
  kind: "lora";
  folder: string;
  options: { id: string; label: string }[];
  min: number;
  max: number;
  step: number;
  default: number;
}

export type Param =
  | PromptParam | SeedParam | PictureParam | ChoiceParam | ToggleParam
  | SliderParam | SizeParam | ImagesParam | TimesParam | LoraParam;

// width / height / duration（视频秒数）：服务端取回成品时读的（早先的作品没有）
// splat、mesh：以前转 3D 出的高斯泼溅（.spz）、网格（.glb），排在当封面的预览视频后面
export interface Media { kind: "image" | "video" | "splat" | "mesh" | "file"; filename: string; subfolder: string; url: string;
  width?: number; height?: number; duration?: number }

export interface ModelStats {
  runs: number;
  cover?: Media | null;
  median?: number | null;
  median_turbo?: number | null;
}

export interface Model {
  id: string;
  label: string;
  short: string;          // 胶囊、卡片上的短名（没有就是 label）
  kind: Kind;
  primary: boolean;
  accepts: string | null;
  ready: boolean;
  tasks: string[];
  params: Param[];
  stats: ModelStats;
}

export interface ModelsPayload {
  engine: string;
  ok: boolean;
  detail: string;
  models: Model[];
  defaults: { image: string | null; video: string | null };
}

export interface Engine {
  id: string;
  label: string;
  ok: boolean;
  detail: string;          // 不能跑的原因（模型没下好、盒子没起来）
  queue_remaining: number;
  gpu: string | null;
}

export type JobStatus = "queued" | "running" | "done" | "error" | "canceled" | "lost";

/** 分块放大：成品多大、每列每行块从哪起、块多大（都是成品像素）、拼好几块；base 是原图（查看器拿它的瓦片垫底） */
export interface Blocks {
  size: [number, number];
  cols: number[];
  rows: number[];
  tile: [number, number];
  done: number;
  total: number;
  base: string | null;
}

export interface Job {
  id: string;
  rev: number;            // 每改一次加一：提交的返回和事件流谁先到不一定，留新的
  engine: string;
  engine_label: string;
  model: string;
  model_label: string;
  kind: Kind;
  task: Task;
  prompt: string;
  seed: string | null;
  values: Values;
  info: Values;
  summary: string;
  parent: string | null;
  name?: string;          // 导入的：原文件名
  status: JobStatus;
  stage: string | null;
  progress: { value: number; max: number } | null;
  preview?: number | null;   // 在跑时引擎发来的第几张采样预览（/api/jobs/{id}/preview?n=… 取最新一张；分块放大是拼好几块）
  blocks?: Blocks;           // 分块放大
  error: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  media: Media[];
}

export interface UploadInfo { id: string; url: string; width: number | null; height: number | null }

export interface AppInfo {
  limits: { prompt_chars: number; upload_bytes: number; edit_pixels: number };   // edit_pixels：局部重绘、扩图的原图上限
  engines: Engine[];
  trash: number;           // 回收站里几条（顶栏按钮上的数字）
}

/** 回收站里的作品：多了删进去的时间、哪天自动彻底删除 */
export interface TrashedJob extends Job { deleted_at: number; purge_at: number }
