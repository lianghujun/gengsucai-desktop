---
name: production-pipeline
description: 从项目剧本到成片：五关、剧本拆解、对白审稿、场次节奏与镜头时长、计划与写回、诊断改稿、空间调度、角色一致性、定妆与道具场景、灯光、视频优先与首尾帧自动截取、角色声音与口型、声音提示单、参考图、视频、剪辑与入出点、配音口型、字幕计时、混音与响度、交付检查。通用流程，不绑定剧情。
metadata:
  displayName: 制片流水线
  version: "4.6"
---

# 制片流水线

把当前项目从故事核推到成片；剧本、分镜、角色一致性、逐镜审阅与素材包检查都在本技能内。

## 本技能提供

- 脚本 17 个，见 `scripts/manifest.json`：进度 `run-state`；计划 `plan-build`、`plan-view`、`plan-patch`、`stage-project`、`plan-lint`、`story-lint`、`continuity-lint`、`pipeline-audit`；节奏 `shot-plan`；剧本 `script-compose`、`script-audit`；声音 `tts-lines`；生成 `image-jobs`、`video-jobs`；回收与拼片 `frame-extract`、`assemble`。生成审查用应用工具 `review_generate`，没有再包脚本。正常首尾帧由结果登记自动截取，`frame-extract` 只做人工复查/回收。
- 做法 `references/modules/` 00–09；提示词 `references/prompts/`；故事方法 `references/methods/`；赛道 `references/genres/`；检查表 `references/checklist-story.md` 与 `references/checklists/`；约束 `references/constraints.md`；场次空间 `references/场次舞台与镜头表.md`（舞台/机位/状态规范，脚本按阶段接入）；流程图 `references/flow.md`；模板 `assets/templates/`。

写法：反引号英文小写 id 指本技能脚本或文件；点名内置工具写注册名（如 `skill_run_script`），技能名与工具名分开，不自造黑话。脚本用 `skill_run_script`：`skill` 填 `制片流水线` 或 `production-pipeline`，`script` 填 manifest id，`args` 传参数。

生成不绑服务：图片、视频、语音只走 `media_generate`，通道由选择器决定；选声、造声与音色参考走技能 `角色声音`，档案与效果链走技能 `人声音效` 的 `voice-list`、`voice-model`、`voice-effects`；服务不可用就换通道，产物契约不变。

## 硬规则

