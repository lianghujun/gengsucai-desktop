# 模块 8：镜头视频

**适用**：按镜头直接生成视频、登记结果并自动截取首尾帧。生成范围以用户本轮要求为准：只要求某镜或重新生成某镜时，完成该镜的提交、结果回注、登记、自动截取首尾帧与生成审查即止，不提交下一镜。
**读**：`references/prompts/镜头视频.md`、技能 `制片流水线` 的 `references/constraints.md`、`voice-map.json`。

本模块用到：技能 `制片流水线` 的脚本 `video-jobs`；应用的生成审查工具 `review_generate`；应用当前可用的视频通道（模型、平台、MCP，由项目制作配置决定，在制片工作台顶栏通道菜单中选择）；应用里登记镜头结果的操作；已登记的 FFmpeg（质检抽帧与内切检测）。所有视频生成通过应用的媒体生成入口提交，不直接调用平台或 MCP 工具。

## 步骤

1. 首镜先用通道的规划/预估能力核对一次（有的话）：实际帧数、秒数、采样档位与警告；通道不给保证时不要假设高分辨率可用。
2. 核对项目制作配置就绪：视频通道必须为具体可用通道，`videoPromptProfile` 由该通道自动推导，`videoAudioMode` 与当前视频通道能力、`voice-map.json` 一致；项目配置不完整、通道未选或与 `voice-map.json` 不一致时先如实报告，回模块 2/5 让用户在制片工作台顶栏通道菜单中选择通道或调整声音模式（或由模块 2/5 用 `project_update` 修正），再整镜重写提示词、重跑 `prompt-audit`，本模块不改写提示词：
   - `native`：业务提示词用 `[[台词:台词ID|说话人]]` 绑定台词，传角色音色参考音频；适配器生成台词块、音色标签与时间声明。不要另叠台词轨。无台词镜按剧情写环境声、动作声与场面声音，不写 Silent performance，应用落盘不去原生音轨。
   - `post`：业务提示词不写台词标签与说话动词，写无声画面；视频落盘去掉原生音轨，台词与背景音在视频登记后合成。
   - `freevideo-h3` 业务提示词三段正文用英文，中文只出现在段名与业务标签内；这些业务提示词在阶段 2 已写进项目 `positivePrompt` / `video.prompt` 并通过 `prompt-audit` 与独立审读，不再有阶段 8 翻译或提交时正文改写。`video-jobs` 与 `media_generate` 只做唯一适配器转换（生成模型段名、编号标签、图例、台词块、时间与无声声明）和终稿校验；格式不符直接拒绝。
3. 导出项目快照并运行 `plan-build`（首镜前一次；每登记一镜后重跑一次刷新自动截取尾帧），再对当前镜运行 `video-jobs`，传：
   - `assets`：角色四视图、道具、场景定场图；已自动截取的尾帧可省略，`video-jobs` 会从计划 `frames.first/frames.last` 读取 `plan-build` 写入的绝对路径并校验存在；
   - `shotKeys`：只算当前镜的 key（如 `E1S1K2`）；一次性算完全部镜头会让后续 `chain` 拿不到上一镜刚截取的尾帧；
   - `outlineIds`：镜头 key 到 outlineId；
   - `resolution`：项目分辨率；
   - `audioMode`：与项目 `videoAudioMode` / `voice-map.json` 一致（写入计划后以 `plan.audioMode` 为准）；
   - `referenceAudioWithFrames`：从当前视频通道 `media_route_list` 的 `capabilities` 读取，仅 `true` 时传 `true`；`false` 或省略按 `false` 处理。
   脚本按 `chain/match/cut` 与通道能力决定起始帧：`chain` 在首帧可用（`post`、`native` 无音色参考、或 `referenceAudioWithFrames=true`）且上一镜不是连续接龙时把上一镜尾帧作为本镜 `media.first`；连续第二跳起或 `native` 带音色参考且 `referenceAudioWithFrames=false` 时改作参考图；`match` 用上一镜尾帧作参考；`cut` 新开镜头。所有镜头都必须带场景与角色参考，缺少时进入 `blocked`，不生成；角色参考只取本镜入画与被调度到的人，未入画的同场人物不带参考。`video-jobs` 返回的 `args` 中 `seconds`/`aspect` 作为时长/画幅别名，`media.first/last/middle/references` 映射成首尾帧、关键帧与结构化参考（`kind/role/target/name` 保留给通道映射），`referenceAudioCastIds`（native）映射成角色音色参考并在顶层给出 `voiceBindings`；`args.prompt` 是业务提示词文档经唯一适配器生成的终稿文本（模型段名、编号标签、图例、台词块与时间声明），终稿校验失败会进入 `blocked` 并列出错误。应用不再自动往提示词追加 Voice casting 或静默/只念一次规则，Agent 要在业务文档里用 `[[台词:台词ID|说话人]]` 写明台词与说话人，群戏/背景人声按剧情写。连续动作需要原生续写时在提交参数上加 `continueFromJobId`（必要时 `firstFrameReference:true`），不要把连续动作拆成多镜反复接尾帧。直接传整份 `args` 的媒体、时长与参考音字段；不要只传 `shotId`、`duration` 让应用猜参考图，也不要把未过审的旧提示词提交给 FreeVideo。
