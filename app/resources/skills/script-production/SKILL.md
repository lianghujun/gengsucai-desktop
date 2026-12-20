---
name: script-production
description: 剧本创作阶段（阶段 0–3）：故事五关、完整剧本拆解、场次契约与分镜计划、业务提示词写回、剧本诊断与回归。
metadata:
  displayName: 剧本创作
  version: "1.0"
---

# 剧本创作

本技能承接制片流水线的阶段 0–3。进入任一阶段前先读对应模块；本技能不带脚本，运行 `plan-*`、`shot-plan`、`prompt-audit`、`script-*`、`story-lint` 等脚本时，用 `skill_run_script` 指定技能 `制片流水线`（确保已加载）；引用其它技能的文件前先 `skill_load` 对应技能。

## 本技能提供

- 4 个阶段模块：`references/modules/00-story-design.md` 至 `references/modules/03-script-audit.md`；
- 阶段提示词：`references/prompts/` 的编剧、剧本拆解、制片、诊断、剧本回归；
- 方法、赛道与检查表：`references/methods/`、`references/genres/`、`references/checklist-story.md`、`references/checklists/dialogue-human.md`；
- 场次舞台与镜头表：`references/场次舞台与镜头表.md`；
- 公共约束与验收：技能 `制片流水线` 的 `references/constraints.md`、技能 `制片流水线` 的 `references/prompts/剧本提示词规范.md`、技能 `制片流水线` 的 `references/prompts/质检.md`。

## 阶段入口

| 阶段 | 模块 | 先读与脚本 |
| --- | --- | --- |
| 0 | `references/modules/00-story-design.md` | 模块 0、`references/methods/`、`references/genres/`、`references/checklist-story.md`、`references/prompts/编剧.md` |
| 1 | `references/modules/01-script-breakdown.md` | 模块 1、`references/methods/06-script-breakdown.md`、`references/prompts/剧本拆解.md` |
| 2 | `references/modules/02-plan-writeback.md` | 模块 2、`references/prompts/制片.md`、`references/场次舞台与镜头表.md`；脚本 `plan-build`/`plan-patch`/`stage-project`/`plan-lint`/`shot-plan`/`shot-brief`/`prompt-audit` |
| 3 | `references/modules/03-script-audit.md` | 模块 3、`references/prompts/诊断.md`、`references/prompts/编剧.md`、`references/prompts/剧本回归.md`；脚本 `script-compose`/`script-regress`/`script-audit` |

## 边界

- 只做阶段 0–3；不代写资产、声音、逐镜生成或成片，缺前置退回上游。
- 门禁与工具用法以模块和公共约束为准；计划结构参考技能 `制片流水线` 的 `assets/templates/production.json`。
- 阶段 2 写业务提示词前先确认项目制作配置就绪（项目视频通道决定推导格式 `videoPromptProfile`，`videoAudioMode` 与方案一致；通道在制片工作台顶栏通道菜单中选择，未配置先报告）；业务提示词与覆盖引用只能逐镜手写，终稿由唯一适配器生成，细则见 `references/prompts/制片.md` 与技能 `制片流水线` 的 `references/prompts/剧本提示词规范.md`。
