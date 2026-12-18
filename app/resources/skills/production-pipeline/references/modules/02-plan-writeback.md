# 模块 2：计划与写回

**适用**：没有制片计划、需要改结构、或续跑时补齐计划。
**读**：`references/prompts/制片.md`、`references/prompts/剧本拆解.md`（完整剧本输入时，读模块 1 的工作单）、`references/constraints.md`。

## 输入

- 用户本轮要求与台词；
- 项目现状：画幅、分辨率、角色（人物、道具、场景三类）与已有的集/场/镜；
- 模块 1 产出的完整剧本拆解工作单（见 `references/methods/06-script-breakdown.md`）；
- `run-state` 的当前阶段与已完成项。

## 步骤

1. 读 `run-state`；已有计划且未要求改结构时，直接跳到第 5 步补缺。
2. 项目没有集/场/镜结构时，先按提示词设计结构，再写场次契约与节奏：
   - 每场先定 `tone`（这场的热度、情绪与画面能量）、`tempo`（fast/medium/slow）、`look`（palette/keyLight/camera）、`space`（layout/axis/present/entrances）、`wardrobe`（本场服装层次）；
   - 用 `shot-plan` 传场次时长、tempo 与节拍（可带每拍台词字数与动作秒数），得到每镜时长、景别、机位与理由；也可以把已写好的镜头直接传 `shots`（有 `dialogue` 就按字数算，无台词补 `actionSec`），不要求先自造节拍表。不要把场次总时长平均分给每镜；
   - 自己分配时长也可以，但每镜必须留得下核对依据：有台词按字数/4.4+0.5，无台词写 `actionSec` 或一句 `durationNote`；`plan-lint` 会点出“无台词却超 4 秒且没有依据”的镜头；
   - `targetDurationSec` 是节奏预算，不要用镜头合计反填；差额超过 12% 时补节拍或改目标，并在场次 `notes` 写一句为什么是这个总长；
   - 同一场连续多镜同长、或快节奏场出现长镜头，先重排再写回。
   三个常见起点都走同一套契约：从一句前提扩成长篇（先故事圣经与分集，再逐场逐镜）、从一批素材盘点成大纲（先场次结构，再决定用素材还是计划镜头）、从一个场次拆分镜（先场次契约，再用 `shot-plan`）。如果输入是一份完整剧本，模块 1 已产出 Scene→Beat 工作单，这里直接把 Beat 落成镜头；不要按段落平均切句，也不要把整稿直接写回 `script`。
3. 用 `project_export` 把项目快照导出到任务工作区 `out/tmp/project.json`（`plan-build` 默认读这个位置）。项目增删、重排或重建过集/场/镜后要重新导出并跑 `plan-build`；旧计划里的已删镜头不会继承到新节点，`plan_get` 会提示计划过期。
4. 运行 `plan-build` 生成 `production.json` 骨架；用 `plan-view` 读统计、五关缺口、镜头标题与剧本摘要，不要分页读取整份计划。
5. 用 `plan-patch` 分批补（先节拍表，再场次契约，再镜头字段）：
   - 先把每场拆成节拍：谁对谁做了什么、说了什么、听者怎么接、这一拍结束后处境变成什么；一镜对应一拍或一段连续动作；
   - `cast` 的 `appearance` 与 `voiceSpec`；
   - `imageNeeds` 的角色/道具/场景提示词；
   - 每场 `tone/tempo/look/space/wardrobe/entry/exit/transition`；
   - 场次 `stage`：上下场先定坐标轴线，写 `entities/landmarks/axis/light/planes`（规范见 `references/场次舞台与镜头表.md`）；每镜写 `camera`（坐标、对准、高度、俯仰、轴线侧）与 `state`（首末状态全量），同场起态自动继承，越轴必须新增镜头行并写 `reason`；
   - 补齐 `space/look/wardrobe/stage`、`camera/state`、`coverage/lens/movement`、`composition/negatives`、`startState/endState`、`actions/action/reaction` 与结构化 `dialogue` 等字段；字段齐后通读场次与本镜全部相关项，由你一次性写出完整自然语言提示词，写入各镜 `video.prompt`（`plan-build` 会同步为 `screenplay`），不由脚本按字段拼接；
   - 写回用 `outline_shot_update` 批量提交：全部提示词一次写成工作区 JSON 后用 `fromPath`，或直接 `shots:[{outlineId, positivePrompt, refs}]`；不要逐镜调用。
