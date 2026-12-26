# 视频制作流水线流程图与操作

下面两张图用日常说法说明：第一张从剧本到成片，第二张一个镜头怎样提交给视频模型。图后按阶段列出 Agent 实际使用的工具、字段、路径和校验规则。所有阶段顺序、子技能调用与验收门禁只在本技能声明；子技能可单独调用，不感知本流水线。

## 从剧本到成片

```mermaid
flowchart TD
  A["准备本次原稿与范围<br/>小说章节、叙述体原稿、剧本或分场大纲均可；确认本次起止、目标篇幅与必须保留事实"] --> B["确认项目制作配置与已有设定<br/>用 media_route_list 看视频通道与提示词格式；视频通道必须支持原生带声<br/>查项目已有角色、场次、参考图和音色；缺的角色先补"]
  B --> C["通读原稿，做导演方案（技能：故事改编与分镜 prompts/导演方案.md）<br/>先写原稿地图：事件因果、叙事视角、观众/角色信息差、不确定点<br/>项目选了媒体赛道时由同一技能先产出赛道简报，再写改编决定表：必保/外化/压缩或舍弃/留待后续，每项标原文依据；未经授权不改事实/动机/对白/结局/揭示时机<br/>逐场写目标与阻碍、处境变化、空间/道具/声音、节拍表、镜头链草案；存 out/导演方案.md"]
  C --> D["拆场次与镜头（技能：故事改编与分镜）<br/>按已确认导演方案的节拍和镜头链拆：每镜写清镜前→镜后状态、新信息/变化、景别机位、镜头运动、台词边界、切镜理由与承接<br/>单镜 5–20 秒；一句完整台词、一轮连续对话尽量同镜演完，禁止在逗号/半句拆到两镜；整集按 15–36 镜、75–180 秒预算调整，不为凑时长切碎戏"]
  D --> E["建场写镜（SQLite 规划草稿）<br/>先建场：synopsis 写剧情梗概，environment 写定场图环境画面（两者不混写）<br/>多镜按 key 分批 plan_draft_save，plan_preview 一次预演后 plan_apply 落地；少量镜头可用 outline_apply/outline_shot_update；不写工作区 JSON"]
  E --> F["准备参考图（技能：图片生成）<br/>每个出镜角色至少一张可用参考（主要角色建议 head + front）；每个地点一张无人空镜（依据 environment）；需要特写的道具一张白底设定图<br/>场景定场图只写地点/时间/光/空间陈设，不写人物动作或剧情；出图后复制进项目并绑定"]
  F --> G["准备角色音色（技能：角色音色）<br/>每个单人说话角色用六层造声提示词 + cast_voice_generate（VoiceBox 临时档案合成后即删，不留记录）准备 8–12 秒干净单人音色参考（前 6 秒至少 4 秒连续说话），或复用个体/已有参考并 cast_voice_set 写入角色；群像/群声角色不需要参考音色<br/>音色参考只用于视频生成时绑定角色音色，不进入成片，不当后期台词轨"]
  G --> H["写镜头业务提示词（视频制作流水线；模板 prompts/镜头提示词.md）<br/>以导演方案 + 分镜链为依据逐镜写三段业务提示词；FreeVideo 用英文正文，generic 用项目主要语言<br/>台词按原稿逐字写；场景/人物/道具/台词只用应用语义标签；不手写模型终稿语法<br/>需要视觉锚点/连戏/灯光加载美术设定；需要声音意图加载声音设计"]
  H --> I["通读诊断与一次机械预检<br/>加载剧本诊断，通读原稿、导演方案、分镜与提示词：场次价值、人物意图、是否拆句、切镜有无新信息、连续性、提示词是否只是模板；只改指出的具体问题<br/>写回前用 plan_preview / outline_shot_update dryRun 一次机械预检：标签、说话人、原稿逐字与顺序、参考缺口、台词密度"]
  I --> J["按承接链生成视频（视频制作流水线）<br/>media_generate kind=video shotId=…，不传 prompt/参考/音色，自动带场景定场图、出场角色参考、说话人音色和同场承接尾帧<br/>首次提交或刚改过提示词/参考/承接时可 dryRun=true 核对终稿与参考编号；chain/match 等上一镜就绪，cut 独立可并行"]
  J --> K["程序适配为模型终稿<br/>把语义标签换成参考图与主体编号，把台词标签展开为带说话人与音色的原文；参考编号计入首尾帧<br/>FreeVideo 参考生成整理为固定六段并校验段名、顺序、空行、英文正文与台词块；不合格直接拒绝，不静默修补"]
  K --> L["等待生成结果<br/>视频进入后台任务，等回传；用 shot_progress 看 stage/blockers/next 与 readyToGenerate；chain/match 等上一镜就绪，cut 独立可并行"]
  L --> M["登记结果并审片<br/>shot_result_add 存进项目、自动截取首尾帧并同步原生声音轨；review_generate 审片（含音轨/音量检查与采用结果覆盖）；shot_progress 给出 stage/blockers/next"]
  M --> N{"还有下一镜？"}
  N -->|"有，承接条件已满足"| J
  N -->|"没有"| O["剪成成片（技能：成片剪辑；需要声音计划/混音时加载声音设计、混音策略）<br/>选条、入出点、转场、分段、字幕、叠加层、预览与审片；问题镜头局部重渲染<br/>成片台词只用视频原生声，不补配台词轨；环境声、音乐、音效、录音可铺时间线并混音导出"]
  O --> P{"预览与审片通过？"}
  P -->|"否"| O
  P -->|"是"| Q["最终验收与导出（按需加载审片与验收、混音策略）<br/>导出终版 MP4 与 SRT；可加封面与项目素材包；交付只写真实存在文件与仍保留问题"]
```

