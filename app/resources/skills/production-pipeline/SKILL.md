---
name: production-pipeline
description: 从项目剧本到成片：故事五关、剧本与对白审稿、场次节奏与镜头时长分配、计划与写回、诊断与改稿复核、空间调度与角色一致性、选声、台词轨与口型对齐、资产设定、角色/场景图复制为项目参考、首尾帧即时写回、镜头视频、混音拼片、交付检查与验收。通用流程，不绑定具体剧情。
metadata:
  displayName: 制片流水线
  version: "2.0"
---

# 制片流水线

一句话：用统一方法论把当前项目从故事核推到成片，而不是直接从分镜开始写。剧本方法、分镜节奏、角色一致性、逐镜审阅与素材包检查都收在本技能内，不再依赖零散技能。

## 本技能提供

| 类别 | 内容 |
| --- | --- |
| 脚本 | 17 个，登记在 `scripts/manifest.json`，分组见下表 |
| 分阶段做法 | `references/modules/`，00 到 08 共 9 个文件 |
| 分阶段提示词 | `references/prompts/` 共 7 个文件：编剧、诊断、制片、选声配音、美术、镜头视频、质检 |
| 故事方法 | `references/methods/` 五关方法 5 个文件 |
| 赛道做法 | `references/genres/` 短剧、漫剧、影视、广告电商 4 个文件 |
| 检查表 | `references/checklist-story.md`、`references/checklists/` 的对白人味、逐镜审阅、素材包检查 3 个文件 |
| 约束与流程图 | `references/constraints.md`、`references/flow.md` |
| 计划骨架、示例与进度模板 | `assets/templates/` |

| 脚本组 | 脚本 |
| --- | --- |
| 进度 | `run-state` |
| 故事与计划 | `plan-build`、`plan-view`、`plan-patch`、`plan-lint`、`story-lint`、`continuity-lint`、`pipeline-audit` |
| 分镜节奏 | `shot-plan` |
| 剧本 | `script-compose`、`script-audit` |
| 声音 | `tts-lines` |
| 生成参数与拼片 | `image-jobs`、`frame-jobs`、`video-jobs`、`frame-extract`、`assemble` |

**写法约定**：本文和 `references/` 里，反引号中的英文小写 id 只指本技能自己的脚本和文件。读取项目、写回大纲、把图复制为项目参考图、写回首尾帧、登记镜头结果、导出素材包属于应用内操作，只说明要完成什么；用哪个应用工具、传什么参数，由你按当时的工具清单与参数定义决定。

**生成能力不绑定具体服务**：

- 图片、视频、语音来自当时可用的能力即可：技能、MCP、内置平台工具（如百炼 Token Plan）、斜杠命令或本机服务。开工前按当前能力清单确认，本技能不要求出现某个固定服务。
- `tts-lines` 负责台词编排、调用通道合成或收集已有音频并合并，也支持收集其它语音能力已生成的音频。选声清单、设计模型下载与人声音效走技能 `人声音效` 的脚本 `voice-list`、`voice-model`、`voice-effects`。服务不可用时换用别的语音通道，不必卡在配音阶段。
- 只要产物满足本节的落点与格式契约，用哪个服务不影响流水线。

## 硬规则

