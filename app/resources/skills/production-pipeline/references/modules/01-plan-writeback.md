# 模块 1：计划与写回

**适用**：没有制片计划、需要改结构、或续跑时补齐计划。
**读**：`references/prompts/制片.md`、`references/constraints.md`。

## 输入

- 用户本轮要求与台词；
- 项目现状：画幅、分辨率、角色（人物、道具、场景三类）与已有的集/场/镜；
- `run-state` 的当前阶段与已完成项。

## 步骤

1. 读 `run-state`；已有计划且未要求改结构时，跳到第 5 步补缺。
2. 项目没有集/场/镜结构时，先按提示词设计结构，再写场次契约与节奏：
   - 每场先定 `tone`（这场的热度、情绪与画面能量）、`tempo`（fast/medium/slow）、`look`（palette/keyLight/camera）、`space`（layout/axis/present/entrances）、`wardrobe`（本场服装层次）；
   - 用 `shot-plan` 传场次时长、tempo 与节拍（可带每拍台词字数与动作秒数），得到每镜时长、景别、机位与理由；不要把场次总时长平均分给每镜；
   - 同一场连续多镜同长、或快节奏场出现长镜头，先重排再写回。
   三个常见起点都走同一套契约：从一句前提扩成长篇（先故事圣经与分集，再逐场逐镜）、从一批素材盘点成大纲（先场次结构，再决定用素材还是计划镜头）、从一个场次拆分镜（先场次契约，再用 `shot-plan`）。
3. 把项目快照导出到任务工作区 `tmp/project.json`（`plan-build` 默认读这个位置）。
4. 运行 `plan-build` 生成 `production.json` 骨架；用 `plan-view` 读统计、五关缺口、镜头标题与剧本摘要，不要分页读取整份计划。
5. 用 `plan-patch` 分批补（先场次契约，再镜头字段）：
   - `cast` 的 `appearance` 与 `voiceSpec`；
   - `imageNeeds` 的角色/道具/场景提示词；
   - 每镜 `video.prompt`、`firstFrame`、`lastFrame`、`continuity`、`blocking/facing/eyeline/interaction`、`entrance`、`production`（`cost/flags/note`）；
   - 有台词的镜头写 `dialogue[].startMs`（相对镜头开头的毫秒），让后配合成能对齐开口。
   一次只补一小块；要删多余角色或图像需求时用 `remove`（`cast`、`imageNeeds`、`shots`、`scenes`、`episodes`），不要用空提示词绕过校验。
   `firstFrame.prompt` 保持两三句：景别、谁在做什么、关键道具与光；人物身份靠参考图，文字点名“谁 + 男女 + 动作/朝向”，不要复述整段剧本。新角色第一次入画要有入口动作或 `entrance:true`，不能凭空出现。

`plan-patch` 参数：`planPath` 可省略；补丁字段可直接放顶层，也可放 `patch`。支持 `story`、`cast`、`imageNeeds`、`episodes/scenes/shots` 与 `remove`。空补丁会返回 `usage` 示例，不需要读脚本源码猜参数。

6. 运行 `plan-lint`，一次读完所有 `errors`，按镜头/角色分组批量修；同一校验连续两轮没有减少错误就停止并汇报。
7. 把计划交给模块 2 诊断；`script-audit verify:true` 达到 `gate=ready` 后再写回项目，逐镜更新：
   - 标题、时长、镜头剧本（对应项目的 `positivePrompt` 字段）、`dialogue` 与 `direction`（含朝向、视线、站位、互动）；
   - 镜头剧本只认 `positivePrompt`，改台词不会自动改写剧本。
8. 更新 `run-state.stage = plan-written`。

## 完成条件

- `plan-lint` 无 error；
- 每场有 `tone/tempo/look/space/wardrobe`，镜头继承场次契约；
- 每镜时长按台词量、动作与节拍分配，不是整场平均；
- 每镜有 `video.prompt`、`production.cost/flags` 与首帧来源（`firstFrame` 或 `continuity=chain`）；多人物或对话镜有 `blocking/eyeline`；
- 有台词的镜头尽量有 `startMs`；
- 台词 id 全局唯一；
- 诊断 `gate=ready` 后才写回，项目镜头剧本能看到全部台词与调度。