## 一个镜头怎样提交给视频模型

```mermaid
flowchart TD
  A["镜头上已写好的内容<br/>提示词正文、台词、时长、continuity"] --> B["从提示词标签解析素材<br/>场景/人物/道具标签对应参考图与角色；台词标签对应说话人和音色"]
  B --> C["补齐本镜参考图<br/>本镜引用与出场角色参考；视频强制带场景定场图与可用角色参考，缺任意一项拒绝"]
  C --> D["带上说话人音色参考<br/>按台词说话人自动带角色音色（群像/群声角色不带）；提示词只写台词标签，不手写音频标签"]
  D --> E["判断是否接上一镜<br/>显式首尾帧/参考优先；否则按 continuity：chain 取上一镜尾帧作首帧，match 作参考图，cut/场首/缺尾帧不接并说明<br/>chain 最多连一跳，第二跳起降为参考图；带音色且通道不能同时收首帧和音色时首帧降为参考图"]
  E --> F["生成通道终稿<br/>FreeVideo 参考生成：subject_definitions / summary / retention_analysis / detailed_description / overall_soundscape / non_diegetic_music 六段<br/>参考图与音色写作 Subject N / Audio N，台词展开为带说话人的 d 标签原文；正文原样保留，不翻译、不改写、不追加固定负向或静音声明"]
  F --> G{"终稿格式校验通过？<br/>按当前 profile 核对字段与标签；只有 FreeVideo 终稿核对其段名、顺序、空行、英文正文与编号"}
  G -->|"否"| H["拒绝提交并说明具体问题<br/>不自动修补，不偷偷换通道"]
  G -->|"是"| I["提交视频生成<br/>用项目选定视频通道，进入后台任务并返回任务号"]
  I --> J["结果回来并登记<br/>复制进项目 results/，自动截取首尾帧，同步成片装配与原生声音轨，durationMs 按实际时长更新"]
  J --> K{"本镜审片通过？"}
  K -->|"否"| L["只改本镜提示词或时长后重试<br/>同一镜最多重试 2 次；不改原文台词，不删对话另一方"]
  L --> I
  K -->|"是"| M["进入下一镜或成片剪辑"]
```

## 名词解释

