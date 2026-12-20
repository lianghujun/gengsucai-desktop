---
name: video-production
description: 视频与成片阶段（阶段 7–9）：视频承接与逐镜生成、业务提示词终稿适配与审查、剪辑混音与交付验收。
metadata:
  displayName: 视频与成片
  version: "1.0"
---

# 视频与成片

本技能承接制片流水线的阶段 7–9。进入任一阶段前先读对应模块；本技能不带脚本，运行 `video-jobs`、`prompt-audit`、`frame-extract`、`assemble`、`pipeline-audit`、`run-state` 等脚本时，用 `skill_run_script` 指定技能 `制片流水线`（确保已加载）；引用其它技能的文件前先 `skill_load` 对应技能。

## 本技能提供

- 3 个阶段模块：`references/modules/07-frames-continuity.md`、`references/modules/08-shot-video.md`、`references/modules/09-assembly-qa.md`；
- 2 个阶段提示词：`references/prompts/首尾帧.md`、`references/prompts/镜头视频.md`；
- 2 个检查表：`references/checklists/pack-check.md`、`references/checklists/shot-review.md`；
- 公共约束与验收：技能 `制片流水线` 的 `references/constraints.md`、技能 `制片流水线` 的 `references/prompts/质检.md`、技能 `制片流水线` 的 `references/prompts/剧本提示词规范.md`；声音设计见技能 `资产与声音` 的 `references/prompts/声音设计.md`；剪辑与混音分别用技能 `成片剪辑` 与技能 `混音策略`。

## 阶段入口

| 阶段 | 模块 | 先读与脚本 |
| --- | --- | --- |
| 7 | `references/modules/07-frames-continuity.md` | 模块 7、`references/prompts/首尾帧.md`、`references/prompts/镜头视频.md`；脚本 `video-jobs` |
| 8 | `references/modules/08-shot-video.md` | 模块 8、`references/prompts/镜头视频.md`；脚本 `video-jobs`、`prompt-audit`；应用工具 `review_generate` |
| 9 | `references/modules/09-assembly-qa.md` | 模块 9；技能 `成片剪辑`、技能 `混音策略`；脚本 `assemble`、`pipeline-audit`；`references/checklists/pack-check.md` 与技能 `制片流水线` 的 `references/prompts/质检.md` |

## 边界

- 只做阶段 7–9；不重写剧本、镜头字段或资产设定，缺图、缺音色、缺提示词门禁退回上游。
- 视频逐镜串行、提交前只经唯一适配器生成终稿、登记后自动截取首尾帧并审查；审片、素材包与最终验收以 `references/modules/09-assembly-qa.md` 和公共验收清单为准。
