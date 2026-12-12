# AGENTS.md

## 项目导航
- 简介：纯浏览器的文生图、改图工具。界面与交互搬自 `h5box/imagine`，推理在页面里的 h5box 中跑
  stable-diffusion.cpp（WebGPU），模型 Qwen-Image-2.1-Turbo，权重从 Hugging Face 下到 OPFS，不要服务器。
- 上游：`h5box/h5box`（浏览器里的 Linux 兼容内核，WebGPU 经 libwebgpu → GPU Worker）；
  引擎 `leejet/stable-diffusion.cpp`。
- 技术栈（规划）：前端 Vue 3 + TS + Vite + Pinia；引擎 C++ 经 h5box 的 wali 工具链编成 `sd.wasm`；权重 GGUF。
- 现状：12-12 起步，只有设计文档；分期与验收见 `docs/2026-12/设计.md` 第 5 节。
- 工作站：`wsl-123`（经 ssh 工具），重活（编译、下权重、量化、浏览器回归）放这里。
- 核心验证命令：待建（前端单测、引擎对拍、浏览器端到端建好后写在这里）。

## 项目目录树
```text
vixbox/
├── docs/2026-12/   设计.md：范围、架构、权重候选、风险、分期、许可
├── engine/         （待建）sd.cpp → sd.wasm 的构建脚本与补丁。禁：改 h5box 源码（通用问题回上游）
├── models/         （待建）权重清单（文件、大小、SHA-256、来源、许可）、重打包与验证脚本。禁：权重文件入库
├── web/            （待建）前端，搬自 imagine/web；src/local/ 是浏览器里的本地服务，替代 FastAPI
└── h5box/          （待建）子模块，钉上游提交
```

## 项目架构图
```mermaid
flowchart TB
  ui["web/ 界面（imagine 的组件，按 schema 渲染）"] --> local["web/src/local 本地服务：任务、作品库、上传、缩略图、改图裁贴"]
  local -- "box.fetch(端口)：sd-server 的 /sdcpp/v1/*" --> sd["h5box 里的 sd.wasm（sd.cpp + ggml-webgpu）"]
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

## 项目记忆
- 12-12 21:21 用户定范围：文生、多图改图、局部重绘、扩图，加透明图与放大；只用 Turbo；最低 8GB 独显；
  权重放 HF 组织下公开（上传前再确认）。用户要求先看现成量化：现成的 Turbo 量化与 Qwen3-VL-8B GGUF 质量
  都量过，先挑现成的验证，必要时只做重打包。
- 12-12 21:21 用户问编码器能否更小：同模型低比特（IQ4_XS / Q3）与去 lm_head，或换 Zen Image Edit 的 0.8B
  编码器（sd.cpp 不支持、按原版训的），待 P0 实测再定。