| 名称 | 是什么 | 说明 |
| --- | --- | --- |
| 工具（tool） | 宿主实现、供 Agent 调用的动作函数 | 如 `cast_add`、`media_generate`；不是技能，也不是数据库表 |
| 技能（skill） | 写给 Agent 看的操作说明 | 如 `视频制作流水线`、`故事改编与分镜`、`角色音色`、`成片剪辑` |
| `voiceSpec` | 项目角色记录里的音色描述对象 | 当前写 `prompt`：六层造声提示词（身份、音色、说话习惯、语言规范、起止控制、情绪基调）；不是表，不是技能 |
| `positivePrompt` | 镜头记录里保存的业务提示词正文 | 固定三段 + 语义标签，由 Agent 通读导演方案后整体写成 |
| `dialogue` | 镜头台词列表 | 每句唯一 `id`、说话人 `castId`、原文 `text`；可选 `overlap` |
| 引用标签 | 写在提示词里的业务引用 | `[[场景:scene:<场节点id>|<名>]]`、`[[人物:<角色id>|<名>]]`、`[[道具:<道具id>|<名>]]`、`[[台词:<台词id>|<说话人>]]`；不是模型语法 |
| 导演方案 | 工作区 Markdown 创作底稿 | 每场导演阐述、人物目标与潜台词、空间/道具/声音、节拍表、镜头链草案；不写 JSON，是分镜与提示词的依据 |
| 故事改编与分镜 | 子技能 `story-design` | 按任务完成故事核/集纲、原稿事实与视角分析、改编决定、导演方案、镜头语法、单镜 5–20 秒与项目场次/镜头写回；编剧与导演阶段在同一技能内分开执行 |
| 剧本诊断 | 子技能 `script-diagnosis` | 通读诊断、对白建议与分镜回归；只读，不改稿与项目数据 |
| 图片生成 | 子技能 `image-generation` | 素材图、项目角色参考（单人四视图或群像单张）、道具与地点定场图 |
| 角色音色 | 子技能 `voice-casting` | 选声/造声、六层 `voiceSpec` 与 8–12 秒音色参考（临时档案合成后即删） |
| 人声音效 | 子技能 `voice-effects` | 本机声音台已有档案、模型与人声音效链 |
| 美术设定 | 子技能 `art-design` | 视觉锚点、连戏、场次灯光氛围；不出图、不写声音 |
| 声音设计 | 子技能 `sound-design` | 场次声音意图、声音计划/提示单与音频提示词 |
| 成片剪辑 | 子技能 `film-edit` | 选条、入出点、转场、字幕、叠加层、预览与渲染 |
| 混音策略 | 子技能 `audio-mix` | 成片声音时间线排版、电平、归一与混音导出 |
| 审片与验收 | 子技能 `review-acceptance` | 逐镜检查、素材包检查与成片验收，只给证据与结论 |

## 精确操作与规则（给 Agent）

### 1. 项目、剧本与场次