1. 只有成批/整库删除素材、删除项目先问用户；其余生成、拼片自行执行。
2. **先过五关再写分镜**：故事核、集纲、场价值、镜头语法、人味；`story-lint` 无 error 才进入写回与生成。
3. **先立场次契约再拆镜**：每场先写 `tone`（情绪与画面能量）、`tempo`（fast/medium/slow）、`look`（色彩/主光/镜头能量）、`space`（轴线、在场人物、入口与站位）、`wardrobe`（本场服装层次）。镜头必须继承场次契约，不得各自另起一套光色与调度。
4. **时长由内容分配，不平均**：每镜时长取“台词字数 ÷ 4.4 + 起手/收尾余量”与“动作完成时间”的较大值，再按节拍权重分配场次总时长；同一场不要连续多镜同长。需要节奏骨架时先用 `shot-plan`。
5. **诊断与改稿分开**：诊断只开单，编剧才改稿；`script-audit verify:true` 的 `gate=ready` 且 `scriptHash` 与当前剧本一致，才允许写回、出图、配音、出视频。`accepted/pending` 仍阻断，`rejected` 必须写理由。
6. **空间关系必须可追踪**：同场先定主轴线与人物左右关系；每镜写 `blocking / facing / eyeline / interaction`。新角色必须有入口动作或已在本场 `space.present`，不能凭空出现；同场切镜不得无理由翻转左右关系。
7. **角色身份单一来源**：`appearance` 固定脸型/五官、发型、体型、内层服装、外层服装、配饰与标志物；跨镜逐字沿用同一段锚点，不临时换同义词或增减衣物层次；变装必须走 `continuity` 变更记录，并按新套装补参考图。
8. 计划由项目动态推导；用户台词逐字保留；角色音色用 `voiceSpec` 四段（性别 · 年龄 · 姓名 · 效果）。说话角色在生成镜头视频前必须锁定音色参考音频；缺失时先补，不能等到拼片。
9. **先定声音模式再出视频**：整条产线只选一种——原生带声（如 HappyWan）或静音后配。原生带声把台词写进视频提示词并传角色音色参考；静音后配先出无声视频，再合成台词与背景音。同一项目不要逐镜混用两种模式。
10. **台词要跟口型**：后配模式每条台词尽量写 `startMs`（相对镜头开头的毫秒）；`tts-lines` 按起点补静音合并，`assemble` 用同一起点生成字幕。原生带声在提示词里写开口时机。成片前核对“第一次可见张嘴”和“第一句出声”的时间差。
11. 镜头必须可拍：谁在哪、做什么、观众怎么看到、信息靠什么载体；写 `production.cost` 与 `flags`，高成本镜头有叙事理由，否则先拆镜或简化。
12. 不伪造档案 ID、素材 ID、文件路径或成功状态。
13. 资产落点固定：角色/道具/场景图复制为项目参考；首尾帧只留项目并即时写回；镜头结果只登记在项目，不经过素材库；成片留在任务工作区；计划只留工作区。
14. 连续动作镜用 `chain` 接上一镜 `last` 帧；同场切镜用 `match` 改图；换景换装用 `cut` 新首帧。新场面的光色与空间必须服从该场契约。
15. 同类失败第 2 次不得原样重试；每批动作更新 `run-state`，续跑只补缺项。

完整约束见 `references/constraints.md`；流程图见 `references/flow.md`。

## 技能矩阵