4. 逐镜通过应用的媒体生成入口提交，一次只提交一镜（同镜抽卡的多条候选可并行）；用户要求继续下一镜或整段推进时，须等该镜后台结果回注并完成第 5 步登记后再提交下一镜，只要求某镜时完成登记、抽帧与生成审查后结束；禁止批量提交多镜；具体通道由项目制作配置决定（制片工作台顶栏通道菜单选择），不要直接调用平台提交或 MCP 生成工具：

   **原生带声（native）**

   - 业务提示词文档固定 `# 画面` / `# 环境声` / `# 配乐`；`freevideo-h3` 三段正文全用英文，在台词生效处写 `[[台词:台词ID|说话人]]`，适配器生成 `<Audio N> (S#): <d>[Chinese] 台词</d>` 台词块、`<Audio N>` 音色标签与 `Dialogue timing`（首句起点与计划 `startMs` 一致）；`# 环境声` 只写环境声与动作声，不复述台词，也不机械追加「只允许列出的说话人/每句只念一次/其他人静默」等全局禁令；群戏、争吵、背景交谈按剧情自然写。
   - 说话人-音色对应由结构化 `dialogue.castId` 与 `[[台词:台词ID|说话人]]` 标签确定，适配器按实际参考顺序生成音色标签并配合 `referenceAudioCastIds` 使用；应用不按顺序自动绑定，回执若提示音色标签越界或人物未绑定，先改台词说话人/业务标签重新过 `prompt-audit` 再提交。
   - 无台词镜不写台词标签：`# 环境声` 写清环境声、动作声与可听见的场面声音，`# 配乐` 按计划写；不带 `referenceAudioCastIds`。需要人物沉默时用自然语言说明本镜处境，不写 `Silent performance`（那是后配静默标记），也不机械追加禁对白/禁额外人声句；结果仍要核对有音频流（环境声）。
   - 提交时传该 job 的 `args` 媒体、时长与 `referenceAudioCastIds` 字段（`args.prompt` 已由适配器生成 FreeVideo 终稿）；`args.referenceAudioCastIds` 已含本镜说话角色的项目音色参考，不要丢掉这个字段。角色没有参考音频就先回模块 5 补，不在本模块补写。
   - 参考音频与首尾帧是否互斥按通道 `referenceAudioWithFrames`：为 `false` 的通道不要传首尾帧，连续性靠场景、角色与上一镜尾帧参考图；为 `true` 的通道（如 FreeVideo）可同时带首尾帧，`chain-first` 的上一镜尾帧与 `referenceAudioCastIds` 原样一起提交。
   - 不要在应用里再叠同一句台词轨；成片由装配渲染保留视频原生声（脚本路径由 `assemble` 保留），对齐与剪辑在模块 9 处理。

   **静音后配（post）**

   - post 模式不写台词标签，也不把台词原文写进业务提示词；画面段只写画面、动作与无声表演；调度备注、镜头目的、轴线、起手/落点这类制作说明不进提示词，模型会把它们当旁白念出来。
   - 画面段与声音段都用英文，中文只允许出现在业务标签内（post 不写台词标签，本产线不写可读文字）；不写 says / speaks / asks / answers / dialogue 等会触发人声的说话词，不要把中文正文直接提交给 H3。
   - 业务文档写清无声表演（如 lips moving silently as if forming words，不写台词），`# 环境声` 明确 `quiet room tone, no speech, no dialogue, no voices`，`# 配乐` 写 `N/A`；适配器会补 `Silent performance with no audible speech.`、`No speech or dialogue.` 与 `No subtitles or captions.`。FreeVideo 没有关闭音频的开关，结果落盘时应用会去掉原生音轨，保证后配视频不带模型自创人声。
   - 运镜只写可执行的动作。
   - `chain` 在首帧可用时用上一镜自动截取的尾帧作 `media.first`；`match` 与 `cut` 不强行接上一镜首帧。
   - 台词与背景音在视频登记后由模块 5 阶段 B 合成。

   两种模式共同要求：每镜视频必须带场景定场图与出场角色四视图；四视图不齐直接阻断；镜头内续接只用于同一镜头内的不间断长镜，不用于换镜；提交后不要密集轮询，应用内任务会自动转后台，完成或失败后把结果送回对话；平台异步任务用其任务查询操作低频查询，不要自己写定时脚本。
   共同遵守场次契约：快节奏场用短镜与短切，不写慢推长镜；光色服从 `scene.look`；提示词写清 `blocking / facing / eyeline / interaction`，新角色从 `space.entrances` 入画；服装以 `appearance` 与 `scene.wardrobe` 为准，不临时增删衣物层次。

