# 项目导航

- 简介：vixbox 的界面与页面内本地服务。Vue 3 + TS + Vite + Pinia，不引组件库，图标 @lucide/vue；上级 `../AGENTS.md`。
- 来历：界面搬自 `h5box/imagine` 的 `web/`（`7b2875d`），删了视频、关键帧、3D、LoRA、多引擎；本地服务
  `src/local/` 照 imagine 的 FastAPI 接口在页面里实现，`/api/*` 不出页面。
- 开发：`npm ci`；`npm run dev`（5173）。不接显卡看界面加 `?engine=fake`；接真引擎要同源给出 `/h5box/`
  （h5box dist）、`/engine/`（sd.wasm 等），权重加 `?models=/models/` 从本地静态服务下（见上级浏览器验证命令）。
- 核心验证：`npm test`（Vitest，纯逻辑与本地服务）；`npm run build`（先 vue-tsc 再构建，`dist/` 不入库）。
- 浏览器端到端：`vite preview`（4173）+ Playwright 开 `?engine=fake`，测出图、缩略图、查看器原图、模型面板、刷新后作品还在。
- Node 22；依赖锁在 package-lock.json。TypeScript 6.x（vue-tsc 还不支持 7 的原生版）。

# 项目目录树

```text
web/
├─ index.html vite.config.ts   入口页；开发与预览都发 COOP/COEP（h5box 要 SharedArrayBuffer）
├─ public/sw.js       Service Worker：从 OPFS 出 /media /thumbs /uploads 与预览，导航响应补 COOP/COEP
├─ src/
│  ├─ main.ts App.vue 注册 SW、确保跨源隔离、挂载；App 管启动、事件、全局点击 / Esc / 粘贴
│  ├─ types.ts        界面与本地服务之间的 JSON
│  ├─ local/          本地服务：service（任务队列、作品、事件）、router（/api/* 映射）、models / params（千问 2.1
│  │                  Turbo 与放大的 schema）、edit / raster（重绘裁贴、扩图）、store（IndexedDB 作品库）、
│  │                  files（OPFS）、weights + download.worker（权重清单、排队下载、续传、SHA-256）、
│  │                  box（h5box 里起 sd-server、放大走 sd-cli，按显存档定预算）、engine（引擎接口、显存档、
│  │                  假引擎）。禁：引 Vue / Pinia
│  ├─ lib/            纯逻辑：params、icons、size、canvas、api、events、storage、format、picture（查看器画布）
│  ├─ stores/         app（本机引擎、模型文件、限额）、composer、refs（托盘）、jobs、trash、ui
│  ├─ components/     TopBar/Logo、GalleryGrid/JobCard、ComposerBar/PillRow/RefTray/ParamControl…、
│  │                  MediaViewer/ViewerDock、WeightsSheet（模型文件）、EditorShell/MaskEditor/
│  │                  OutpaintEditor、
│  │                  TrashView/TrashCard、PostSheet、ToastList
│  ├─ composables/    jobActions（卡片「⋯」与查看器共用的作品操作）、arm（点两下才算）
│  └─ styles/         tokens、base，各区一个：topbar gallery trash composer viewer editor
└─ dist/              构建产物（不入库）
```

# 项目架构图

```mermaid
flowchart TB
  ui["组件 + stores"] -- "api()：/api/*" --> router["local/router"] --> svc["local/service：队列、作品、事件"]
  svc -- "on()：job / deleted / trash / engines / weights" --> ui
  svc --> eng["local/box：box.fetch → sd-server /sdcpp/v1/*；放大 sd-cli"]
  svc --> store[("IndexedDB 作品库")]
  svc --> files[("OPFS：media / thumbs / uploads")] --> sw["public/sw.js 出图片"] --> ui
  w["local/weights：清单、排队下载"] --> opfsm[("OPFS：models/")] --> eng
```

- 模型、参数按本地服务给的 schema 渲染：同一个 pop 的参数合成一颗胶囊、一个弹层。
- 取值两层：记住的选择与实际生效的值（effective）；托盘读不看输入图的 `composer.base`。
- 查看器：ViewerItem{w,h,thumb} → PictureCanvas 先垫缩略图 → 原图解码好换上。

# 项目文档