- 项目配置：用 `media_route_list` 看图片、视频、语音通道能力（`nativeAudio`、`referenceAudio`、`referenceAudioWithFrames`、`keyframes`、`continuation` 等）与项目制作配置（`chatModelId`、`imageRouteId`、`videoRouteId`、`audioRouteId`、`videoPromptProfile`、`ready`、`issues`）。视频通道必须具体可用且支持原生带声；`state=loadable` 可直接生成（自动加载），只有 `broken` 才请用户在制片工作台顶栏通道菜单处理；`videoPromptProfile` 由通道自动推导（FreeVideo 为 `freevideo-h3`，其他为 `generic`），不手传；`videoAudioMode` 不能传。切换视频通道且已有提示词/审读记录时先确认，旧审读记录失效需重新审读。只支持视频原生声，不静音、不去原生音轨。
- 读剧本：先看工作区 `in/` 是否有本轮原稿（`workspace_list` / `workspace_read`），或 `project_get sections=["sourceScript"]` 取原稿全文；原稿文件可用 `project_update` 的 `sourceScriptPath` 存入项目。`sections` 可选 `outline`、`synopsis`、`sourceScript`、`shots`、`script`、`cast`、`readiness`、`beats`；传 `sections` 后只回 `project/counts` 与所选段。必须通读原文理解戏，不靠引号清单、关键词或正则提取；原稿是小说/叙述体或超预算时按技能 `故事改编与分镜` 的 `references/剧本拆解.md`「原稿信息分级」取舍，背景议论不硬拍、不编旁白。没有原剧本时才以场次 `synopsis` 为事实与文字基准。
- 调用技能 `故事改编与分镜`：传入本次原稿范围、已有设定、题材/赛道与篇幅预算；故事核、集纲、场价值、赛道简报、原稿地图、改编决定、逐场导演阐述与镜头链按用户任务在同一技能内连续处理。编剧与导演阶段分开记录，未经授权不改事实/动机/对白/结局/揭示时机。导演方案是后续分镜和提示词的唯一创作依据；每场有目标、阻碍、潜台词、处境变化或明确功能与进出点，没有明显变化的场次说明其信息、压力或因果作用；镜头链有镜前/镜后状态与切镜理由；引用台词逐字一致。
- 建场与建镜：`outline_apply kind="scene"` 挂在剧集下拿场节点 id，`synopsis` 写剧情梗概，`environment` 写给定场图的环境画面（地点、时间、光线、空间陈设，不写人物动作与剧情），`sceneState` 写本场跨镜状态表（space 空间、blocking 站位、wardrobe 服装、props 道具、lighting 光线、time 时间）；镜头用 `plan_draft_save` 先按 key 分批写 SQLite 规划草稿，或 `outline_apply kind="shot"` 建镜；镜头没有 `title`，传 `title` 会报错；每建一场会生成对应地点角色 `scene:<场节点id>`，描述取 `environment`。同一镜不重复建。
- 规划草稿与落地：`plan_draft_save` 按 key 分批 upsert 镜头（每项 `{key, sceneId|sceneKey|scene, durationMs, positivePrompt|prompt, dialogue?:[{id?,castId?,text,overlap?}]|dialogueTexts?, beforeState?, afterState?, must?, forbid?}`，可写镜前/镜后状态与必须/禁止项契约；只传要改字段保留原值；`clear:true` 清空）；整集用 `plan_preview` 一次核对 15–36 镜 / 75–180 秒 / 单镜 5–20 秒预算、台词密度与逐字顺序、节拍映射与可外化 evidence 是否出现在草稿提示词中（不写项目、不建节点，不做剧情语义检查）；通过后 `plan_apply` 按 key 一次落地（按 key 复用/新建镜头并写回内容，校验失败回滚新建空镜；场次需已存在；未给 `dialogue` 保留旧台词并在 `dialogueKept` 列出，清空写 `dialogue:[]`；`dialogueTexts` 仅预演用，正式落地写 `dialogue:[{id,castId,text}]`；`dryRun` 的 `mapping` 用 `willCreate`）。也可 `outline_apply` 建镜后用 `outline_shot_update({fromDraft:true, draftKeys:[...]})` 写回。整集不写工作区 JSON，不逐镜反复预检。15–36 镜与 75–180 秒是分镜/草稿阶段预算；采用视频结果后按实际时长更新，成片阶段不再按该预算硬卡。
- 写镜头：`outline_shot_update` 写 `durationMs`、`positivePrompt`、`dialogue`，按需写 `continuity`（`chain`/`match`/`cut`，不写进提示词正文）；不手写 `refs`。计划时长 5–20 秒，按技能 `故事改编与分镜` 的「镜头时长」估算；同一交叠组从第二句起在 `dialogue` 标 `overlap:true`（组首句不标），提示词写明群声交叠。一句完整台词不拆到两镜；超过 20 秒优先长镜或原生续写，确需拆只在完整句界或动作/反应换招处切且下一镜有新视觉内容，不改原文台词。台词改动后整体重写受影响镜头提示词。写回前按需 `dryRun=true` 做一次机械预检：标签 ID、说话人、原稿台词逐字存在与顺序（项目 `sourceScript` 非空时）、`overlap` 格式、参考缺口、台词密度（有台词却未用 `[[台词:台词ID|说话人]]` 引用会告警）；它不判断戏好不好，也不做关键词/语义/语境核对。少量镜头直接内联 `shots`；整集用 `plan_draft_save` 分批暂存后 `outline_shot_update({fromDraft:true, dryRun:true})` 一次性预检并写回（不传 `draftKeys` 取全部草稿）。`durationMs` 是计划节奏，采用视频结果后会被实际时长覆盖，采用后用 `shot_audit` 复查整场节奏与台词密度。
- 台词忠实原剧本：有原稿时按通读判断，只把原文明写、由人物说出口的台词逐字写入，不改写、不压缩、不补编、不自行安排说话人；叙述、手机短信、心理活动不是开口台词；原文未具名的群声/多人台词统一归新建群声角色（处理方法见技能 `故事改编与分镜`）；原文由相邻叙述交代说话人的，通读上下文确认，不因没写在同一行就归群声；每句唯一 `id` 与说话人 `castId`。没有原稿只有 `synopsis` 时，明确记述某人说话的间接引语可还原为开口台词并标「据 synopsis 转写」，不改事实不新增结论；未记述说话内容的叙述/心理/短信不写成开口台词。
- 原稿信息分级可选记录：需要跨会话记录原稿取舍时可用 `beat_save` 写 SQLite（`units:[{id,level,text,shots,note,evidence}]`，`level` 取 `must/externalize/discard/later`；旧 `ellipsis`/省略并入 `discard` 舍弃，因为结果都不进入画面；`beat_audit` 检查单元字段、目标存在与映射结构，并对可外化单元做 evidence 机械核对：映射到有提示词的镜头时 `evidence` 必填，写映射镜头提示词里可检出的证据短语，多个候选用 `|` 分隔，未命中即报错，用来发现外化只挂节拍却没写进提示词；`beat_map` 批量更新映射与 evidence/note），不写 JSON 文件，也不是门禁。**剧情语义、戏好不好与台词保真仍由通读与剧本诊断判断，不让关键词替代理解；evidence 只核对被声明的外化短语是否真实出现在提示词。**

