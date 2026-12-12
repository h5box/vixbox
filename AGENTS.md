# AGENTS.md

## 项目导航
- 简介：纯浏览器的文生图、改图工具。界面与交互搬自 `h5box/imagine`，推理在页面里的 h5box 中跑
  stable-diffusion.cpp（WebGPU），模型 Qwen-Image-2.1-Turbo，权重从 Hugging Face 下到 OPFS，不要服务器。
- 上游：`h5box/h5box`（浏览器里的 Linux 兼容内核，WebGPU 经 libwebgpu → GPU Worker）；
  引擎 `leejet/stable-diffusion.cpp`（钉 `571e42fb`，ggml 钉 `leejet/ggml` `5db9ef67`）。
- 技术栈：前端 Vue 3 + TS + Vite + Pinia（待搬）；引擎经 h5box 的 wali 工具链编成 wasm；权重 GGUF。
- 现状：P0 进行中——原生 CUDA 基线已出图；浏览器（真显卡 Chrome）512² 出图与原生一致（PSNR 44 dB）；
  分期与验收见 `docs/2026-12/设计.md` 第 5 节。
- 工作站 `wsl-123`（ssh 工具）：一切在 `~/vixbox/` 下——`repo/`（本仓库的同步副本，h5box 在
  `repo/h5box`）、`models/`、`build/cuda/`、`cuda/`（解开的 CUDA 12.8，没装进系统）、`py/`（度量用 venv）、
  `out/`、`logs/`、`.secret/hf_token`（600）。代码只从这里同步过去，不在工作站上改。
- 核心验证命令（工作站，`~/vixbox` 下）：
  - wasm：`cd repo && h5box/tools/toolchain/run.sh engine/build-sd.sh out/sd`（`h5box-toolchain:sc3`）
  - 原生：`repo/engine/native/build-cuda.sh <sd.cpp> <cuda> build/cuda`；
    基线 `python3 -I repo/engine/native/baseline.py build/cuda/bin/sd-cli models out/<目录> [组合]`
    （先设 `LD_LIBRARY_PATH=$HOME/vixbox/cuda/root/usr/local/cuda-12.8/lib64:/usr/lib/wsl/lib`）
  - 权重：`python3 -I repo/models/hf.py get repo/models/candidates.json models [名字]`（断点续传、核 SHA-256）
  - 浏览器：`sh engine/browser/build-h5box.sh`（h5box dist 加补丁）→ `node repo/engine/browser/serve.mjs
    repo/out/sd/prep web-models 8390` → Windows `node.exe drive.mjs <地址> <Chrome 目录> <输出> <用例>`

## 项目目录树
```text
vixbox/
├── docs/2026-12/   设计.md：范围、架构、权重候选、风险、分期、许可
├── engine/         build-sd.sh（sd.cpp → sd-cli/sd-server.wasm）、patches/（对 ggml、sd.cpp、h5box 的补丁）、
│                   browser/（冒烟页与驱动）、native/（原生 CUDA 构建与基线，只作对照）。
│                   禁：直接改 h5box 子模块；它的修复只作 patches/h5box-*.patch，报上游、合入后删
├── models/         candidates.json（来源、修订、大小、SHA-256）、hf.py（钉版本、下载）、strip_gguf.py。
│                   禁：权重文件入库
├── web/            （待建）前端，搬自 imagine/web；src/local/ 是浏览器里的本地服务，替代 FastAPI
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
- 工作站上吃多核的命令（编译、回归）经 `~/h5box-toolchain/w11-regress/with-lock.mjs` 排队（机器上还有别的任务），
  容器加 `--cpuset-cpus 0-15`；别的目录只读。

## 项目记忆
- 12-12 21:21 用户定范围：文生、多图改图、局部重绘、扩图，加透明图与放大；只用 Turbo；最低 8GB 独显；
  权重放 HF 组织下公开（上传前再确认）。用户要求先看现成量化：现成的 Turbo 量化与 Qwen3-VL-8B GGUF 质量
  都量过，先挑现成的验证，必要时只做重打包。
- 12-12 21:21 用户问编码器能否更小：同模型低比特（IQ4_XS / Q3）与去 lm_head，或换 Zen Image Edit 的 0.8B
  编码器（sd.cpp 不支持、按原版训的），待 P0 实测再定。
- 12-12 21:36 HF 令牌（细粒度，只对个人账号 skskk）存工作站 `.secret/hf_token`；账号尚无组织，上传前问清放哪。
- 12-12 21:52 原生基线（5060 Ti 16GB，AD-Q4_K + 官方 TE Q4_K_M，1024²）：编码 2.2 s、8 步 14.4 s、VAE 解码
  5.6 s；中英文字都对。VAE 解码计算缓冲 4.6 GB——浏览器要分块或用 TAE。TE 的 output.weight 不加载，去掉省约
  490 MiB；output_norm 也不用，但 sd.cpp 校验它在，得留。
- 12-12 21:58 这台 Windows Chrome 158 的 WebGPU 报 maxBufferSize 2 GiB（h5box bench），ggml-webgpu 拿它当显存
  上报：补丁加 `GGML_WEBGPU_MEMORY_MIB` 由页面给（现用 4095）。wasm32 的 size_t 记账过 4 GiB 会回绕（TE 显示成
  206 MiB），能跑；对驻留规划的影响待查。
- 12-12 23:40 浏览器灰图根因：h5box 内核登记的 ring 只增不减（上限 256），sd.cpp 每次 load_tensors 新开线程，
  第 2～3 步起新线程 ring 被拒，其 WebGPU 写入被静默丢弃，权重全 0。修复见 patches/h5box-ring-close.patch
  （带单测），待报上游。查法：逐段权重哈希对原生，再按张量追最后一次上传。
- 12-12 23:45 WebGPU 不需要 Vulkan 那样的 F32 精度（512² 加不加 PSNR 无差，无 NaN）；日后黑图/NaN 先查 FF 下投影、
  to_out 的 f16 溢出。浏览器 512² 8 步约 90 s（编码 8 s，每步约 10 s），1024² 每步约 40 s，matmul 受算力限制。