| 模块 | 职责 | 何时读 | 产物 | 文件 |
| --- | --- | --- | --- | --- |
| 统筹 | 读进度、选模块、守资产落点 | 开工、续跑 | 当前阶段 | `references/constraints.md`、`run-state` |
| 0 故事设计 | 故事核、集纲、场价值、镜头语法、人味 | 新项目、剧本莫名其妙 | 五关字段 | `references/modules/00-story-design.md`、`references/methods/`、`references/genres/`、`references/prompts/编剧.md`、`references/checklist-story.md` |
| 1 计划与分镜 | 场次契约 → 节奏与时长 → 集/场/镜 → 写回项目 | 五关通过后 | `production.json`、集/场/镜 | `references/modules/01-plan-writeback.md`、`references/prompts/制片.md`、`shot-plan` |
| 2 剧本诊断与修订 | `script-compose` 合成剧本；`script-audit` 开单、决策账本与复核；按单改稿；对白去 AI 味 | 写回前、配音前 | `script`、`reports/script-audit.json`、`reports/diagnosis-decisions.json` | `references/modules/02-script-audit.md`、`references/prompts/诊断.md`、`references/prompts/编剧.md`、`references/checklists/dialogue-human.md` |
| 3 资产设定 | 身份锚点、服装层次、空间调度台账、语言习惯 | 审稿后、出图前 | `appearance`、`voice`、`space`、`wardrobe`、`continuity` | `references/modules/03-asset-design.md`、`continuity-lint` |
| 4 音色与台词 | 定声音模式、选声/造声、视频前锁定音色参考；后配合成台词与背景音并对齐口型 | 资产设定后、视频前；后配在视频后继续 | `voice-map.json`、角色音色参考音频、每镜台词与背景音轨 | `references/modules/04-voice-dialogue.md`、`references/prompts/选声配音.md`、`tts-lines`；人声音效用技能 `人声音效` |
| 5 图像与参考图复制 | 出图 → 复制为项目参考 | 资产设定后 | 角色四视图、道具与场景参考 | `references/modules/05-image-binding.md`、`references/prompts/美术.md` 第 1–3 节 |
| 6 首尾帧与连续性 | `chain / match / cut`，空间与服装连续性，生成后立即写回 | 出图后 | `firstRel`、`lastRel` | `references/modules/06-frames-continuity.md`、`references/prompts/美术.md` 第 4–5 节 |
| 7 镜头视频 | 逐镜出片、台词时机、登记结果、记录任务 ID | 帧就绪后 | 每镜 MP4、镜头结果 | `references/modules/07-shot-video.md`、`references/prompts/镜头视频.md` |
| 8 成片与验收 | 混音拼片、字幕、口型与连续性核对、交付检查；统一保留原生声并混入台词/背景轨 | 镜头齐后 | 成片、SRT、素材包 | `references/modules/08-assembly-qa.md`、`references/prompts/质检.md` |

按阶段只读一个模块，不一次读完整个技能。

## 执行顺序

与线上产线一致，八步走完再谈优化：

1. **写剧本**：故事五关与逐镜剧本；项目整体剧本由镜头与角色数据合成，不接受单独写入。对应 0 故事设计。
2. **场次契约与分镜**：每场先写 `tone / tempo / look / space / wardrobe`；需要节奏骨架时用 `shot-plan` 按时长、节拍与台词量分配每镜时长；`plan-build` 出骨架，`plan-patch` 分批补，`plan-lint` 必绿；每镜写 `blocking / facing / eyeline / interaction` 与 `production.cost/flags`。对应 1 计划与分镜。
3. **诊断与改稿**：`script-compose` 合成整体剧本，`script-audit` 开单；按 `references/checklists/dialogue-human.md` 修对白；诊断角色写决策账本，编剧按单改稿，`verify:true` 复核到 `gate=ready` 并绑定 `scriptHash` 后才写回项目。对应 2。
4. **锁定音色与台词时机**：按平台能力清单定声音模式；为每个说话角色补齐音色参考音频，再写 `voice-map.json`；后配模式为每句写 `startMs`。对应 3、4。
5. **角色/场景参考图**：`image-jobs` 按顺序出角色四视图——先面部特写，再以特写为参考出正面，最后以正面为参考出侧面与背面；每张确认后立即复制为项目的角色参考图。场景图必须空镜，并按场次 `look` 出图。对应 3、5。
6. **关键帧**：`frame-jobs` 出首/尾帧，生成一张写回一张；连镜 `chain` 用上一镜尾帧；同场切镜守住 `space.axis` 与左右关系。原生带声且要传角色音色参考时，不用首尾帧控制，改用参考图。对应 6。
7. **视频片段**：`video-jobs` 传 `audioMode`；原生带声模式把台词与开口时机写进提示词并只带本镜说话角色的音色参考，静音后配模式不写台词。提交后**转后台任务**，不轮询；完成后自动回到对话，把视频登记为该镜头的结果。对应 7。
8. **后配与导出**：静音后配模式先合成台词与背景音并回填轨道，检查口型起点；原生带声模式保留视频原生声。`assemble` 统一保留原生声、混入台词/背景轨，再按交付检查导出项目素材包。对应 4、8。

每阶段结束更新 `run-state`；阶段间用 `pipeline-audit` 看缺口。剧本、分镜、参考图、关键帧、视频、合并之外的工作（人物库、场次变体等）不塞进这条线。

## 执行纪律

