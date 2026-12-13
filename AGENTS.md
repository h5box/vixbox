# AGENTS.md

## 项目导航
- 简介：纯浏览器的文生图、改图工具。界面与交互搬自 `h5box/imagine`，推理在页面里的 h5box 中跑
  stable-diffusion.cpp（WebGPU），模型 Qwen-Image-2.1-Turbo，权重从 Hugging Face 下到 OPFS，不要服务器。
- 上游：`h5box/h5box`（浏览器里的 Linux 兼容内核，WebGPU 经 libwebgpu → GPU Worker）；
  引擎 `leejet/stable-diffusion.cpp`（钉 `571e42fb`，ggml 钉 `leejet/ggml` `5db9ef67`）。
- 技术栈：前端 Vue 3 + TS + Vite + Pinia（`web/`，细节见 `web/AGENTS.md`）；引擎经 h5box 的 wali 工具链编成 wasm；
  权重 GGUF。
- 现状：P0–P2 完成，真显卡上文生、改图、放大全流程通；待 HF 发布权重（P3）与 8GB 卡验收（P4）；
  分期、状态与实测见 `docs/2026-12/设计.md` 第 3.1、4.1、5 节。
- 工作站 `wsl-123`（ssh 工具）：一切在 `~/vixbox/` 下——`repo/`（本仓库的同步副本，h5box 在
  `repo/h5box`）、`models/`、`build/cuda/`、`cuda/`（解开的 CUDA 12.8，没装进系统）、`py/`（度量用 venv）、
  `out/`、`logs/`、`.secret/hf_token`（600）。代码只从这里同步过去，不在工作站上改。
- 核心验证命令（工作站，`~/vixbox` 下）：
  - wasm：`cd repo && h5box/tools/toolchain/run.sh engine/build-sd.sh out/sd`（`h5box-toolchain:sc3`）
  - 原生：`repo/engine/native/build-cuda.sh <sd.cpp> <cuda> build/cuda`；
    基线 `python3 -I repo/engine/native/baseline.py build/cuda/bin/sd-cli models out/<目录> [组合]`
    （先设 `LD_LIBRARY_PATH=$HOME/vixbox/cuda/root/usr/local/cuda-12.8/lib64:/usr/lib/wsl/lib`），
    画质 `py/bin/python -I repo/engine/native/metrics.py out/<目录>`
  - 权重：`python3 -I repo/models/hf.py get repo/models/candidates.json models [名字]`（断点续传、核 SHA-256）
  - 浏览器：`sh engine/browser/build-h5box.sh`（h5box dist 加补丁）→ `node repo/engine/browser/serve.mjs
    repo/out/sd/prep web-models 8390 [web/dist]` → Windows `node.exe drive.mjs <地址> <Chrome 目录>
    <输出> <用例>`（给了界面目录时冒烟页在 `/smoke/`）；真界面端到端（出图→当参考图改图→放大→刷新）
    用 `drive-app.mjs <地址> <Chrome 目录> <输出>`
  - 矩阵乘核：`sh repo/engine/bench/wgsl-gen.sh <打好补丁的 ggml>` 展开着色器 → 静态服务
    `engine/bench/` → Windows `node.exe bench.mjs <gemm.html?shapes=…> <Chrome 目录> <输出>`；
    盒里 `test-backend-ops -o MUL_MAT`
  - GPU 计时版：`SD_SRC=engine/src-prof SD_CMAKE_ARGS=-DGGML_WEBGPU_GPU_PROFILE=ON` 跑 build-sd.sh
    （经 run.sh 时 `H5BOX_DOCKER_ARGS` 加 `-e SD_SRC -e SD_CMAKE_ARGS`），sd-cli 结束时打各着色器耗时
  - 前端（本机）：`cd web && npm test && npm run build`

## 项目目录树
```text
vixbox/
├── docs/2026-12/   设计.md：范围、架构、权重候选、风险、分期、许可
├── engine/         build-sd.sh（sd.cpp → sd-cli/sd-server.wasm）、patches/（对 ggml、sd.cpp、h5box 的补丁）、
│                   browser/（冒烟页与驱动）、bench/（矩阵乘基准页）、native/（原生 CUDA 构建与基线，只作对照）。
│                   禁：直接改 h5box 子模块；它的修复只作 patches/h5box-*.patch，报上游、合入后删
├── models/         candidates.json（来源、修订、大小、SHA-256）、hf.py（钉版本、下载）、strip_gguf.py。
│                   禁：权重文件入库
├── web/            前端，搬自 imagine/web；src/local/ 是页面里的本地服务（任务、作品库、权重下载、引擎）。
│                   禁：界面绕过 local/ 直接碰 h5box、OPFS
└── h5box/          子模块，钉上游提交（工具链、libwebgpu 源码、wali.cmake 从这里取）
```