1. 只有成批/整库删除素材、删除项目先问用户；其余生成、剪辑、混音与渲染自行执行。
2. 先过五关再写分镜；`story-lint` 无 error 才写回或生成。
3. 每场先写 `tone/tempo/look/space/wardrobe/entry/exit/transition`；镜头继承场次契约；新场首镜先交代空间。`look` 先保证曝光与可读，默认不用低照度、死黑、冷绿或恐怖光。
4. 先节拍后镜头，时长按内容（详见 `references/methods/07-shot-duration.md`）：有配音以合并 WAV + 0.3s 为真值；未配音按角色实测语速算台词段，运镜/信息停留/渐变写清秒数，取时间区间并集；不设 3/4 秒下限，不按整秒向上取整；不足就补节拍或缩短目标，不拉长。连续对白优先同镜，切点放攻守转换、反应、动作或插入，不按句号正反打。完整剧本先按模块 1 出 Scene→Beat 工作单；事实保真优先于关系清晰，关系清晰优先于潜文本修辞，只写可见可听。
5. 诊断只开单，编剧才改稿；`script-audit verify:true` 的 `gate=ready` 且 `scriptHash` 一致才写回、出图、配音或出视频；`accepted/pending` 阻断，`rejected` 写理由。
6. 同场先定主轴线与左右关系；有场次舞台时写 `stage`（角色/地标坐标、轴线、主光、场景层），每镜写 `camera`（机位坐标、朝向、高度、俯仰、轴线侧）与 `state`（首末帧全量）；一镜一机位，越轴必须新增镜头行并写 `reason`；同场起态由上一镜终态自动继承；`plan-patch` 触及的场次出现越轴无 reason、互动不可见或坐标越界时拒绝写入并返回 conflicts，`plan-lint` 对其余缺口告警。`blocking/facing/eyeline/interaction` 仍写表演，机位类事实由镜头表投影，写提示词时据此自然写入；新角色必须从 `space.entrances` 进画，不能凭空出现。
7. 角色身份单一来源：`appearance` 固定脸型/五官、发型、体型、内外层服装、配饰与标志物；跨镜逐字沿用；变装走 `continuity` 记录并补参考图。
8. 计划由项目动态推导；台词逐字保留；计划里的 `voiceSpec` 可带 gender/age/effect/accent 选声要求，定稿编进六层 `prompt`（项目角色只存 `prompt`），绑定用音色参考音频与通道档案；说话角色在阶段 5 定稿时就写进项目角色，模块 6 只查前置，缺则退回阶段 5 补，不代写，与 native/post 无关。
9. 整条产线只选一种声音模式：`native`（台词进提示词 + 音色参考，不叠台词轨；无台词镜只禁对白、保留环境声，不按静默去音轨）或 `post`（无声视频后配合成；无台词镜按静默禁人声并在落盘去原生音轨）；不逐镜混用。
10. 后配每句尽量写 `startMs`；`tts-lines` 补静音，字幕按同一起点与每句音频时长计时（脚本路径 `assemble` 用 `lineAudio`）；之后调开口时机或按 WAV 加长镜头统一用 `shot_retime`，一次同步合并轨、时长、台词轨与计划；原生带声在提示词写开口时机。成片前核对第一次可见张嘴与第一句出声。
11. 镜头必须可拍：谁在哪、做什么、观众怎么看到、信息靠什么载体；写 `production.cost/flags`，高成本要有叙事理由，否则拆镜或简化。
12. 不伪造 ID、路径或成功状态；同类失败第 2 次不得原样重试；每批更新 `run-state`，续跑只补缺项。
13. 资产落点：角色/道具/场景图复制为项目参考；镜头结果只登记项目，不经素材库；视频结果的 `firstRel/lastRel` 由 `shot_result_add` 自动截取并写回，剪辑工作台直接复用；成片与 SRT 由渲染入口写项目 `renders/`（脚本 `assemble` 写工作区 `outPath`）；计划留工作区。
14. 视频逐镜串行生成：一次只提交一镜，等结果回注并 `shot_result_add` 登记、自动截取首尾帧后再提交下一镜，禁止同一回合批量提交多镜。范围以用户本轮要求为准：只要求某镜或重新生成某镜时，完成该镜的提交、结果回注、登记、自动截取首尾帧与生成审查即止，不自动提交下一镜，也不把后续镜头写进 `turn_schedule`；只有用户要求继续、整段逐镜推进或目标模式时才进入下一镜。每镜提交前重新 `project_export` + `plan-build` 刷新上一镜自动截取的尾帧，再运行 `video-jobs`（可传 `shotKeys` 只算本镜）。逐镜直出视频，不预生成首尾帧图；提交传 `video-jobs` 的整份 `args`（含 `media` 场景/角色参考），不要只传 `shotId` 靠应用补图；FreeVideo 提示词的三段正文必须用英文，中文只放 `<d>[Chinese] 台词</d>` 与可见文字，不要把中文正文直接提交给 H3。每镜视频必须带场景定场图与出场角色四视图；`chain` 有上一镜尾帧时优先用它作本镜首帧（只有通道 `referenceAudioWithFrames=false` 且带音色参考时改作参考图，`true` 时可同时带音色参考与首帧），`match` 用上一镜尾帧作连续性参考，`cut` 只用于换景/换装/时间跳跃/跨场；缺参考图或四视图不齐时阻断，不降级为纯文本或只带人物。
15. 未写 `continuity` 时，场次首镜/跨场按 `cut`，同场后续默认 `match`；连续动作 `chain` 接上一镜自动截取的 `last`；同场 `match` 不重复生成首帧；不允许为了续镜把上一镜尾帧静默当成新场面的一部分。
16. 旁白/心理默认阻断：先落到动作、表情、视线、道具或对方反应；没有 `shot.narration` 却写旁白/心声，写回前按本规范视为阻断并改掉；确需画外音补 `narration {type,source,carrier}` 并诊断确认。
17. 术语只用 `references/methods/06-script-breakdown.md` 的定义；禁自造“氛围感、张力、高级感、电影感、情绪到位、节奏感”；说不清就改成可见/可听证据或具体参数。
18. 镜头提示词由你根据场次与本镜全部相关项一次性写成完整自然语言画面，不按字段逐行拼接，也不套固定模板：先通读要拍什么、画面里实际有谁、空间轴线、光线、服装、起手/动作/落点、负向与空镜约束、上一镜尾帧承接与台词（台词不进画面散文），统一口径后整体落笔，确保不自相矛盾；角色名做主语（不写他她它），运镜写跟谁、视线写谁的视线、互动写谁和谁；镜头目的/调度备注/备注不进提示词；屏幕文件只拍不可读形态。写法与自检见 `references/prompts/剧本提示词规范.md`。字段用 `plan-patch` 补，字段改动后整体重写受影响镜头提示词；写下一镜前先看上一镜尾帧，承接空间、光线、服装与仍在场的人；`plan-lint` 必须无 error；写回用 `outline_shot_update` 的 `shots` 或 `fromPath` 一次批量提交。
19. 成片先剪后拼：每镜写清入出点与转场并批量保存装配（`edit_update`，转场同步 `direction.transition`），全时长硬切直接拼不算完成；主轨镜头之间不留空档，场间靠转场或硬切衔接；切点落在台词收声/动作落点之后，不切动作中途；长镜剪不动就回拆镜重生成，同一 take 内确有多个节拍才用 `segments` 拆段。原生同期对白可用就标 `audio:"native"` 用同期声，不拿后配音盖口型。字幕与配音按 `dialogue.startMs` 与每句音频时长对齐，分段用 `subtitleTiming`，不按镜头时长均分；有环境声/音乐就上时间线并做响度归一，混音时长与装配总长对账；片头尾卡与标题走叠加层，不烧进单镜。详见技能 `成片剪辑` 的 `references/剪辑与字幕.md` 与技能 `混音策略`。

