# 项目导航

- 简介：Imagine 的前端，Vue 3 + TS + Vite + Pinia，不引组件库，图标用 @lucide/vue；上级见 `../AGENTS.md`。
- 界面设计：深色沉浸、输入区参考即梦；规则和理由见上级 `docs/2026-09/界面设计.md`。
- 构建产物 `dist/` 提交进仓库，界面服务直接托管，运行时不需要 Node。
- 开发：`npm ci`；`npm run dev`（5173，接口转给已经起着的 7860）。
- 改完：`npm run build`（先 vue-tsc 类型检查再构建）并把 `dist/` 一起提交。
- 测试：`npm test`（Vitest，纯逻辑）；界面行为在上级 `tests/test_e2e.py`（Playwright，10-12 用户定不跑）。
- Node 22；依赖版本锁在 package-lock.json。TypeScript 用 6.x（vue-tsc 还不支持 7 的原生版）。

# 项目目录树

```text
web/
├─ index.html          入口页（标题、图标）
├─ vite.config.ts      构建、开发代理、Vitest
├─ src/
│  ├─ main.ts App.vue  挂载；App 管启动、事件流、全局点击 / Esc / 粘贴 / 改宽度
│  ├─ types.ts         对应服务端下发的 JSON
│  ├─ styles/          tokens（配色、动效）、base（基础件），各区一个：topbar gallery trash composer viewer editor
│  ├─ lib/             纯逻辑：params（取值兜底、胶囊、高级、提交参数）、icons（插件图标名 → 组件）、
│  │                   size、canvas（蒙版导出、缩略图）、api（含作品缩略图地址 thumbUrl）、events（SSE）、
│  │                   storage、format、picture（查看器画布：先垫缩略图，原图解码好换上）；*.test.ts 单测
│  ├─ stores/          app（本机引擎状态、模型文件、限额）、composer（模型表、取值、提示词、种子、任务）、
│  │                   refs（托盘：每排一个 useRefs(lane)、几排合起来 useTray）、jobs（作品库、分页）、
│  │                   trash（回收站页的列表、恢复、彻底删除）、ui
│  ├─ components/      顶栏 TopBar/Logo；作品流 GalleryGrid/JobCard；输入区 ComposerBar/PillRow/
│  │                   RefSlot/RefTray/AdvancedPanel/ParamControl（按参数类型）/SizeControl/SeedControl/
│  │                   ModelList/DropVeil；预览器 MediaViewer/ViewerDock；模型文件 WeightsSheet；
│  │                   编辑器 EditorShell/MaskEditor/OutpaintEditor；回收站 TrashView/TrashCard；
│  │                   PostSheet、ToastList
│  └─ composables/     jobActions：卡片「⋯」和预览器共用的作品操作（带图标、分组）；arm：点两下才算
└─ dist/               构建产物（提交）
```

# 项目架构图

```text
/api/models → composer.data ─→ model（按任务挑可用的）
   stored picks（按模型记，localStorage）─ effective() ─→ values ─→ pills()（常用胶囊）
   / advancedParams()（高级面板）/ 弹层控件
   提交：payload(values, 提示词, 种子, 每排的上传 id（按参数 id）, 编辑器给的 extra) → POST /api/jobs
SSE /api/events → jobs.upsert（rev 大的留下）/ jobs.dropped / app.setEngines（ok 变了重拉模型表）
refs：模型的第 i 个 images 参数是托盘第 i 排，放进来就 POST /api/uploads；上限随模型变，
   超出的先收起来；有图的第一排的第一张定比例
编辑器：成品 from-media 转上传当原图；MaskEditor 另传灰度蒙版、OutpaintEditor 只给四边几成
   → composer.enterEdit（托盘放缩略图）；外扩、羽化、补边、贴回都在服务端
查看器：ViewerItem{w,h,thumb} → PictureCanvas 先垫缩略图 → 原图解码好换上
```

- 同一个 pop 的参数合成一颗胶囊、一个弹层；控件按参数类型渲染，新模型不用改前端。
- 取值分两层：记住的选择（不因为换到没下载那档的引擎而被改掉）和实际生效的值（effective）；
  清晰度档也一样（tier.ready 为假时退回默认档、胶囊挂琥珀点说明）。

# 项目文档

- 上级 `docs/2026-09/界面设计.md`：09-24 定稿的界面设计（配色、图标表、输入区、预览器、手机）。
- 上级 `docs/2026-09/重构设计.md` 第 5 节（前端结构）、第 6 节（行为对齐清单）。

