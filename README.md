# 梗素材 · GengSucai

本地优先的 Windows 桌面素材库：管理图片、视频片段、文本素材，并用本地视觉模型完成解析；同时提供独立个体库，用本机 ComfyUI 生成统一外观的四视图。

Electron 38 · Vue 3 · TypeScript · node:sqlite · Playwright Test

## 功能

### 素材库

- 图片、视频、文本统一入库，拖入中间内容列或通过导入按钮添加。
- 文件按 SHA-256 去重，素材、缩略图、分析结果都保存在库目录内，整库可拷贝迁移。
- 元数据标签区分 `manual` / `ai`，支持组合筛选、搜索、排序和网格/列表视图。
- 视频解析链路：探测 → 切镜与抽帧 → 视觉语义 → 摘要 → 声音/台词 → 剧本整理。
- 分镜表、场次、角色、台词/背景音、抽帧灯箱和 Markdown/JSON/ZIP 导出。
- 分镜、元数据、摘要、声音可分层锁定；锁定层在重新分析时复用，全锁时隐藏重分析入口。
- 支持整条删除素材，并清理源文件、缩略图和分析目录。

### 个体库

- 独立于素材库的全局库，不记录素材/镜头关联。
- 类型：人物 / 动物 / 虚拟角色 / 吉祥物 / 其他；四视图：头部 / 正面 / 背面 / 侧面。
- 「新建个体」直接选择图片文件（单张或多张），不再手填表单；多张时选择：
  - 按一个个体：多张图片作为参考图合并；
  - 每张各建一个：逐张创建独立个体。
- 给已有个体补图走详情里的「补充并解析」或「导入参考图」，与新建入口分开。
- 参考图可设一张主参考、可单张删除；正面生成使用主参考，背面/侧面/头部以正视图为准。
- 四视图由 Qwen-Image 2.1 Turbo 编辑式生成，BiRefNet 输出透明 Alpha PNG。
- 生成状态按个体隔离；多个个体可提交生成任务并进入统一任务队列。

### 任务与运行组件

- GPU/模型任务统一队列：素材分析、个体解析、四视图生成、环境自检。
- 交互优先 + 模型亲和：手动任务优先，同档位/同模型任务连续执行，减少模型重复加载。
- 底部状态栏任务入口与抽屉：查看当前/排队任务、取消可取消任务、清空已完成。
- ComfyUI 模型在切回视觉解析或空闲后释放；空闲时长可设置，默认 1 分钟，0 表示不自动释放。
- FFmpeg、llama.cpp、whisper.cpp、ComfyUI、Python、模型都不随安装包分发；应用只做检测、复用、按需下载和路径配置。

## 环境要求

- Windows 10/11 x64
- Node.js 20+
- 可选运行组件：
  - FFmpeg / ffprobe
  - llama.cpp `llama-server` + Qwen3-VL 模型与 mmproj（素材/个体解析）
  - whisper.cpp + 语音模型（视频台词）
  - ComfyUI + Python + Qwen-Image 2.1 三件套、ComfyUI-RMBG / BiRefNet（四视图生成）
- 上述组件可在应用「设置 → 运行与模型」中检测、复用或下载；不要求全部就绪，缺失时对应能力不可用并会提示原因。

## 快速开始

```bash
cd app
npm install
npm run dev
```

构建并运行已构建版本：

```bash
cd app
npm run build
```

根目录 `启动梗素材.bat` 会启动 `app/out` 的构建版本；如果 `out` 不存在会先构建。

打包：

```bash
cd app
npm run dist
# 仅生成未打包目录
npm run dist:dir
```

## 测试

测试由 Playwright Test 管理，位于 `app/tests/`，串行执行。

```bash
cd app
npm test                 # 构建后运行稳定用例
npm run test:list        # 列出用例
npm run test:model       # 模型相关用例（E2E_MODEL=1）
npm run test:packaged    # 打包用例（E2E_PACKAGED=1 且设置 E2E_PACKAGED_EXE）
npm run test:report      # 打开 HTML 报告
```

- 跑测试前先退出正式应用，避免单实例锁冲突。
- 测试进程通过隐藏窗口启动，不显示、不占任务栏、不抢前台。
- fixture 使用 `演示库/梗素材库` 和设置快照，并在用例结束后恢复；测试个体、导出文件和临时库由用例清理。
- `演示库/` 不进入 Git，仓库不包含测试媒体。新环境运行前需在仓库根目录准备演示库，或按需调整 `app/tests/support/paths.ts`。

## 数据位置

- 素材库默认：`{用户目录}/素材库`
- 个体库固定：`{用户目录}/个体库`
- 设置与运行组件：`%APPDATA%/梗素材`
- 所有业务数据只存本地，不上传、不依赖云端。

素材库目录自带 `library.db`、原文件、缩略图、分析结果和备份；拷贝整个库目录即可迁移。

## 目录结构

```text
app/
  src/main/         Electron 主进程：数据库、分析、个体库、生成、任务队列、设置
  src/preload/      白名单 IPC API
  src/renderer/     Vue 界面、状态、组件
  src/shared/       跨进程类型与默认值
  resources/        元数据字典、图标源文件、按需组件许可声明
  tests/            Playwright Test 用例、Electron fixture、测试快照
  .smoke/           一次性探针与手工验证脚本，不进版本库
docs/               产品需求、技术方案、元数据字典
agents.md           工程开发约定
```

## 已知边界

- 仅支持 Windows x64。
- 任务队列是内存队列，应用重启后未完成任务不恢复。
- 外部 ComfyUI 实例的模型不由应用强制卸载；应用只释放自己启动的 ComfyUI 模型。
- 批量「每张各建一个」按图片拆分，同一张图片内多人不会自动拆成多个个体。
- Qwen-Image 2.1 Turbo 使用 CFG=1，负向提示词会作为排除指令并入正向提示词，不做独立负向引导。