5. 结果返回后，用工作区里的真实文件把视频登记为该镜头的结果：平台结果为链接时先由平台任务查询操作下载到 `out/platform/`；文件复制进项目结果目录，不经过素材库。`shot_result_add` 传 `platform` 为本次实际生成通道名（`media_generate` 回执里的 `routeName`，如 `FreeVideo`），会自动从视频截取首帧与尾帧并写回 `firstRel/lastRel`。抽卡时按系统提示的抽卡设置同镜并行提交多条，全部返回后逐条 `shot_result_add` 传 `keepExisting=true`、`adopt=false` 与同一 `batchId` 登记为候选（不覆盖当前 take、不抽帧、不改装配）；候选由 `shot_result_adopt` 采用时才截取首尾帧并替换装配，或 `shot_result_reject` 淘汰。不抽卡时仍用默认登记（自动采用）。
6. 登记后核对自动截取的首尾帧：人物身份、服装、光位、左右关系与上一镜一致；不一致时按模块 7 的路由重生成该镜，不把错帧当连续性依据。
7. 用应用工具 `review_generate` 做生成审查：传 `shotIds:[本镜 outlineId]`。工具自动用 FFmpeg 检测镜内隐形剪辑点，核对时长/画幅/清晰度/黑场，并把 3 帧降采样后分批送分析模型核对场景、人物、动作与站位、可读文字与画质；结果写入项目生成审查记录（`review_get kind=generate` 可回看）。摘要里「判废」的镜头先改 `camera/state` 或提示词再重生成，不盲目重试原视频；「需复核」的镜头在汇报里写明。需要核对舞台方位时可按镜头传 `expectations:[{label,expected}]`（expected 为 左/中/右/画外）；没有登记视觉模型时只跑本地检查，不阻塞。
8. 原生带声结果要核对 MP4 确实有音频流；没有音频就记录失败并决定重生成或切到 `post` 模式，不能把无声视频当“已带声”交付。
9. 把任务 ID 写入 `run-state.done.videos`；用户要求继续下一镜或整段推进时，再处理下一镜：先重跑 `project_export` + `plan-build` 刷新上一镜自动截取的尾帧，再运行 `video-jobs { shotKeys:[下一镜 key] }`；不靠任务号代替帧文件。同一时刻只保留一镜在生成，必须等当前镜登记并抽帧后再提交下一镜；只要求某镜时写完进度即结束，不提交下一镜。

## 完成条件

- 每镜有镜头结果或明确失败记录；
- 每镜视频都带场景定场图与出场角色四视图，没有纯文本视频；
- 模式与 `voice-map.json` 一致，没有逐镜混用原生声与后配；
- `post`：`chain` 起始帧来自上一镜自动截取的尾帧，而不是新生成图；台词与背景音归模块 5 阶段 B，本模块不补；
- `native`：有台词镜的业务提示词含 `[[台词:...]]` 标签、适配终稿含台词块与音色标签归属，并带角色音色参考；无台词镜保留环境声与动作声；通道 `referenceAudioWithFrames=true` 且 `chain-first` 时首帧与音色参考同时带；结果确认有音频流；
- 每条视频结果都自动截取首尾帧并写回，或明确记录 FFmpeg/抽帧失败；
- 已跑 `review_generate`：没有「判废」镜；「需复核」已写进汇报；判废镜已按 `camera/state` 与提示词重生成，不是原样重试；
- 文字载体镜头没有可读文字，字句与剧情无关或带攻击性的结果已判废重生成；
- 镜头视频文件在项目结果目录，结果记录可追溯；
- 成片拼接前每镜都有结果。
