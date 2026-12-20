# 模块 2：计划与写回

**适用**：没有制片计划、需要改结构、或续跑时补齐计划。
**读**：`references/prompts/制片.md`、`references/prompts/剧本拆解.md`（完整剧本输入时，读模块 1 的工作单）、技能 `制片流水线` 的 `references/constraints.md`。

## 输入

- 用户本轮要求与台词；
- 项目现状：画幅、分辨率、角色（人物、道具、场景三类）与已有的集/场/镜；
- 模块 1 产出的完整剧本拆解工作单（见 `references/methods/06-script-breakdown.md`）；
- `run-state` 的当前阶段与已完成项。

## 步骤

1. 读 `run-state`；已有计划且未要求改结构时，直接跳到第 5 步补缺。
2. 项目没有集/场/镜结构时，先按提示词设计结构，再写场次契约与节奏：
   - 每场先定 `directing`（`intent/approach/rejected/hooks.image/hooks.sound`，完整剧本输入时沿用模块 1 工作单）、`tone`（这场的热度、情绪与画面能量）、`tempo`（fast/medium/slow）、`look`（palette/keyLight/fill/practicals/colorTemp/contrast/grade）、`space`（layout/axis/present/entrances）、`wardrobe`（本场服装层次）；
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
   - 每场 `directing/tone/tempo/look/space/wardrobe/entry/exit/transition`；
   - 场次 `stage`：上下场先定坐标轴线，写 `entities/landmarks/axis/light/planes`（规范见 `references/场次舞台与镜头表.md`）；每镜写 `camera`（坐标、对准、高度、俯仰、轴线侧）与 `state`（首末帧人物位置/朝向全量，关键道具起止状态与持有者写进 `state.props`），同场起态与道具状态自动继承，越轴必须新增镜头行并写 `reason`；动作或画面需要的地标/家具先登记 `stage.landmarks`，需要的新道具先入 `cast` 再进 `state.props`；
   - 补齐 `space/look/wardrobe/stage`、`camera/state`、`coverage/lens/movement`、`composition/negatives`、`startState/endState`、`blocking/facing/eyeline`、`actions/action/reaction` 与结构化 `dialogue` 等字段；字段齐后先不要写提示词，等 `script-regress` 通过后再按 `shot-brief` 写法整镜一次写入 `video.prompt`（`plan-build` 会同步为 `screenplay`），不由脚本按字段拼接；
   - 写回用 `outline_shot_update` 批量提交：按场手写并审过的一场提示词写成工作区 JSON 后用 `fromPath`，或直接 `shots:[{outlineId, positivePrompt, refs}]`；不要逐镜调用，也不要把脚本生成的提示词放进 `fromPath`。
   - 每镜 `continuity`、`entrance`、`production`（`cost/flags/note`）；不预生成首尾帧，计划里的 `frames` 由 `plan-build` 从项目快照的自动截取帧写入；
   - 画面里出现角色名就必须同时绑定 `castId`（`state.start`、`actions`、`direction.actions`、`dialogue.castId` 或 `video.references`）；只写名字不绑角色，视频不会带该角色的参考图；
   - 有台词的镜头写 `dialogue[].startMs`（相对镜头开头的毫秒），让后配合成能对齐开口。
   一次只补一小块；要删多余角色或图像需求时用 `remove`（`cast`、`imageNeeds`、`shots`、`scenes`、`episodes`），不要用空提示词绕过校验。
   新角色第一次入画要有入口动作或 `entrance:true`，不能凭空出现。

`plan-patch` 参数：`planPath` 可省略；补丁字段可直接放顶层，也可放 `patch`。支持 `story`、`cast`、`imageNeeds`、`episodes/scenes/shots` 与 `remove`；只修改已有条目，新建场次/镜头要先在项目里建立并重跑 `plan-build`。空补丁会返回 `usage` 示例，不需要读脚本源码猜参数。

