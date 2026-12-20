---
name: asset-production
description: 资产与声音阶段（阶段 4–6）：角色/道具/场景设定与连戏、声音模式与角色选声造声台词、项目参考图与定场图出图。
metadata:
  displayName: 资产与声音
  version: "1.0"
---

# 资产与声音

本技能承接制片流水线的阶段 4–6。进入任一阶段前先读对应模块；本技能不带脚本，运行 `continuity-lint`、`image-jobs`、`tts-lines` 等脚本时，用 `skill_run_script` 指定技能 `制片流水线`（确保已加载）；引用其它技能的文件前先 `skill_load` 对应技能。

## 本技能提供

- 3 个阶段模块：`references/modules/04-asset-design.md`、`references/modules/05-voice-dialogue.md`、`references/modules/06-image-binding.md`；
- 3 个阶段提示词：`references/prompts/灯光氛围.md`、`references/prompts/美术.md`、`references/prompts/声音设计.md`；
- 公共约束：技能 `制片流水线` 的 `references/constraints.md`；选声、造声与音色参考用技能 `角色声音`，人声工具与效果链用技能 `人声音效`，项目角色/道具/场景出图用技能 `项目资产出图`。

## 阶段入口

| 阶段 | 模块 | 先读与脚本 |
| --- | --- | --- |
| 4 | `references/modules/04-asset-design.md` | 模块 4、`references/prompts/灯光氛围.md`、`references/prompts/美术.md`；脚本 `continuity-lint`；技能 `角色声音` |
| 5 | `references/modules/05-voice-dialogue.md` | 模块 5、`references/prompts/声音设计.md`；技能 `角色声音`、技能 `人声音效`；脚本 `tts-lines` |
| 6 | `references/modules/06-image-binding.md` | 模块 6；技能 `项目资产出图`；脚本 `image-jobs` |

## 边界

- 只做阶段 4–6；不写剧本、镜头内容或成片剪辑，缺剧本定稿/声音模式等前置退回上游。
- 声音模式、角色音色与台词轨以模块 5 和 `references/prompts/声音设计.md` 为准；项目参考图只经媒体生成入口生成并复制，不跳过前置门禁。