- 写提示词时把空间、光线、氛围、构图、人物与动作、负向/空镜约束、镜头运动等放在一起权衡，写成连贯自然画面，不按固定顺序逐行抄字段；场次背景与本镜实际画面冲突时按本镜事实统一口径，不把矛盾原句都写进去；台词不进画面散文；镜头目的、调度备注、备注、情绪只留在计划里。空镜必须写「画面中没有人物，不设朝向、视线与互动」，负向约束写进 `negatives`；
   - 每镜 `continuity`、`entrance`、`production`（`cost/flags/note`）；不预生成首尾帧，计划里的 `frames` 由 `plan-build` 从项目快照的自动截取帧写入；
   - 画面里出现角色名就必须同时绑定 `castId`（`state.start`、`actions`、`direction.actions`、`dialogue.castId` 或 `video.references`）；只写名字不绑角色，视频不会带该角色的参考图；
   - 有台词的镜头写 `dialogue[].startMs`（相对镜头开头的毫秒），让后配合成能对齐开口。
   一次只补一小块；要删多余角色或图像需求时用 `remove`（`cast`、`imageNeeds`、`shots`、`scenes`、`episodes`），不要用空提示词绕过校验。
   新角色第一次入画要有入口动作或 `entrance:true`，不能凭空出现。

`plan-patch` 参数：`planPath` 可省略；补丁字段可直接放顶层，也可放 `patch`。支持 `story`、`cast`、`imageNeeds`、`episodes/scenes/shots` 与 `remove`；只修改已有条目，新建场次/镜头要先在项目里建立并重跑 `plan-build`。空补丁会返回 `usage` 示例，不需要读脚本源码猜参数。

6. 运行 `plan-lint`，一次读完所有 `errors`，按镜头/角色分组批量修；同一校验连续两轮没有减少错误就停止并汇报。有场次舞台时同时读舞台告警：越轴、互动画外、起态断链按镜头表修，改完用 `stage-project` 看镜头表确认左右关系；`plan-patch` 若返回 `ok:false` 与 `conflicts`，说明补丁触及的场次有硬冲突（越轴无 reason、互动不可见、坐标越界），计划未改动，按 conflicts 修正补丁后重提，不要绕过。
7. 把计划交给模块 3 诊断；`script-audit verify:true` 达到 `gate=ready` 后再写回项目，逐镜更新：
   - 标题、时长、镜头提示词（对应项目的 `positivePrompt` 字段，传 `video.prompt` 完整全文，不缩写成一句动作）、`dialogue`；`direction` 只写转场；结构字段留在计划，`positivePrompt` 接收你写好的完整提示词；
   - 绑定 `refs`：把 `video.references`、动作与 `state.start` 里的角色写成 `kind=cast` 的引用；只写提示词不写 refs，项目不会带该角色参考图；
   - 提示词由你整体写作；改结构字段或台词后，重新整体改写受影响镜头的 `video.prompt` 再写回，不做局部拼接。
8. 更新 `run-state.stage = plan-written`。

## 完成条件

- 完整剧本输入时，Scene→Beat 工作单已拆到镜头，事实链、关系变化与潜文本证据都有落点；
- `plan-lint` 无 error；
- 每场有 `tone/tempo/look/space/wardrobe`，镜头继承场次契约；有 `stage` 时越轴有 `reason`、互动不在画外、起态不断链；
- 每镜时长按台词量、动作与节拍分配，不是整场平均；
- 每镜有 `video.prompt`、`production.cost/flags` 与明确的 `continuity`；多人物或对话镜有 `blocking/eyeline`；不预生成首尾帧，自动截取帧路径由 `plan-build` 写入 `frames`；
- 有台词的镜头尽量有 `startMs`；
- 台词 id 全局唯一；
- 诊断 `gate=ready` 后才写回，项目镜头剧本能看到全部台词与调度。