阈值与默认值以 `references/constraints.md` 的「口径」为准；完整约束与流程图见该文件与 `references/flow.md`。

## 技能矩阵

| 阶段 | 做什么 | 产物 | 文件/脚本 |
| --- | --- | --- | --- |
| 0 | 故事核、集纲、场价值、镜头语法、人味 | 五关字段 | 模块 0、methods、genres、编剧、checklist-story |
| 1 | 完整剧本→场次/Beat→事实/关系/潜文本→镜头 | Beat 工作单 | 模块 1、methods/06、剧本拆解 |
| 2 | 场次契约→节奏与时长→集/场/镜→写回 | production.json | 模块 2、制片、shot-plan、stage-project |
| 3 | 合成剧本、诊断、改稿、对白去 AI 味 | script、reports | 模块 3、诊断、编剧、dialogue-human |
| 4 | 身份/服装/空间/语言/灯光/声音计划 | appearance/voice/voiceSpec/space/wardrobe/look/sound | 模块 4、灯光氛围、continuity-lint |
| 5 | 声音模式、选声/造声、台词与背景音、口型 | voice-map.json、项目角色 voiceSpec 与音色参考、音轨 | 模块 5、技能 角色声音、声音设计、tts-lines |
| 6 | 角色/道具/场景出图并复制为参考；声音资产只作前置门禁 | 四视图、道具、场景图 | 模块 6、技能 项目资产出图、image-jobs |
| 7 | 视频优先连续性：`chain` 接上一镜尾帧，`match` 作参考，`cut` 只用于换景/换装/时间跳跃/跨场；视频结果自动截取首尾帧 | firstRel/lastRel（自动） | 模块 7、首尾帧、video-jobs |
| 8 | 逐镜直出视频、强制场景与角色参考、台词时机、登记结果并自动抽帧、生成审查 | MP4、镜头结果、firstRel/lastRel、生成审查记录 | 模块 8、镜头视频、video-jobs、review_generate |
| 9 | 剪辑选条与入出点、转场、配音与口型、字幕计时、环境声/音乐与响度归一、预览复核、交付 | 装配文档、成片、SRT、素材包 | 模块 9、技能 成片剪辑、技能 混音策略、质检、edit_*、timeline_*、shot_retime、tts-lines、assemble |

