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
│  │                   storage、format；tiles/（瓦片源、TileCanvas 画布：改自 tiles-kit，能垫一层原图）；*.test.ts 单测
│  ├─ stores/          app（引擎、模式）、composer（模型表、取值、提示词、种子、任务）、
│  │                   refs（托盘：每排一个 useRefs(lane)、几排合起来 useTray）、jobs（作品库、分页）、
│  │                   trash（回收站页的列表、恢复、彻底删除）、ui
│  ├─ components/      顶栏 TopBar/Logo/EngineList；作品流 GalleryGrid/JobCard；输入区 ComposerBar/PillRow/
│  │                   RefSlot/RefTray/KeyframeTime/AdvancedPanel/ParamControl（按参数类型）/
│  │                   ModelList/DropVeil；预览器 MediaViewer/ViewerDock/VideoControls/Model3dViewer；
│  │                   编辑器 EditorShell/MaskEditor/OutpaintEditor；回收站 TrashView/TrashCard；
│  │                   PostSheet、ToastList
│  └─ composables/     jobActions：卡片「⋯」和预览器共用的作品操作（带图标、分组）；arm：点两下才算
└─ dist/               构建产物（提交）
```

# 项目架构图

```text
/api/models?engine= → composer.data ─→ model（按模式、任务挑可用的）
   stored picks（按模型记，localStorage）─ effective() ─→ values ─→ pills()（常用胶囊）
   / advancedParams()（高级面板）/ 弹层控件；引擎在顶栏选（ui.pop = "engine"）
   提交：payload(values, 提示词, 种子, 每排的上传 id 和钉住的秒数（按参数 id）, 编辑器给的 extra) → POST /api/jobs
SSE /api/events → jobs.upsert（rev 大的留下）/ jobs.dropped / app.setEngines（ok 变了重拉模型表）
refs：模型的第 i 个 images 参数是托盘第 i 排（视频：关键帧、参考图），放进来就 POST /api/uploads；上限随模型变，
   超出的先收起来；第一张定比例（先看关键帧）；带 times 的那排：pins[i] 钉住的秒数 → usablePins → spreadTimes
   → 托盘缩略图写「首帧 / 2.5s / 尾帧」，选中的那张在托盘下半截（KeyframeTime）改
编辑器：成品 from-media 转上传当原图；MaskEditor 另传灰度蒙版、OutpaintEditor 只给四边几成
   → composer.enterEdit（托盘放缩略图）；外扩、羽化、补边、贴回都在服务端
查看器（图片）：ViewerItem{w,h,thumb,tiles} → TileCanvas.setImage → 垫缩略图 → /tiles/meta → setSource
   → 每帧按物理像素选层、只要看得到的块（/tiles/z/x/y，最多 12 个在路上），缺的拿祖先层垫；位图按字节 LRU
在拼的放大（ViewerItem.live）：setUnderlay(原图瓦片, 倍数) + setSource(/api/jobs/{id}/live)；blocks.done 涨了
   → refresh(新拼好那几块的矩形)（旧的照画、新的到了换）；status 变 done 就原地换成成品
以前转 3D 的作品（media 里有 splat / mesh）：菜单「3D 查看」→ ui.model3d → Model3dViewer（App 里 defineAsyncComponent，
   three.js + Spark 单独一块）：Spark 画 .spz、GLTFLoader 画 .glb（RoomEnvironment 环境光），OrbitControls 自转；
   盖在查看器上，Esc 只关这层