### 2. 参考图与角色音色

- 角色：缺的用 `cast_add` 补（人物/道具用 `kind=prop`）；人物 `description` 只写原稿或用户设定支持的视觉形象（如族裔/国籍、年龄性别、脸型发型、体态、内外层服装、常持物、配色）；无依据的身份细节不擅自指定，说话习惯、口音、语气写进 `voiceSpec.prompt`；群像/背景板角色不需要参考音色，`description` 写清总人数和可辨认外观差异，按从左到右顺序逐人介绍位置、外貌与服装，不锁定具名人物；群像只出单张独立参考，不拼图、不用四视图；场景角色随场次自动生成，绑定 `scene:<场节点id>`。
- 调用技能 `图片生成`：传入项目 id、角色/道具清单、各场 `environment`、已有参考图缺口和项目画幅；场景定场图只依据 `environment` 写地点、时间、光、空间与陈设，不写人物、动作或剧情；单人四视图/群像单张规则按该技能。本流水线验收：每个出镜角色至少一张可用参考（主要角色建议 head + front）；群像角色一张独立群像参考并核对人数、性别、族裔与从左到右顺序；每个地点一张匹配时间/光源的无人空镜；需要特写/交接/独立状态变化的道具已有白底设定图；错图不绑定，缺项补齐。
- 调用技能 `角色音色`：传入项目 id、单人说话角色（跳过群像/群声）、已有 `voiceSpec`/参考音频；由它完成选声或造声、六层 `voiceSpec`、8–12 秒干净单人音色参考（前 6 秒至少 4 秒连续说话）、写回项目角色；工作区 `voice-map.json` 是可选台账，不强制写。项目或系列已有可用音色提示词与参考音频直接沿用；需要造声时先用 `cast_voice_prompt` 写提示词，再用 `cast_voice_generate` 生成参考音频（VoiceBox 临时设计档案合成后立即删除，不在 VoiceBox 留角色记录）；也可复制个体音色参考并用 `cast_voice_set` 绑定。需要本机 Voicebox 已有档案或设计模型状态时加载技能 `人声音效` 的 `voice-list`/`voice-model`，不要求角色音色在 VoiceBox 留存档案；电话、对讲机、广播、耳语等效果链不进入角色参考音频。
- 音色门禁：每个单人说话角色在提交视频前必须有可用音色参考且已写入角色（`cast_voice_generate` 或 `cast_voice_set`）；需要定制音色的已写 `voiceSpec`；群像/群声角色不需要参考音色，不写 `voiceSpec`、不绑定（已有则清除）。音色参考只用于视频原生带声时绑定角色音色，不进入成片，也不当后期台词轨。
- 调用技能 `美术设定`：写提示词前需要补视觉锚点、连戏或灯光氛围时加载，给设定锚点、道具与配饰判定（随身配饰不单独建道具卡，除非需要特写、交接、单独出镜或独立状态变化）、连戏台账与灯光写法；它不直接出图或选声。
- 调用技能 `声音设计`：需要场次声音意图、声音计划、提示单或音频提示词时加载，给环境/音乐/音效进不进的判断、声点提示单与素材状态；不铺时间线、不混音、不补配台词轨。