# 项目约束

- 不硬编码模型、档位、参数 id（例外：「steps」用来在模型面板写默认步数；改图输入 source / mask /
  left right top bottom 是任务约定）；都按服务端 schema 走。
- 常用胶囊 = advanced=false 的参数（同一 pop 一颗，按 order），advanced=true 的进「高级」；单档选项不出；
  顶栏右上角只显示本机状态（下载进度 / 模型没下载 / 引擎没起来），点开是模型文件面板。
- 托盘按 images 参数分排（现在的模型只有一排，结构留着）：素材位只有一块、两排之间拖一下换用途（手机在查看器里
  「改成…」）、拖文件到输入卡片上和粘贴都进第一排有空的；两排时各排说明放排头悬停提示。
- 拖文件进页面（DropVeil）：落在输入卡片（`.cmp-card` 的框）上当参考图，别处一个个传 `/api/jobs/import` 进作品库；
  查看器、编辑器、参数单开着时都进作品库。导入的（kind=import）卡片挂「导入」、写 job.name，不给复用参数、不写耗时。
- `[data-pop]` 标在弹层开关和弹层本身上，全局点击靠它分里外；`--cmp-h` = 输入卡片实际高度。
- 程序点的隐藏 file input（托盘的「＋」）带 `@click.stop`：冒到 document 会算点了弹层外面，托盘被收。
- `by` 的参数换档或被退档，跟着它的回到新分表默认（服装编辑退回原版不能留 40 步）；`bare` 档（只能光生图）改图时
  不出、托盘有图时置灰，记住的退回默认挂琥珀点；叠在后面的开关（千问极速）`chip_off` 留空，关着不写不变灰。
  选项带 `tiers`（只在这几档清晰度能选）：别的档只置灰不写字（手机放不下），换过去退到前面最近能选的。
- 回车发送、Shift+回车换行；先挡 `isComposing || keyCode === 229`（输入法选词的回车）。
- 种子只收数字、按字符串发（可超 2^53）；种子框回车只收弹层；锁定后发完不清空。
- 拖进提示词的落点用 `caretPositionFromPoint()` 算（Chromium 真拖不会移动 selectionStart）。
- 弹层、菜单、查看器、编辑器、参数单开着时压一格历史，同一时间只一格（ui.overlay 的 watch）。
- 点作品区只收弹层 / 菜单、不穿透，判断用 composedPath；宽度变了才关弹层（键盘只改高度）；Esc 关最上面那层。
- 删除 = 移到回收站，不确认、不提示；回收站页（ui.trash）在查看器、弹层下面，返回键先关上面那层；
  彻底删除、清空回收站找不回来，都用 useArm 点两下。
- 「⋯」菜单挂在 body 上贴着按钮弹（卡片 overflow: hidden，项多了会被裁）。
- `[hidden]{display:none!important}` 不能删；`:hover` 包在 `@media (hover: hover)`；触屏卡片无悬停层，操作在预览器。
- 列表用 key 增量更新，别整块重建。
- 卡片、封面、托盘、素材位的图用 `thumbUrl(…)`（缩略图），查看器原图和下载才用 `media.url`；
  尺寸读 `media.width/height`（放进托盘也用它，不下原图量）。
- 预览器默认按原图像素（fitBox 取 min(1, 适应)，不往大拉），缩放、平移都按这个默认大小算；Del 删当前张。
- 预览器拖动按 spill()：图超出屏幕的方向拖是平移，没超出（放大、缩小都算）时横拖整页换张、触屏下拉关；
  邻张跟着来，过两成屏或较快就切，到头回弹。缩放徽标的百分比按原图像素算，回「原大」或「适应」。
- 预览器判断点在画面里外按坐标（抓了指针后抬起事件的 target 永远是 stage，按 target 判断点哪都算外面）。
- 预览器图片画在铺满舞台的画布上：缩放平移在画布里画，CSS 只管整页拖、下拉的位移。画布换张不重建，
  翻页滑完要关着过渡把位移归零。
