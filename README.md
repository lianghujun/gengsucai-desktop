# 梗视频 · GengShipin

本地优先的 Windows 桌面 AI 视频创作工作台：素材库、系列化、制片工作台、成片工作台与本地 Agent 助手在同一条链路里完成从素材到成片的制作。

Electron 38 · Vue 3 · TypeScript · electron-vite · node:sqlite · Playwright Test

## 宣传视频

https://github.com/user-attachments/assets/e845c1d9-368f-4926-9d59-eaeae7f9e217

[下载原文件（1080p，45.5 秒，39 MB）](https://raw.githubusercontent.com/lianghujun/gengsucai-desktop/main/promo/renders/gengshipin-promo-v3.mp4) · [视频规格与说明](promo/SPEC.md)

## 功能概览

### 素材库

- 图片、文本（剧本/台词）统一入库：拖拽文件或文件夹、选择文件导入，按内容 SHA-256 去重，库目录自包含，拷走即可迁移。
- 受控标签字典（人工 / AI 两种来源）组合筛选、关键词搜索与排序；场景图支持变体归属父场景，剧本封面可单独设置。
- 素材详情展示技术信息、AI 摘要与元数据；AI 摘要可锁定，分析只在 Agent 调用工具时执行，不自动解析。
- 侧栏提供「AI 对话 / 工作区」右栏：Agent 会话与任务工作区文件并排查看。

### 个体、道具与声音库

- 个体/道具保存在当前素材库的独立 `individuals.db` 中，随库备份与迁移；支持人物、动物、虚拟角色、吉祥物、道具等类型。
- 四视图固定槽位（头部 / 正面 / 侧面 / 背面），参考图可多张、可设主参考；支持锁定防止覆盖，可登记一段基础音色参考音频与造声提示词。
- 声音库（库级数据）：音乐、氛围、音效、人声按内容去重，可从成片工作台侧栏导入、录音、搜索试听并加入声音时间线。

### 系列化

- 剧名级容器：承载跨集共享的世界观、视觉基调、角色卡（设定 / 参考图 / 音色）与集号顺序。
- 系列设定以拷贝方式进入各集；修改系列不自动回写已建项目，系列卡与项目角色可显式同步或新建拷贝。

### 制片工作台

- 当前项目工作区：左栏大纲按「集 → 场 → 镜」组织，支持增删、拖拽排序、跨场移动；集/场标题、提示词、台词、调度、参考图、首尾帧与关键帧集中编辑。
- 分镜与提示词：由 Agent 按「视频制作流水线」技能读剧本、建场与镜头，直接写业务提示词文档（`# 画面 / # 环境声 / # 配乐` + 语义标签），提交时由唯一适配器确定性生成通道终稿；逐镜生成并在登记后自动截取首尾帧，再运行生成审查。
- 项目制作配置：同一项目所有会话共用对话模型、生图/视频/配音通道；通道在制片工作台顶栏通道摘要菜单切换（切换视频通道前确认并失效旧审读），对话模型在输入区模型按钮切换；素材库与新项目沿用设置页全局默认。
- 分镜重写与选片：最终提示词卡支持「Agent 重新生成」「恢复上一版（每镜保留最近 20 版）」「保存并通过审读」，分镜批量卡支持「分镜剧本 / 分镜视频」；按设置中的抽卡条数生成多条候选，在生成结果区采用或淘汰。
- 视频优先生成：绑定镜头提交生成，默认带场景定场图与出场角色四视图；按 `chain / match / cut` 承接上一镜自动截取的尾帧（`chain` 最多连一跳，连续接龙第二跳起降为参考图）；支持结构化参考素材、关键帧与原生续写；结果登记时自动截取首帧与尾帧并更新成片装配。
- 镜头结果管理：每个镜头保留图片/视频结果与候选（采用 / 淘汰）；视频自带音频时登记为原生声并自动抽取音轨链接到声音时间线。
- 生成审查与剪辑审查：内置 `review_generate` 等工具结合 FFmpeg 本地检查与视觉模型复核，记录阻断项与豁免理由。

### 成片工作台

- 装配：镜头选条、入出点、分段、转场、字幕（逐句时间）、叠加层（视频/图片/文字 + 关键帧），支持变速、取景放大、亮度/对比/饱和、滤镜、LUT、画幅填充。
- 声音时间线：对白 / 环境 / 音乐 / 音效四轨，片段增益、淡入淡出、静音、音量自动化点、拆分合并、轨道静音、总输出与响度归一（-16 LUFS）及混音导出。
- 原生声链接片段：视频原生声与画面联动显示为带波形的链接片段，位置和入出点随视频变化，可调增益/淡入淡出/静音/自动化；解除链接后成为独立音频片段，对应镜头改为混音。
- 预览与导出：实时帧预览、监视器播放；渲染 MP4 与 SRT（支持仅渲染选区/指定镜头、预览档与终版、画质预设、封面帧），字体、字号、描边、位置与颜色走应用级输出设置。

### AI 助手（Agent）

- 本地 Agent 循环，模型通过应用「模型」页登记：支持 OpenAI / Anthropic 兼容接口、上下文窗口与图片能力标记、思考强度档位；密钥使用系统 `safeStorage` 加密保存，不回显、不写日志。
- 会话与目标：多会话切换、插话队列、目标（objective）持续推进与暂停/取消、后台任务回传、检查点续跑与截断恢复、子 Agent、上下文占用显示与压缩。
- 能力与审批：每次询问 / 自动审批 / 完全访问三档；生成、删除、外部调用、终端命令按档位确认并记录审计；完全访问档仍保留必要审计与可追溯性。
- 内置工具：素材/标签检索、素材分析、大纲与镜头、系列、角色与音色、镜头结果登记、成片装配与渲染、声音时间线、审片、技能脚本、任务工作区文件、斜杠命令、MCP 调用与安装、网页检索等，具体契约见 [docs/内置工具契约.md](docs/内置工具契约.md)。
- 技能与提示词：内置技能放在 `app/resources/skills/`（视频制作流水线主技能兼编排者，以及可单独调用的成片剪辑、角色音色、人声音效、图片生成、故事设计、分镜拆解、剧本诊断、美术设定、声音设计、混音策略、审片与验收），可被 `skill_load` / `skill_run_script` 调用；每个技能统一使用 `inputs/`、`outputs/`、`scripts/`、`prompts/`、`references/`、`assets/` 目录；设置「能力 > 技能」点击技能可打开全文查看器，按输入契约、输出契约、提示词模板、说明文档、脚本与资源浏览全文；内置提示词在 `app/resources/prompts/`。
- 媒体通道与外部能力：图片/视频/语音生成统一走 `media_generate`，通道按项目制作配置（制片顶栏通道菜单）选择，素材库作用域沿用设置页全局默认（登记模型、平台接口/CLI、MCP 服务器）；支持 MCP stdio/HTTP、OAuth 与工具认领；未配置外部能力时明确提示，不伪造连接。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 桌面壳 | Electron 38（Windows x64） |
| 前端 | Vue 3.5 + TypeScript 5.7 + electron-vite 2 + Vite 5，无 Pinia |
| 界面原语 | Reka UI（菜单、弹层、对话框、下拉） |
| 数据 | `node:sqlite`（`DatabaseSync`，WAL），默认不建外键 |
| 压缩 | fflate（ZIP、组件解压） |
| 外部运行时 | FFmpeg / ffprobe（登记路径，不随包分发）、ComfyUI（可选）、MCP 服务（如 FreeVideo / VoiceBox） |
| 测试 | Playwright Test + Electron fixture（隐藏窗口、串行、快照恢复） |

## 环境要求

- Windows 10/11 x64
- Node.js 22.5+（建议 24，`node:sqlite` 需要）
- 可选：FFmpeg / ffprobe（抽帧、探针、成片渲染与混音）、ComfyUI、MCP 服务器（如 FreeVideo 视频生成、VoiceBox 语音）、OpenAI / Anthropic 兼容模型接口
- 应用不打包、不启动本地推理服务；模型与外部组件由用户在应用内登记或配置

## 快速开始

```bash
cd app
npm install
npm run dev
```

仅检查与构建：

```bash
cd app
npm run typecheck
npm run build
```

Windows 下根目录 `启动梗视频.bat` 会启动 `app/out` 的构建产物（不存在时先构建）。

## 测试

```bash
cd app
npm run test:fast    # 单元测试（不启动 Electron）
npm run test:all     # 构建后运行全部 Playwright 用例（单元 + Electron E2E + eval + golden）
npm run test:eval    # 视频制作流水线 Agent 评测（默认使用脚本注入/本地夹具，不调用真实模型）
npm run test:golden  # Agent 黄金集评分（内置基线）
```

- 分组脚本（`test:agent:*`、`test:workspace:*`、`test:library:*` 等）见 `app/package.json`。
- Electron 用例使用 Playwright fixture 以隐藏窗口、独立临时 `userData` 启动，跑前建议先退出正在运行的正式应用，避免文件占用与单实例锁冲突。
- 用例使用仓库根目录 `演示库/梗视频库` 作为演示库并拷贝到 `app/tests/.baseline/`，测试结束后恢复；该目录不入库，缺失时需自行准备演示库。
- Electron E2E 依赖演示库与当前界面结构，界面重构后部分用例可能滞后；`test:fast`、`test:eval`、`test:golden` 不启动 Electron，也不需要演示库。
- 测试临时设置快照在 `app/tests/.baseline/`、报告在 `app/tests/.report/`、产物在 `app/tests/.artifacts/`，均已 `.gitignore`。

## 打包

```bash
cd app
npm run dist        # 构建 + electron-builder 生成 NSIS 安装包：app/dist/GengShipin-<version>-setup.exe
npm run dist:dir    # 仅生成未打包目录 app/dist/win-unpacked
```

- 安装包只包含应用代码、渲染资源、元数据字典、声音目录、内置技能/提示词与随附许可；不包含 FFmpeg、ComfyUI、Python、模型文件或任何用户数据。
- 未签名安装包会触发 Windows SmartScreen 提示；代码签名接入模板见 [app/signing.template.yml](app/signing.template.yml)。

## 数据位置与隐私

- 素材库默认 `{用户目录}/素材库`；制片工作台库默认 `{用户目录}/AI工作台`（沿用历史目录名）。两库各自包含 `library.db`、`assets/`、`thumbs/` 等，整库拷贝即可迁移。
- 个体/道具数据保存在当前素材库的 `individuals/individuals.db`。
- 素材库与制片工作台两库分别在各自根目录的 `backup/` 下保留 SQLite 快照（自动 / 手动 / 恢复前）；设置 → 数据位置可立即备份、查看并恢复所选快照，恢复前校验并先保存当前库，运行中或排队任务时拒绝恢复。
- 应用设置、模型登记与密钥密文保存在 `%APPDATA%/梗视频/`；会话工作区在 `%APPDATA%/梗视频/task-workspaces/`。
- 所有业务数据默认只存本机；只有用户显式配置并调用外部 AI / 平台 / MCP 时才会把必要信息发往对应地址。
- API Key 与远程凭据用系统 `safeStorage` 加密保存，不写日志、不进入导出包或素材包；仓库不包含任何密钥、个人库数据或真实素材。
- 仓库中的 `演示库/` 为本地测试夹具，已 `.gitignore`，不会被提交或发布。

## 目录结构

```text
app/
  src/main/           主进程：数据库、素材/个体、成片装配与渲染、声音时间线、Agent 运行时、MCP/平台通道、任务队列、设置
  src/preload/        IPC 白名单 API
  src/renderer/src/   Vue 界面、状态、组件与主题
  src/shared/         跨进程类型与默认值
  resources/          元数据字典、声音目录、内置技能与提示词、图标、许可声明
  build/              安装包图标等构建资源
  scripts/            辅助脚本（签名验证等）
  tests/              Playwright 用例（unit / e2e / eval / golden）、fixture 与支持代码
docs/                 业务方案、技术方案、设计规范、工具/技能/斜杠命令契约与架构图
wiki/                 GitHub Wiki 页面源文件
agents.md             工程协作约定（真源优先级、硬约束、验证要求）
```

## 文档

- [docs/产品需求说明书-素材管理桌面端.md](docs/产品需求说明书-素材管理桌面端.md)：素材库业务目标与需求
- [docs/AI视频业务方案.md](docs/AI视频业务方案.md)：系列化、制片与成片业务规则
- [docs/生产线前置业务方案.md](docs/生产线前置业务方案.md)：个体/道具资产方案
- [docs/技术方案-梗视频.md](docs/技术方案-梗视频.md)：架构、数据、Agent、通道、测试与打包
- [docs/设计规范-界面.md](docs/设计规范-界面.md)：界面尺寸、色彩、组件与交互规范
- [docs/内置工具契约.md](docs/内置工具契约.md)：Agent 内置工具入参、权限与返回
- [docs/技能契约.md](docs/技能契约.md)：技能编写约定与内置技能/脚本清单
- [docs/平台接入能力矩阵与Bridge设计.md](docs/平台接入能力矩阵与Bridge设计.md)：平台通道能力与适配设计
- [docs/Agent效果评测.md](docs/Agent效果评测.md)：黄金任务与评分口径
- [docs/斜杠命令契约.md](docs/斜杠命令契约.md)：斜杠命令数据与展开规则
- [wiki/](wiki/)：面向使用者的 Wiki 源文件（快速开始、功能指南、视频制作流水线、架构数据、开发测试、打包发布、常见问题）
- [GitHub Wiki](https://github.com/lianghujun/gengsucai-desktop/wiki)：已发布的在线 Wiki（含配图、架构图与 Mermaid 流程图）

## 许可证与第三方组件

- 本项目以 [MIT License](LICENSE) 开源。
- 随应用分发的第三方依赖许可：`fflate`（MIT，见 `app/resources/licenses/fflate-LICENSE`）；Electron/Chromium 及其他 npm 依赖的许可见各自发行包。
- 不随包分发的可选组件（FFmpeg、ComfyUI、模型等）许可见 `app/resources/licenses/OPTIONAL-COMPONENTS.txt`。