### 3. 业务提示词

- 固定三段、引用标签、写法约束与占位示例统一见 `prompts/镜头提示词.md`，本流程不重复。
- 每镜提示词是导演方案与分镜链的表演翻译：写出本镜具体的镜前→镜后状态变化、人物动作与反应、视线与对手关系、空间站位、光线、景别与运动；不重新编剧情，不套模板景别/灯光句。
- 写回只传 `positivePrompt`、`dialogue`（按需加 `continuity`），不手写 `refs`、参考图编号或模型语法；正文与台词由模型通读后直接写，不跑正则/关键词脚本审核。正文不写否定句，`negativePrompt` 单独存字段，FreeVideo 不使用负向参数。

### 4. 视频生成与提交格式

- 提交任何镜头前先读 `shot_progress`：顶层 `pipeline` 给出 `stage`、`counts`、`readyToGenerate` 与按工具分组的 `nextActions`；每镜 `contract` 写清台词逐句与预估时轴 `dialogueTiming`、角色参考与音色缺口、承接、时长与提示词状态，`blockers` 给阻塞原因和对应工具，`next` 给下一步；待生成或需重生成的镜头台词时轴预估超出会以 `dialogue-timing` 阻断（`media_generate` 也拒绝提交），先调时点、时长或拆镜；提示词缺失/审读失效、缺参考或音色、存在未处理生成审查阻断项也会以 `prompt-missing`/`prompt-invalid`/`refs-missing`/`voice-missing`/`review-blocking` 阻断生成，按 `blockers/next` 处理；已采用且未过期的结果以实际语音为准，不再按文本估算阻断。逐镜提交前确认视频通道已显式配置且用户已确认本次外部调用；再用 `media_generate kind="video" shotId=<镜头id>`，不传 `prompt`、参考图和音色；自动用镜头已存提示词，自动带场景定场图、出场角色参考、台词说话人音色，并按 `continuity` 承接上一镜尾帧。视频按承接链推进：`chain`/`match` 等同一场上一镜就绪（采用结果、审片通过）后再提交，`cut` 或带显式参考/首帧的独立镜可并行提交；同镜已有运行/排队任务不重复提交。首次提交或刚改过提示词/参考/承接时可加 `dryRun=true` 预检一次：返回终稿 prompt、按编号的参考图/音频清单、rules、错误/提醒；先核对带图顺序、标签展开与承接首帧来源，再正式提交。
- 写作阶段只读预检：`media_generate kind="video" shotId=<镜头id> prompt="<拟定提示词>" dryRun=true` 用临时 prompt 预览，不改镜头、不写库、不提交；可再传 `dialogue:[{id,castId,text,startMs?,overlap?}]` 一起预览新台词（不写回；按 `outline_shot_update dryRun` 同源机械口径校验说话人、原稿逐字与顺序、台词标签、参考图/音色与台词密度；正式提交传 `dialogue` 会被拒绝）。临时 prompt 里的语义标签会连同台词说话人参与参考解析：标签角色有可用参考图就按实际顺序加入参考清单，缺定场图/参考图按「场景/人物『名』（ID）暂无定场图/参考图，请先补齐再生成」阻断；同时给出「正文提到 X 但本次未带其参考图」「带了 X 参考图但正文未引用该角色」提醒。核对通过后用 `outline_shot_update` 写回，正式提交仍不传 `prompt`。
- 可选关键帧预演：`media_generate kind="image" shotId=<镜头id> prompt="<首帧画面>"` 用图片通道先生成首帧预览图（自动带本镜场景与角色参考，输出在会话工作区，不自动入镜头结果/素材库）；核对人物、服装、场景、构图后再提交视频，需要锁定首帧时视频提交显式传 `firstFramePath=<预览图路径>`，否则仍按 `continuity` 承接。
- 显式 `references`（不挂 shotId 或补参考时）：每项 `{kind, role, target, view, path|url|assetId, name?}`；`kind` 取 image/video/audio/keyframe；`role` 取 identity/scene/prop/style/voice/motion/camera/rhythm/continuity/reference；`target` 写项目角色 castId 或角色名，对应语义标签（不写时按 `name` 当图名）；`view` 取 head/front/side/back，同角色多图时写入 label/图例区分（如 `<Picture 1> = 角色A (head view)`）；不写 `view` 时人物默认回落 front（其次 head、再任意可用），场景/道具取首张可用图。图片最简单是只写 `target`(+`view`)，应用直接从项目角色参考图解析；传 `path` 须是工作区可读路径（`in/`、`out/`、`tmp/`）或先用 `project_export_asset` 导出，项目内部路径 `ai-projects/...` 会被拒；`audio` 的 `target` 可复用角色音色。
- 承接判定：显式传入首尾帧/参考时优先；否则按镜头 `continuity`（未写时场首不接、同场后续作参考）：`chain` 取上一镜尾帧作首帧，`match` 作参考图，`cut` 或上一镜缺尾帧不接并提示。`chain` 最多连一跳，连续接龙第二跳起降为参考图；带音色参考且通道 `referenceAudioWithFrames=false` 时首帧也降为参考图。审核时只有 `continuity=chain` 的镜头按上一镜尾帧核对断接（`continuity-break`）；`match`/`cut` 允许构图跳变。`match` 把上一镜尾帧作参考图；同场切镜若本镜出场人物与上一镜不同（或独占主体变化），改用 `cut`，避免承接帧把上一镜人物固化进本镜。
- 唯一适配器生成终稿：语义标签换成参考图与台词标签；有参考图的 FreeVideo 参考生成用六段式 `subject_definitions` / `summary` / `retention_analysis` / `detailed_description` / `overall_soundscape` / `non_diegetic_music`：参考图按顺序写 `<Subject N>`（`subject_definitions` 用 `<Picture N>` 说明外观；编号计入首帧与尾帧，首帧 `<Picture 1>`、尾帧 `<Picture 2>`，参考图从 `<Picture 3>` 起，只有首帧时从 `<Picture 2>` 起），台词展开为 `<Subject N> (S#) says: <d>[Chinese] 台词</d>`；该角色有音色参考时在主体名下写 `<Audio N> is the voice-timbre reference for <Subject N> (S#)`，并在 `retention_analysis` 写 `<Audio N>: reference - ...`；`summary` 以 `[reference generation]` 或 `[reference generation + audio reference]` 开头，并生成与首句 `startMs` 一致的 `Dialogue timing`。无参考图的 FreeVideo 短格式保留三段 `integrated_multimodal_description` / `overall_soundscape` / `non_diegetic_music`。正文、台词与段落顺序原样保留，不翻译、不改写、不追加固定负向或静音声明。
- 终稿校验：六段（无参考图为三段）段名齐全、各出现一次、按固定顺序、六段间空一行、每段非空，英文正文（中文只允许在 `<d>` 与标签内），台词块与时间声明；校验失败直接拒绝，不静默修补。`generic` 与 `freevideo-h3` 业务文档不能互发。只支持视频原生声：保留环境声与配乐，不静音、不去原生音轨；成片工作台仍可手动添加环境声、音乐、音效、录音并导出混音。