1. 每阶段只读一个模块；计划结构用 `plan-view` 看紧凑表，不整份分页读取 `production.json`。
2. 先冻结计划再生成：一次 `plan-patch` 批量补当前阶段字段；结构不对用 `remove` 删条目，不用空提示词、空对象或旁路脚本绕过校验。
3. 校验失败先读全部 `errors`，按镜头/角色分组一次修完；同一校验连续两轮没有减少错误就停止并汇报，不反复 lint。
4. 每阶段最多规划一次，随后必须执行脚本或生成；不要用大段正文重复“接下来要做什么”。
5. 当前能力清单里没有任何通道能完成该阶段时，就在阶段入口停下并说明缺哪一类能力；不能一边确认生成能力不可用，一边继续规划该阶段产物。通道可随时更换，契约不变。
6. 生成、写回按阶段成批执行；每批更新 `run-state`，续跑只补缺口，不重做已完成项。
7. 所有规则只描述流程与契约，不写死角色名、镜头数、场次数或具体剧情；换项目只换数据，不换流程。
8. 用户只要求了解/梳理项目时，读完视图即停，不启动生成或改写；明确要求执行时才进入当前阶段。
9. `image-jobs`、`frame-jobs`、`video-jobs`、`assemble` 会自行复跑故事/计划/连戏校验；未过门直接失败，不能绕过校验继续生成。校验通过会自动更新 `run-state`。
10. 更新 `run-state` 时可直接传 `stage/done/notes`，不需要 `command:update`；没有字段的空更新会报错，不会假装成功。
11. 单帧生成只走“生成 → 等一次 → 看一次 → 写回”四步；不要为找路径、查尺寸或核对背景另写临时脚本、powershell 或 python，也不要重复问同一张图。两个镜头一轮，不要在一轮里塞四张以上。
12. 视频与其它长任务提交后不再轮询：任务会自动转后台，界面显示状态，完成后把结果送回对话；届时只做登记与下一步。

## 前置检查

- 先做一次能力预检：列出当前可用的技能、MCP、平台与斜杠命令，记下每个阶段准备用哪条图片/视频/语音通道；连不上的通道换一条，整类能力都缺时阻断对应阶段。
- 同时读平台能力清单的 capabilities：`nativeAudio=true` 的通道可原生带声，优先用其 `nativeAudioModels`；`referenceAudioWithFrames=false` 表示参考音频不能和首尾帧同用。据此先定整条产线的 `audioMode`（native / post），并写进 `voice-map.json`。
- 图片与视频按镜头串行，先图后视频；音色参考在视频前锁定；后配模式先写每句 `startMs`。
- 语音阶段任选可用通道：本机声音工作台在线时，用技能 `人声音效` 的脚本选声、查模型与调效果，再用 `tts-lines` 合成或合并；否则用其它语音能力生成音频，再用 `tts-lines` 的收集方式合并。原生带声模式不跑台词合成，只生成/锁定一条代表性参考音频。通道先试合成一条参考音频；失败记录错误，不在同一条产线里按镜头换通道。
- 项目已存在，画幅、分辨率已定；未定先问用户。
- 按项目 `projectType` 只读一个赛道文件：`short-drama`、`animation`、`film`、`advertising/graphic/ecommerce`。赛道只给节奏与制作边界，不提供固定剧情。

## 资源索引

- 流程图：`references/flow.md`（只有流程图）。
- 约束：`references/constraints.md`（资产落点、连续性、空间、节奏、口型、边界、质量门槛）。
- 方法：`references/methods/` 五关方法； `references/genres/` 四类赛道； `references/checklist-story.md` 检查表。
- 对白审稿：`references/checklists/dialogue-human.md`（只读补丁建议）。
- 阶段提示词：`references/prompts/` 下的 `编剧.md`、`诊断.md`、`制片.md`、`选声配音.md`、`美术.md`、`镜头视频.md`、`质检.md`。
- 脚本：`scripts/manifest.json`（每个脚本的名称、作用、入口与超时）。
- 计划骨架与示例：`assets/templates/`。