```

- 同一个 pop 的参数合成一颗胶囊、一个弹层；控件按参数类型渲染，新模型不用改前端。
- 取值分两层：记住的选择（不因为换到没下载那档的引擎而被改掉）和实际生效的值（effective）；
  清晰度档也一样（tier.ready，视频超清缺放大模型时退回默认档、胶囊挂琥珀点说明）。

# 项目文档

- 上级 `docs/2026-09/界面设计.md`：09-24 定稿的界面设计（配色、图标表、输入区、预览器、手机）。
- 上级 `docs/2026-09/重构设计.md` 第 5 节（前端结构）、第 6 节（行为对齐清单）。

# 项目约束

- 不硬编码模型、档位、参数 id（例外：「steps」用来在模型面板写默认步数；改图输入 source / mask /
  left right top bottom 是任务约定）；都按服务端 schema 走。
- 常用胶囊 = advanced=false 的参数（同一 pop 一颗，按 order），advanced=true 的进「高级」；单档选项不出；
  引擎只在顶栏选，胶囊固定在最右，远端琥珀色「计费中」。
- 托盘两排（视频关键帧、参考图）：素材位跟图片一样只有一块（空着点它加关键帧，参考图在托盘第二排的「＋」加）、
  两排之间拖一下换用途（手机在查看器里「改成…」）、拖文件到输入卡片上和粘贴都进第一排有空的；
  两排时各排说明放排头悬停提示。
- 拖文件进页面（DropVeil）：落在输入卡片（`.cmp-card` 的框）上当参考图，别处一个个传 `/api/jobs/import` 进作品库；
  查看器、编辑器、参数单开着时都进作品库。导入的（kind=import）卡片挂「导入」、写 job.name，不给复用参数、不写耗时。
- `[data-pop]` 标在弹层开关和弹层本身上，全局点击靠它分里外；`--cmp-h` = 输入卡片实际高度。
- 程序点的隐藏 file input（托盘的「＋」）带 `@click.stop`：冒到 document 会算点了弹层外面，托盘被收。
- `by` 的参数换档或被退档，跟着它的回到新分表默认（服装编辑退回原版不能留 40 步）；`bare` 档（只能光生图）改图时
  不出、托盘有图时置灰，记住的退回默认挂琥珀点；叠在后面的开关（千问极速）`chip_off` 留空，关着不写不变灰。
  选项带 `tiers`（官方 H3 15 秒只给小 / 标准 / 大档）：别的档只置灰不写字（手机放不下），换过去退到前面最近能选的。
- 3D 查看（只看以前转 3D 的作品）：泼溅主体在原点、环绕半径 3（y 朝下，绕 x 转半圈正面朝 +z），网格按包围球摆
  相机；网格要环境光、泼溅不做色调映射；泼溅 / 网格切换用 scene.add / remove，不用 visible（藏起来照样画）。
- 回车发送、Shift+回车换行；先挡 `isComposing || keyCode === 229`（输入法选词的回车）。
- 种子只收数字、按字符串发（可超 2^53）；种子框回车只收弹层；锁定后发完不清空。
- 拖进提示词的落点用 `caretPositionFromPoint()` 算（Chromium 真拖不会移动 selectionStart）。
- 弹层、菜单、查看器、编辑器、参数单开着时压一格历史，同一时间只一格（ui.overlay 的 watch）。
- 点作品区只收弹层 / 菜单、不穿透，判断用 composedPath；宽度变了才关弹层（键盘只改高度）；Esc 关最上面那层。
- 删除 = 移到回收站，不确认、不提示；回收站页（ui.trash）在查看器、弹层下面，返回键先关上面那层；
  彻底删除、清空回收站找不回来，都用 useArm 点两下。
- 「⋯」菜单挂在 body 上贴着按钮弹（卡片 overflow: hidden，项多了会被裁）。
- `[hidden]{display:none!important}` 不能删；`:hover` 包在 `@media (hover: hover)`；触屏卡片无悬停层，操作在预览器。
- 列表用 key 增量更新，别整块重建；视频卡片只放第一帧，桌面悬停才建静音播放器、移开就拆（别常驻 video）。
- 卡片、封面、托盘、素材位、关键帧点、分块放大的垫底用 `thumbUrl(…)`（缩略图，视频是第一帧），看图要瓦片，
  视频和下载才用 `media.url`；尺寸读 `media.width/height`（放进托盘也用它，不下原图量）、时长读 `media.duration`。
- 分块放大的卡片（job.blocks）：阶段字是服务端写好的「第 12 / 64 块」，不再拼 progress；排队、在跑都能点开边跑边看。
- 预览器默认按原图像素（fitBox 取 min(1, 适应)，不往大拉），缩放、平移都按这个默认大小算；Del 删当前张。
- 预览器拖动按 spill()：图超出屏幕的方向拖是平移，没超出（放大、缩小都算）时横拖整页换张、触屏下拉关；
  邻张跟着来，过两成屏或较快就切，到头回弹。缩放徽标的百分比按原图像素算，回「原大」或「适应」。
- 预览器判断点在画面里外按坐标（抓了指针后抬起事件的 target 永远是 stage，按 target 判断点哪都算外面）。
- 预览器图片画在铺满舞台的画布上：缩放平移在画布里画，CSS 只管整页拖、下拉的位移；视频缩放跟图片同一套 Z /
  spill，是 video 自己的 CSS 变换（先 translate 再 scale）。画布换张不重建，翻页滑完要关着过渡把位移归零（视频时
  藏着的画布也跟着）。瓦片照 tiles-kit 约定（左上锚定、2:1 金字塔、边上补满），跟 server/tiles.py 一起改。
- backdrop-filter 只写标准属性（自己补 -webkit- 的话构建会合成只剩带前缀的一条，Chromium 毛玻璃失效）。
- 表单里的输入框回车要 preventDefault（LoRA 搜索框回车会直接提交出图）。
- localStorage 只放偏好（模式、引擎、模型、取值、尺寸、提示词草稿、种子锁）和参考图的 id，读写都兜住异常。
- 参考图超过 2048² 或 3 MB 的先在浏览器里缩（shrinkRef，透明的留 PNG），作品当参考图带 `ref` 让服务端缩；
  改图的原图不缩，超过 `limits.edit_pixels`（8192²）的菜单不给局部重绘、扩图。
- 改了 src/ 必须 `npm run build` 并提交 dist/，不然用户电脑上还是旧界面（没有 CI 兜着）。
- 转圈动画（spin）的元素上别再写 transform 摆角度：要摆写进 SVG 的 g，不然每圈转过头再跳回。
- 关键帧时间跟着位置走（pins 跟 items 一一对应，改 items 处同步 pins）：拖动排序只换图不换时间；排不开的钉住
  当没钉（usablePins）；spreadTimes、keyframesText 跟服务端 spread、keyframes_text 一套，改一边两边都改。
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
- 09-25 21:22：视频「首尾帧」改成「关键帧」（最多 9 张、每张定时间）；slots.names 删了，单张、两张写法归 keyframesText。
- 09-25 21:54：用户嫌关键帧一张一个槽横排滚不动：改成跟多图参考一样叠一摞、时间在托盘里改（点一张选中、再点看大图）；
  「＋ 中间帧」删掉，「＋」永远在最后。
- 09-27 04:09：视频关键帧、参考图可以一起用，用户定托盘分两排（删了「参考图用途」拨片和 images 的 by）。
- 10-02 01:30：用户定预览按 Del 删除；鼠标左键和手机都像相册一样拖着换张。
- 10-02 09:09：放大加「千问重画」：用户要能自己写补什么，参数单在方式和倍数之间多一个描述框（每次打开是空的）。
- 10-02 20:50：用户定生成中的采样预览铺在在跑的卡片上（压暗，进度环、阶段字照旧压在上面）。
- 10-03 01:56：用户定预览不铺满、按原图像素看，没超出屏幕放大了也能拖着换张；视频素材位去掉「＋参考图」小按钮，
  跟图片一样只有一块（点卡加关键帧，参考图从托盘第二排加）。
- 10-03 02:59：用户定回收站：删除不提示、不撤销，进回收站放 30 天；顶栏垃圾桶带个数，点开整页卡片（恢复、彻底删除）。
- 10-03 02:21：用户定拖文件分两处：输入卡片上当参考图（视频不再分左右两半，进第一排有空的），别处原样进作品库
  （图片、视频都收，卡片挂「导入」写文件名）；手机先不加导入按钮。
- 10-03 03:53：用户嫌手机看大图慢，查看器换 tiles-kit 画布按块要瓦片。踩坑：画布换张不重建，翻页滑完位移带着
  过渡退回，新图从反方向滑进来，紧接着的点按还被当成按住翻页（全量测试里双击放大偶尔失灵就是它）。
- 10-03 04:56：用户定放大跑的时候逐块点亮（卡片写第几块；点开底下是原图拉大，拼好的块换上去，边跑边能缩放）。
  踩坑：同步版 Playwright 只在调它的时候派发事件，等请求要边等边调页面（seen），光 sleep 永远等不到。
- 10-03 18:15：用户定接 Krea 2：「风格」胶囊（单选 + 强度）、「扩写」开关默认开、托盘叫风格参考图（模型面板按
  slots.label 写「最多 3 张风格参考图」）；比例只有标准 / 2K 两档，从别的模型带过来的档位没有就悄悄用默认档。
- 10-12 10:32：踩坑：values 要看托盘有没有图（bare 档），托盘每排的规格又跟着取值算，都读 values 会在 App 建托盘
  store 时读到半成品。托盘改读不看输入图的 `composer.base`；`hasInputs` 写成标了返回类型的函数，不然 vue-tsc 推不出类型。
- 10-18 05:34：用户要视频预览也能缩放、跟图片一样（滚轮、双指、双击，放大超出屏幕拖着看）：video 按 Z 做
  CSS 变换，合成时按解码的帧取样，放大不糊；鼠标双击会先播停两下（跟 YouTube 一样，不延迟单击）。
- 10-18 06:20：用户要视频暂停时把这一帧当参考图：只一颗「参考当前帧」（用户嫌按钮多，视频模型也不分两排），
  进托盘第一排；截原尺寸 PNG 走 addFiles（跟拖进来的图一样缩、传），关掉查看器、焦点给描述框。