- 上级 `docs/2026-12/设计.md`：范围、架构、权重、浏览器约束。
- 界面设计规则与理由在 `h5box/imagine` 的 `docs/2026-09/界面设计.md`（配色、图标、输入区、预览器、手机）。

# 项目约束

- 不硬编码模型、档位、参数 id（例外：「steps」写默认步数；改图输入 source / mask / left right top bottom
  是任务约定）。常用胶囊 = advanced=false（同一 pop 一颗），advanced=true 进「高级」；单档选项不出。
- 显存档（`VRAM_TIERS`）由本地服务随引擎状态给，面板照着出，`POST /api/engines/vram` 换，记在 `vixbox.vram`。
- 顶栏右上角只显示本机状态（下载进度 / 模型没下载 / 引擎没起来），点开是模型文件面板；出图要的权重没齐时
  启动自动开面板。下载前要勾许可（主模型与 VAE 非商用），勾选记在 localStorage。
- 本地服务（src/local）不依赖 Vue / Pinia，界面只经 `api()` 和事件跟它说话；错误一律 `{"error": "…"}`。
- 拖文件：落在输入卡片（`.cmp-card`）上当参考图，别处逐个进作品库（kind=import，挂「导入」，不给复用参数）。
- `[data-pop]` 标在弹层开关和弹层上，全局点击靠它分里外；`--cmp-h` = 输入卡片实际高度。
- 程序点的隐藏 file input 带 `@click.stop`：冒到 document 会算点了弹层外面。
- 回车发送、Shift+回车换行；先挡 `isComposing || keyCode === 229`。输入区表单里的输入框回车要 preventDefault。
- 种子只收数字、按字符串发（可超 2^53）；锁定后发完不清空。
- 拖进提示词的落点用 `caretPositionFromPoint()` 算（Chromium 真拖不会移动 selectionStart）。
- 弹层、菜单、查看器、编辑器、参数单、模型面板开着时压一格历史，同一时间只一格（ui.overlay）；Esc 关最上面那层。
- 点作品区只收弹层 / 菜单、不穿透（composedPath）；宽度变了才关弹层（键盘只改高度）。
- 删除 = 进回收站，不确认；彻底删除、清空回收站用 useArm 点两下。
- 「⋯」菜单挂 body（卡片 overflow: hidden 会裁）。
- `[hidden]{display:none!important}` 不能删；`:hover` 包在 `@media (hover: hover)`；触屏卡片无悬停层。
- 卡片、封面、托盘用 `thumbUrl(…)`，查看器原图和下载才用 `media.url`；尺寸读 `media.width/height`。
- 预览器默认按原图像素（不往大拉）；图超出屏幕的方向拖是平移，没超出时横拖换张、触屏下拉关；
  点在画面里外按坐标判断（抓指针后 target 永远是 stage）。
- 预览器画布铺满舞台、换张不重建：缩放平移在画布里画，CSS 只管整页拖；翻页滑完关着过渡把位移归零。
- backdrop-filter 只写标准属性（自己补 -webkit- 构建后只剩带前缀的一条，Chromium 毛玻璃失效）。
- localStorage 键名前缀 `vixbox.`，只放偏好和参考图 id，读写兜住异常。
- 参考图超过 2048² 或 3 MB 先在浏览器里缩（透明的留 PNG）；改图原图不缩，超过 `limits.edit_pixels` 不给重绘、扩图。
- 转圈动画（spin）的元素上别写 transform：要摆角度写进 SVG 的 g。
- 在跑的卡片有 `job.preview` 就铺 `/api/jobs/{id}/preview?n=…`（n 变了才重取）。
- 弹层里的单选卡片列表固定最高、自己滚（`.pop .rcards`），打开时把选中的滚到中间。
- 后处理参数单（PostSheet）照 schema 出控件，按 when 过滤再发。

# 项目记忆

- 12-13 01:31：架构变动：查看器去掉瓦片与分块放大，改先垫缩略图再换原图；3D、视频、多引擎、远端计费整块删掉。
- 09-24 13:52（imagine）：踩坑：会自动等待的断言测不了「一直没出现」，用立即检查或 MutationObserver。
- 10-03 04:56（imagine）：踩坑：同步版 Playwright 只在调它时派发事件，等请求要边等边调页面，光 sleep 等不到。