按阶段只读一个模块，不一次读完。

## 顺序

1 写五关（0）→ 2 有完整剧本先拆解（1）→ 3 场次契约与分镜：`plan-build` 骨架、`plan-patch` 补场次 `stage` 与镜头 `camera/state`、`shot-plan` 核时长、`plan-lint` 必绿（2）；改过舞台后用 `stage-project` 重算起态继承并看镜头表，再整体改写受影响镜头提示词 → 4 `script-compose` + `script-audit`，改稿复核到 ready（3）→ 5 定声音模式，加载技能 `角色声音` 选声或造声并写入项目角色 voiceSpec 与参考音，写 voice-map 与 startMs（4/5）→ 6 加载技能 `项目资产出图`：运行 `image-jobs` 出四视图与场景图并复制参考，四视图齐且每场定场图齐才进视频（4/6）→ 7 `video-jobs` 按 `chain/match/cut` 定起始帧：`chain` 用上一镜自动截取的尾帧作本镜首帧，`match` 用上一镜尾帧作参考，`cut` 只用于换景/换装/时间跳跃/跨场；每镜强制带场景与角色参考，缺图阻断（7）；阶段 6 只查前置，缺 voiceSpec 或参考音退回阶段 5，不在 6 代写，与声音模式无关 → 8 逐镜提交视频，完成后 `shot_result_add` 登记并自动截取首尾帧，写回 `firstRel/lastRel`；用 `review_generate` 做生成审查：有镜内剪辑点、黑场或画面与要求冲突就判废，先改机位/状态/提示词再重生成，不盲目重试原视频（8）→ 9 加载技能 `成片剪辑`：`edit_get` 读装配，逐镜定入出点与转场并 `edit_update` 批量写回（`edit_validate` 清零 error），字幕、叠加层与预览渲染按它执行；按台词时点核对配音与口型，偏差用 `shot_retime` 修正；加载技能 `混音策略` 铺环境声/音乐并 `timeline_master_set` 归一、`timeline_mixdown` 与装配对账；审片与交付仍在制片流水线；成片工作台不可用时才用 `assemble`（5/9）。每阶段更新 `run-state`，阶段间用 `pipeline-audit` 看缺口。阶段 7–8 逐镜执行：每登记一镜并自动抽帧后，重跑 `project_export` + `plan-build` 刷新尾帧，再对下一镜跑 `video-jobs`；`video-jobs` 传当前通道的 `referenceAudioWithFrames`，由脚本自动选接尾帧或新开镜头。

## 纪律

