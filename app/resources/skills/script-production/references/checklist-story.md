# 故事检查表

“机器核对”一列里的脚本都由技能 `制片流水线` 提供。

| 关 | 检查项 | 机器核对 |
| --- | --- | --- |
| 故事核 | premise / logline / controllingIdea 非空 | `story-lint` |
| 故事核 | 主角 castId 存在，want / need / flaw / stakes / dilemma 非空 | `story-lint` |
| 故事核 | audiencePayoff / endingCondition 非空 | `story-lint` |
| 集纲 | goal / hook / conflict / turn / climax / endingHook / handoffState 非空 | `story-lint` |
| 集纲 | 相邻集钩子不机械重复 | `story-lint` warning |
| 集纲 | 多集有 setupPayoff | `story-lint` warning |
| 场价值 | purpose / valueIn / valueOut / turn / entry / exit 非空 | `story-lint` |
| 场价值 | valueIn 与 valueOut 不能相同 | `story-lint` error |
| 场价值 | 场次有镜头 | `story-lint` error |
| 镜头 | purpose / coverage / axis / startState / endState 非空 | `story-lint` |
| 镜头 | 起止状态相同要说明是否刻意 | `story-lint` warning |
| 镜头 | 同场换轴有 axisChangeReason | `story-lint` warning |
| 镜头 | 有台词就有 dialogueAction | `story-lint` warning |
| 镜头 | 近景/特写占比不过低 | Agent 自检（SKILL） |
| 镜头 | 超现实/奇观写明世界规则或主观感知，并有当下含义与人物反应 | Agent 自检（SKILL） |
| 对白 | 每句台词逐字出现在整体剧本 | `script-compose` 结构化合成 |
| 对白 | 说话人按 cast 全名出现 | `script-compose` 结构化合成 |
| 人味 | 直接情绪、解释、连接词、抽象词、对称句、长句提醒 | Agent 自检（SKILL） |
| 人味 | 句长过于均匀、完整句过多、口吻接近 | Agent 自检（SKILL） |
| 资产 | 角色 appearance / voice 非空 | `continuity-lint` warning |
| 资产 | 连戏 change 有 sceneKey / before / after / reason | `continuity-lint` |
| 资产 | 场景/道具/地点变化有依据 | `continuity-lint` |
| 节奏 | 每场有 tone/tempo/look/space/wardrobe | `plan-lint` warning |
| 节奏 | 镜头时长不是平均分配 | Agent 自检（SKILL） |
| 空间 | 多人物/对话镜有 blocking/eyeline，新角色有入场 | `plan-lint` / `continuity-lint` warning |
| 一致性 | 服装台账与左右关系不冲突；同场内外层不乱变 | `continuity-lint` warning |
| 口型 | 有台词镜头尽量有 startMs，起点不超出镜头 | `plan-lint` warning |
| 阶段 | 图、帧、音、视频是否就绪 | `pipeline-audit` |

脚本只负责指出问题，不改写文本；人工或 Agent 根据补丁建议修改制片计划（`plan-patch`、`script-compose`）或项目里对应镜头的剧本。