- backdrop-filter 只写标准属性（自己补 -webkit- 的话构建会合成只剩带前缀的一条，Chromium 毛玻璃失效）。
- 输入区表单里的输入框回车要 preventDefault（不然回车会直接提交出图）。
- localStorage 只放偏好（模型、取值、尺寸、提示词草稿、种子锁）和参考图的 id，读写都兜住异常。
- 参考图超过 2048² 或 3 MB 的先在浏览器里缩（shrinkRef，透明的留 PNG），作品当参考图带 `ref` 让服务端缩；
  改图的原图不缩，超过 `limits.edit_pixels`（8192²）的菜单不给局部重绘、扩图。
- 改了 src/ 必须 `npm run build` 并提交 dist/，不然用户电脑上还是旧界面（没有 CI 兜着）。
- 转圈动画（spin）的元素上别再写 transform 摆角度：要摆写进 SVG 的 g，不然每圈转过头再跳回。
- 在跑的卡片有 `job.preview`（第几张采样预览）就铺 `/api/jobs/{id}/preview?n=…`（n 变了才重取），没有才用糊底图。
- 弹层里的单选卡片列表固定最高、自己滚（`.pop .rcards`），打开时把选中的滚到中间；弹层本身不滚，强度、极速、步数一直在。
- 后处理参数单（PostSheet）照 schema 出控件：插件带 prompt 参数就出描述框（optional 可不写、灰字是 placeholder），
  跟着 when 出没；发出去靠 payload 按 when 过滤，换了方式写过的描述也不发。

# 项目记忆

- 09-24 04:12：从单文件 app.js 重写成 Vue；样式、交互照旧版，行为对齐清单由端到端测试钉住。
- 09-24 04:12：踩坑：「⋯」菜单 7 项比卡片高，被裁掉 → 挂到 body；蒙版颜色和紫色图撞色 → 用红。
- 09-24 05:40：重绘 / 扩图改编辑模式：浏览器不再挖透明，原图原样传，蒙版单独一张灰度图，扩图只传四边几成。
- 09-24 13:52：用户定新设计（深色沉浸、参考即梦、Logo B、1:1 格子、卡片字悬停才出），按区域四块并行实现后合并。
- 09-24 13:52：踩坑：会自动等待的断言测不了「一直没出现」（出来又收回去会被放过），用立即检查或 MutationObserver。
- 09-25 17:59：用户嫌进度环转不满一圈：外层 rotate(-90deg) 跟 spin 叠在一处，每圈从 -90° 转到 360° 再跳回。
- 09-25 18:14：用户定参考图大图先缩再传、刷新页面托盘还在（只记 id）；服务端取上传时也要看文件还在不在。
- 09-25 21:54：用户定参考图叠一摞、在托盘里排序（点一张看大图），「＋」永远在最后。
- 10-02 01:30：用户定预览按 Del 删除；鼠标左键和手机都像相册一样拖着换张。
- 10-02 09:09：放大加「千问重画」：用户要能自己写补什么，参数单在方式和倍数之间多一个描述框（每次打开是空的）。
- 10-02 20:50：用户定生成中的采样预览铺在在跑的卡片上（压暗，进度环、阶段字照旧压在上面）。
- 10-03 01:56：用户定预览不铺满、按原图像素看，没超出屏幕放大了也能拖着换张。
- 10-03 02:59：用户定回收站：删除不提示、不撤销，进回收站放 30 天；顶栏垃圾桶带个数，点开整页卡片（恢复、彻底删除）。
- 10-03 02:21：用户定拖文件分两处：输入卡片上当参考图（进第一排有空的），别处原样进作品库（卡片挂「导入」写文件名）；
  手机先不加导入按钮。
- 10-03 03:53：踩坑：画布换张不重建，翻页滑完位移带着过渡退回，新图从反方向滑进来，紧接着的点按还被当成按住翻页。
- 10-03 04:56：踩坑：同步版 Playwright 只在调它的时候派发事件，等请求要边等边调页面（seen），光 sleep 永远等不到。
- 10-03 18:15：用户定接 Krea 2：「风格」胶囊（单选 + 强度）、「扩写」开关默认开、托盘叫风格参考图（模型面板按
  slots.label 写「最多 3 张风格参考图」）；比例只有标准 / 2K 两档，从别的模型带过来的档位没有就悄悄用默认档。
- 10-12 10:32：踩坑：values 要看托盘有没有图（bare 档），托盘每排的规格又跟着取值算，都读 values 会在 App 建托盘
  store 时读到半成品。托盘改读不看输入图的 `composer.base`；`hasInputs` 写成标了返回类型的函数，不然 vue-tsc 推不出类型。