6. 先运行 `stage-project`（`write:true`）重算同场起态继承并核对镜头表，再运行 `plan-lint`；一次读完所有 `errors`，按镜头/角色分组批量修；同一校验连续两轮没有减少错误就停止并汇报。有舞台时缺 `stage/camera/state`、越轴无 `reason`、地标左右翻转、起态或道具状态断链、轴线侧与坐标不符、互动画外、坐标越界都会报 error；`plan-patch` 若返回 `ok:false` 与 `conflicts`，说明补丁触及的场次有硬冲突，计划未改动，按 conflicts 修正补丁后重提，不要绕过。
7. 先 `script-compose` 生成整体剧本并跑 `script-regress`（prepare → 逐单元 mapping → verify `gate=pass`；丢关键剧情、对白改写无说明或单元遗漏回 `plan-patch` 补镜/改字段后重验，规则见 `references/prompts/剧本回归.md`）；只有回归通过后才进入提示词：
   - **先确认项目制作配置与文档规范**：用 `media_route_list kind=video` 查看项目视频通道与 `project` 块（`ready`、`issues`、推导后的 `videoPromptProfile`、`videoAudioMode`）；项目通道在制片工作台顶栏通道菜单统一选择，视频通道必须是具体可用通道，格式由通道自动推导（FreeVideo 用 `freevideo-h3`，其他用 `generic`，不要用 `project_update` 设置 `videoPromptProfile`）；与模块 5 确认声音模式 `videoAudioMode`（`native` / `post`，仅通道 `nativeAudio=true` 时可选 `native`，否则固定 `post`，需要时用 `project_update` 设置）。配置不完整或未选视频通道时先如实报告并请用户在制片工作台顶栏通道菜单中选择（确需修正时可用 `project_update` 传 `videoRouteId`），然后 `project_export` + `plan-build` 把 `promptProfile`/`audioMode` 写入计划。项目 `positivePrompt` / 计划 `video.prompt` 从此就是业务提示词文档（`# 画面` / `# 环境声` / `# 配乐` + 语义标签）：`freevideo-h3` 正文写英文，generic 按目标通道语言写；不再另写中文母稿或阶段 8 翻译，提交时由唯一标签适配器确定性生成模型终稿（模型段名、编号标签、图例、台词块、时间与无声声明），不改写正文。改写视频通道或声音模式后旧提示词与审读记录失效，必须整镜重写并重审。
   - **按场小批手写业务提示词**：一次只 `shot-brief sceneKey=<场次>` 取本场事实包（含 `promptProfile`/`audioMode`、全片 `plan.style`、场次 `look/grade` 上下文、`shot.spatial.camera` 与 `shot.spatial.prop.*` 必填空间锚点，以及 `[必写标签]` 参考绑定；必填项只含本镜核心变化与锚点，场次常量与参考按 `rule` 只作上下文；业务标签为 `[[场景:场景ID|场景名]]`/`[[人物:角色ID|角色名]]`/`[[道具:道具ID|道具名]]`/`[[台词:台词ID|说话人]]`），逐镜通读后一次写成完整业务文档写入 `video.prompt`，按 `coverage`（直接引用正文里的原句）跑 `prompt-audit` 必须无 error；`prompt-audit` 硬查必写业务标签（场景/入画人物/道具/native 台词）是否齐全、有无失效实体或未绑定参考，并用同一适配器验证生成终稿的格式、声音方式与无声声明；有舞台时查中英文正文左右/轴线侧冲突与未登记地标道具；另查禁词、可读文字、台词泄漏、字段标签与清单、空泛参考堆砌、同镜重复句、跨镜开头与片段雷同。业务提示词与 `coverage` 只能逐镜手写，禁止用脚本、模板或生成器拼装；脚本只做校验，不得产出文案或翻译。
   - **独立审读与写回**：每场 `prompt-audit` 全绿后用 `agent_delegate` 做独立审读（只给业务提示词可读文本与镜头目的，不给 `coverage` 与写作规范；查模板化、开头雷同、不可拍与空泛表达），有问题先重写再审，通过后用 `prompt-audit mode=review` 传 `reviews:{shotKey:{passed:true}}` 登记（`prompt-audit` 会把 `promptHash/dialogueHash/profile/audioMode/auditOk/reviewed` 写入 `reports/prompt-gate.json`），再写回进入下一场。场次背景与本镜实际画面冲突时按本镜事实统一口径，台词、镜头目的、调度备注、备注、情绪只留在计划里（native 在生效处写 `[[台词:台词ID|说话人]]`，模型台词块与时间声明由适配器生成；画面散文不复述台词），空镜必须写「画面中没有人物，不设朝向、视线与互动」，负向约束写进 `negatives`。
8. 然后把计划交给模块 3 诊断；诊断通过后 `script-audit verify:true` 达到 `gate=ready` 再写回项目，逐镜更新：
   - 标题、时长、镜头提示词（对应项目的 `positivePrompt` 字段，传 `video.prompt` 完整全文，不缩写成一句动作）、`dialogue`；`direction` 只写转场；结构字段留在计划，`positivePrompt` 接收你写好的完整终稿；
   - 绑定 `refs`：把 `video.references`、动作与 `state.start` 里的角色写成 `kind=cast` 的引用；只写提示词不写 refs，项目不会带该角色参考图；
   - 改过舞台、机位、状态、行动或台词后，重跑 `stage-project` → `plan-lint` → `script-compose` → `script-regress` → `shot-brief`，再整镜重写受影响镜头提示词并重跑 `prompt-audit`，不做局部拼接。
9. 用 `run-state` 写 `stage=plan-written`；脚本会复跑计划校验、回归报告与逐镜提示词门禁，未过按返回的缺项补齐再写。

## 完成条件

- 完整剧本输入时，Scene→Beat 工作单已拆到镜头，事实链、关系变化与潜文本证据都有落点；
- `stage-project` 已重算继承且 `plan-lint` 无 error；
- 每场有 `directing/tone/tempo/look/space/wardrobe/stage` 与节拍契约，镜头继承场次契约；有舞台时每镜有 `camera/state`（含 `state.props`），越轴有 `reason`、地标不翻转、互动不在画外、起态与道具状态不断链；
- 每镜时长按台词量、动作与节拍分配，不是整场平均；
- 每镜有 `video.prompt`、`production.cost/flags` 与明确的 `continuity`；多人物或对话镜有 `blocking/facing/eyeline`；不预生成首尾帧，自动截取帧路径由 `plan-build` 写入 `frames`；
- 有台词的镜头尽量有 `startMs`；
- 台词 id 全局唯一；
- `script-regress` verify `gate=pass`：每个原文单元都有去向，关键剧情不丢，对白逐字匹配或已写 `dialogueNote`；
- 项目视频通道已选定且配置就绪，提示词格式由视频通道推导，项目 `videoAudioMode` 已设置，计划 `promptProfile`/`audioMode` 与项目一致；
- 按场 `shot-brief` 后逐镜手写的终稿已通过 `prompt-audit`（无 error、格式/台词/声音模式合规、无空间方位冲突、无反模板/脚本拼装告警）与 `agent_delegate` 独立审读（无模板化、开头雷同、不可拍与空泛表达），审读结果已用 `prompt-audit mode=review` 写入 `reports/prompt-gate.json`，未用脚本生成终稿或 `coverage`；
- 诊断 `gate=ready` 后才写回，项目镜头剧本能看到全部台词与调度。