- 每阶段只读一个模块；诊断缺口用 `plan-view`，空间编排用 `stage-project`（返回镜头表并重算起态继承），单镜提示词/台词/引用/帧用 `project_get shotIds`，场景契约与五关用 `plan_get`；`production.json` 只给脚本读写，不写一次性 node 脚本翻文件；脚本入参与返回用 `skill_scripts` 查，不读 `.mjs` 源码猜参数。
- 后期只用装配与时间线工具落地：`edit_get` / `edit_update` / `edit_shot_split` / `edit_validate` / `edit_render` / `edit_undo` / `edit_redo`、`edit_overlay_*`、`frame_grab`、`timeline_*`、`shot_retime`；不写一次性脚本改装配，不在汇报里口头承诺剪辑、字幕或口型已对齐。
- 模块只做本层：进层先查前置，缺哪层退回哪层补，不在当前模块代写；本层产出写完再进下一层。技能是所属阶段的做法，模块只定边界与门禁，不重复技能细节。
- 先冻计划再生成；`plan-patch` 批量补；结构不对用 `remove`，不绕校验。
- 校验失败先读全部 errors 分组修；两轮无减少就停并汇报。
- 每阶段最多规划一次，随后执行脚本或生成；不用大段正文重复计划。
- 无通道能完成该阶段时在入口停并说明缺哪类能力；通道可换，契约不变。
- 生成/写回按阶段成批；每批更新 `run-state`，续跑只补缺。
- 规则只写流程与契约，不写死角色/镜头/场次/剧情；了解/梳理时读完即停，明确执行才进阶段。
- `image-jobs`、`video-jobs`、`assemble` 会复跑阶段校验，未过门失败不能绕；校验不改进度，完成项由你写入 `run-state`。
- `run-state` 可直接传 `stage/done/notes`；空更新报错。
- 生成图只用于角色四视图、场景定场图与道具；不为镜头预生成首帧/尾帧。需要看视频首尾时直接看视频结果或 `frame-extract` 人工抽取，正常流程由 `shot_result_add` 自动截取。
- 视频和长任务提交后不轮询；等后台结果回注后立即登记并做本轮收尾，同一时刻只保留一镜在生成；用户要求继续下一镜或整段推进时再进下一镜。
- 视频登记后跑应用工具 `review_generate`：判废镜（镜内剪辑点、黑场、画面与要求冲突、可读文字）先改 `camera/state` 与提示词再重生成，不盲目重试；没有视觉模型时只跑本地检查并在汇报里标注，不阻塞。

## 前置

- 先预检技能、MCP、平台与斜杠命令，记下每阶段通道；连不上就换，整类缺失就阻断该阶段。
- 读 `media_route_list kind=video`：`capabilities.nativeAudio=true` 的通道可原生带声，`referenceAudioWithFrames` 表示音色参考能否与首尾帧同用（`false` 如百炼 HappyWan 不可同用，`true` 如 FreeVideo 可同用）；据此定 `audioMode` 写入 voice-map，不再用平台名单判断。
- 先出角色四视图、场景定场图与道具，再逐镜出视频；不为镜头预生成首帧/尾帧。每镜视频必须带场景与出场角色四视图，四视图不齐直接阻断；视频结果登记时自动截取首尾帧；新视频结果自动设为剪辑工作台当前 take，切换 take 保存后按新 take 重抽首尾帧。
- 图片只按角色/场景/道具串行；视频按镜头严格串行：提交一镜后转后台，等结果回注并登记抽帧后再提交下一镜，不批量排队。
- 语音任选可用通道：选声与造声用技能 `角色声音`，查本机档案、模型与调效果用技能 `人声音效`，再 `tts-lines` 合成或合并；否则用其它语音能力生成后合并。原生带声不跑台词合成，只锁一条参考音频；通道先试一条，失败记录，不逐镜换。
- 项目已存在且画幅/分辨率已定，未定先问；按 projectType 只读一个赛道文件。

## 资源

`references/flow.md` 流程图；`references/constraints.md` 约束；`references/methods/` 五关与拆解；`references/genres/` 赛道；`references/checklist-story.md` 与 `references/checklists/` 检查表；`references/prompts/` 阶段提示词；`references/场次舞台与镜头表.md` 场次空间规范；`scripts/manifest.json` 脚本；`assets/templates/` 模板。