## 项目架构图
```mermaid
flowchart TB
  ui["web/ 界面（imagine 的组件，按 schema 渲染）"] --> local["web/src/local 本地服务：任务、作品库、上传、缩略图、改图裁贴"]
  local -- "box.fetch：/sdcpp/v1/*" --> sd["h5box 里的 sd-server（sd.cpp + ggml-webgpu）"]
  sd --> gpu["libwebgpu → GPU Worker → 浏览器 WebGPU"]
  local --> opfs[("OPFS：模型、成品；IndexedDB：作品库")]
  sd -- "挂载 OPFS 读模型" --> opfs
  hf[("Hugging Face：权重与清单")] --> dl["模型管理：断点续传、SHA-256 核对"] --> opfs
```

## 项目文档
- `docs/2026-12/设计.md`：范围（用户定）、架构与选型依据、权重候选与待验证项、浏览器约束与风险、分期、许可、待定问题。

## 项目约束
- 权重只用 Qwen Research License 允许的方式：非商用；转发附许可原文、NOTICE 署名句、改动说明；衍生物不以 “Qwen” 为主名。
- 权重、模型文件、生成图不入库；清单（来源、修订、大小、SHA-256）入库。
- 界面不硬编码模型、档位、参数 id：都按本地服务给的 schema 走（同 imagine）。
- 不看、不外发用户的生成内容与提示词；测试图自备。
- sd.cpp 补丁里的显存字节量用 `uint64_t`（wasm32 的 size_t 只有 4 GiB）；只有单块缓冲的大小用 size_t，
  在分配处检查能放下。显存经 `sd_backend_dev_memory` 取（ggml-webgpu 给 64 位）。
- 工作站上吃多核的命令（编译、回归）经 `~/h5box-toolchain/w11-regress/with-lock.mjs` 排队（机器上还有别的任务），
  容器加 `--cpuset-cpus 0-15`；别的目录只读。

## 项目记忆
- 12-12 21:21 用户定范围：文生、多图改图、局部重绘、扩图，加透明图与放大；只用 Turbo；最低 8GB 独显；
  权重放 HF 组织下公开（上传前再确认）；先用社区现成量化，必要时只重打包。
- 12-12 21:36 HF 令牌（细粒度，只对个人账号）存工作站 `.secret/hf_token`；账号尚无组织，上传前问清放哪。
- 12-12 21:52 原生 VAE 解码 1024² 计算缓冲 4.6 GB：浏览器必须 `--vae-tiling`。
- 12-12 21:58 这台 Chrome 的 WebGPU maxBufferSize 2 GiB，ggml-webgpu 拿它当显存：补丁加 `GGML_WEBGPU_MEMORY_MIB`
  由页面按显存档给（`web/src/local/box.ts`）；WebGPU 问不到显存多大，档位由用户在模型文件面板选。
- 12-12 23:45 WebGPU 不需要 F32 精度补丁（512² 加不加 PSNR 无差）；日后黑图 / NaN 先查 FF 下投影、to_out 的 f16 溢出。
- 12-13 02:05 选型定 DiT AD-Q4_K + 编码器 IQ4_XS 去头（3882 MiB，进 4 GiB），双种子 LPIPS 见设计 3.1。
- 12-13 02:41 浏览器里崩在调度器拷贝断言（`ggml_are_same_layout`）多半是 WebGPU 缺算子、图被切碎：先跑
  `test-backend-ops support -b WebGPU` 查覆盖（放大缺 LEAKY_RELU，已补丁）。
- 12-13 03:00 h5box 的 `{type:'opfs'}` 挂载只在挂上时读一遍目录，页面后来写进 OPFS 的文件盒里看不到
  （`invalidate()` 对它无效）：权重组合变了 `local/box.ts` 重挂 /models。
- 12-13 07:05 用户定默认分辨率 512²；档位改成 快 512² / 标准 768² / 高清 1024²，去掉 1312²。
- 12-13 09:10 用户定 subgroup-matrix 先放（Chrome 默认不开）。预算装不下 DiT 时每步分段重读（一张慢 2–3 倍）：
  先看日志有没有 `segmented execution`。
- 12-13 12:40 记账改 64 位后 4096 是真 4 GiB 预算（DiT 分 34 段）。预算大过实际空闲显存时驱动换页、不报错，
  VAE 解码 3 s → 17 s：先看 `nvidia-smi.exe` 峰值。详见设计 4.1。
- 12-13 13:12 用户定：显存档做成模型文件面板里的设置、默认 8–12 GB；64 位记账先不向 sd.cpp / ggml 提 PR。