### 5. 结果登记、审片与成片

- 核对画面内容（定场图、镜头首尾帧）：用 `review_generate` 或 `shot_audit` 查看生成审查与首尾帧证据，需要逐帧核对时用 `frame_grab` 抽帧；核对视频编码/时长/音轨可直接 `workspace_run` 调已登记的 `ffprobe`。不要把镜头首尾帧导入素材库或提交 `analyze_elements`，除非用户明确要求入库。
- 结果回传后：结果通常在会话工作区 `out/mcp/freevideo/...`；用 `shot_result_add outlineId=<镜头id> kind="video" filePath="<回传路径>" platform="FreeVideo"` 登记。视频复制进项目 `results/`（按内容哈希去重），自动截取首帧与尾帧写入 `frames/` 和 `firstRel/lastRel`，同步成片装配与原生声音轨，并把镜头 `durationMs` 更新为视频实际时长，有台词的原生声镜头再按实际语音窗口自动设入出点（`trimmed`，承接上一镜不裁头、被下一镜承接不裁尾）；结果指纹含上一镜尾帧（`chain`/`match` 下游），上一镜重新采用新结果会抽出新尾帧，使下游结果自动标 `result-outdated`，只重跑受影响的下游链，同场 `cut` 镜头不受影响。采用后复核整场节奏用 `shot_audit`；抽卡时传 `keepExisting=true`、`adopt=false`、同一 `batchId`，再用 `shot_result_adopt` 采用或 `shot_result_reject` 淘汰；未采用候选保留最近 2 批且最多 6 条，已采用与已淘汰记录不自动删除。之后再读 `shot_progress`：审片记录带 `coverage`（镜头→采用结果），只有覆盖当前采用结果且无未处理阻断/重要项，这一镜才算 ready；`blockers/next` 直接指出该采用候选、审片、复核还是等上一镜。
- 审片：`review_generate shotIds=[<镜头id>]` 检查可解码、时长/画幅/清晰度/黑场/镜内隐形剪辑点、音轨有无与台词镜头音量（带台词但无音轨或几乎静音判阻断，音量偏低判重要），台词时长覆盖（有效语音不足台词估算一半且差 >0.8s 判重要，提示漏读或截断；镜头 ≥3s 且开口前或收尾后静音 ≥1.5s 并占镜头 ≥35% 判建议），配好 VoiceBox 通道时把本地 Whisper 转写文字与分镜台词一起交给视觉模型判断台词是否完整说出（由模型决定是否报 gen-dialogue-mismatch，代码不做 bigram/关键词覆盖率判断；同音误识或转写缺失可能误判，需听审确认），视觉模型核对场景、人物、动作与站位、可读文字、画质，并核对镜头契约 beforeState/afterState/must/forbid（明显违背报 gen-contract-mismatch）与台词说话人是否入画/采样帧可见说话人口部是否处于说话状态（明显不符报 gen-lip-mismatch，采样帧粗判不逐字对时）。有阻断项时涉及镜头的提示词审读自动标为待复核，只改本镜提示词、时长或通道并重新 `shot_prompt_approve` 后重生成，不删对话另一方、不改原文台词；软风险/灰区用 `shot_progress` 的 `pipeline.softRisks` 一次汇总、按组批量 `review_decide`；同一镜最多重试 2 次，仍不过就说明问题停下。
- 按承接链推进：一场首镜确认空间、人物、台词正确并审片通过后，同场 `chain`/`match` 的后续镜头才就绪；`cut` 或带显式参考/首帧的独立镜可并行提交，但出场人物、空间与灯光仍先在导演方案确认。有台词的角色按镜头意图入画或保持画外声。成片后抽看张嘴与第一声是否有观众能察觉的错位；约 0.2 秒只作复核提示，清楚的开口时机问题再回镜头改提示词重生成，不靠字幕或剪配音轨掩盖。
- 调用技能 `成片剪辑`：加载后传入项目 id、已登记镜头结果与原生声音轨、剪辑目标、用户指定的字幕/输出设置；由它完成 `edit_get` / `shot_audit` 看装配与逐镜证据、`edit_update` 改入出点/转场/分段/字幕与画面参数、`edit_overlay_*` 加叠加层、`edit_validate` 校验、`edit_render` 预览/终版、`frame_grab` 抽帧；剪辑审查用 `review_run` / `review_decide`，问题镜头局部重渲染（重渲染复用未改动镜头的转码缓存）。剪辑前核对全部台词按顺序都在、说话人对应、结尾符合原剧本；渲染后确认终版文件真实存在，且 `shot_progress`/`edit_get` 中终版成片未标过期（终版后再改剪辑、声音时间线/混音或输出设置会标过期，下一步指向 `edit_render` 重渲染）；最终导出 MP4 与 SRT，可加封面与项目素材包。成片台词只用视频原生声，不补配台词轨。
- 调用技能 `混音策略`：需要加环境声、音乐、音效、录音或导出混音时加载，传入项目 id、现有声音时间线、声音目标与交付要求；由它用 `timeline_get` / `sound_library_list` / `timeline_clip_*` / `timeline_master_set` / `timeline_mixdown` 完成排版、电平、归一与导出。验收：原生声链接片段与镜头现状一致，无双声或误删；缺失素材标「待配」；导出混音有真实路径且时长与时间线一致。
- 调用技能 `审片与验收`：逐镜检查、素材包检查或交付前验收时加载，传入项目、镜头结果与首尾帧、装配版本、渲染与字幕文件、审片记录；按该技能清单给证据与结论。验收：阻断项回到对应环节处理，豁免项写明理由，不把未核对项当已通过；素材包与导出仍由用户触发对应工具。
