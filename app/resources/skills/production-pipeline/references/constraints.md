# 制片流水线约束

## 口径（唯一来源）

- 单镜 2–15 秒（2 秒是生成通道最短档）；快 3–5、中 3–8、慢 4–12 只作参考，按台词量、动作与节拍分配，不平均。插镜、闪回、反应特写可以不讲道理地短，不逼着凑到 3 秒以上。时长算法见技能 `剧本创作` 的 `references/methods/07-shot-duration.md`：有配音用 WAV 真值 + 0.3s 收口；未配音按角色实测语速算台词段，运镜/停留/渐变写清秒数，取时间区间并集；不设 3/4 秒下限，不按整秒向上取整。
- 单图人物不设硬上限；超过 3 人只提示拆镜，不阻断计划。
- 未写 `continuity` 时，场次首镜/跨场按 `cut`，同场后续按 `match`；同场、同机位轴线、动作或时间连续的相邻镜必须显式标 `chain`，同场有意切镜标 `match`，换景、换装、时间跳跃或跨场用 `cut`；同场跳轴但空间与光线未变归 `match`。
- 整条产线只选一种声音模式并保存在项目 `videoAudioMode`（`native` 不要求逐镜台词轨）；项目制作配置（对话模型在对话输入区切换；生图/视频/配音通道与声音模式在制片工作台顶栏通道菜单选择），同项目所有会话共用。写分镜提示词前先查 `media_route_list kind=video`：项目视频通道必须已选且可用，提示词格式 `videoPromptProfile` 由通道自动推导（FreeVideo 用 `freevideo-h3`，其他用 `generic`，不能手工设置）；`videoAudioMode` 取项目当前值（仅通道 `nativeAudio=true` 时可选 `native`，否则固定 `post`）。项目配置未就绪或未选通道先如实报告并请用户在制片工作台顶栏通道菜单中选择（确需修正通道时可用 `project_update` 传 `videoRouteId`）；`positivePrompt` / `video.prompt` 是业务提示词文档（`# 画面` / `# 环境声` / `# 配乐` + 语义标签），唯一业务源；不再有中文母稿或阶段 8 翻译，发送时由唯一标签适配器确定性生成通道终稿并校验，不改写正文。切换视频通道或声音模式会使旧提示词与审读记录失效，必须整镜重写并重审。
- 项目画幅与分辨率已有时按项目设置，未定时先问用户，不默认猜一个；赛道按 `projectType` 只读技能 `剧本创作` 的 `references/genres/` 中一个文件。
- 生成任务里的 `seconds`、`aspect`、`media`、`images`、`tier`、`quality`、`wait`、`ref` 是脚本与通道之间的中性字段。`media_generate` 已接受 `video-jobs` 的 `args`（`seconds`/`aspect` 作为时长/画幅别名，`media` 转首尾帧与参考图，`referenceAudioCastIds` 转音色参考）与 `image-jobs` 的 `args`（`aspect`/`width`/`height` 定画幅，`images` 转参考图）；其余入口不认识的字段直接丢弃并在汇报里说明，不静默回落默认值。

## 资产落点

| 产物 | 落点 | 是否进入全局素材库 |
|---|---|---|
| 角色四视图、道具图、场景图 | 项目参考图 `ai-projects/<项目ID>/cast-refs/` | 否，复制进项目 |
| 首帧、尾帧（视频结果自动截取） | 项目 `ai-projects/<项目ID>/frames/` | 否，只留在项目 |
| 镜头结果（视频或图片） | 项目 `ai-projects/<项目ID>/results/` | 否，登记即落项目 |
| 成片视频、字幕 | 任务工作区输出目录 | 否 |
| 制片计划、进度与报告 | 任务工作区 | 否 |

- 角色/道具/场景图必须复制为项目参考图才算生效；留在工作区的图不得继续当参考。
- 镜头视频登记后由 `shot_result_add` 自动截取首尾帧并写回项目；抽卡候选（`keepExisting=true`、`adopt=false`）在被 `shot_result_adopt` 采用时截取；不得进入素材库，不得等最后统一补。
- 用户可在分镜页点「保存并通过审读」手动登记 `reviewed=true`（`reviewedBy=manual`）；只有用户明确要求手动通过审读时才调用 `shot_prompt_approve`，不替代 `prompt-audit` 与独立审读；只有用户明确要求恢复上一版提示词时才调用 `shot_prompt_restore`。
- 镜头结果登记到对应镜头：文件复制进项目结果目录，不经过素材库，也不需要先入库。
- 登记、写回、复制、入库各是独立的一步：不把两步合成一步，也不先入库再登记。
- 计划是工作区编排文件，不是项目真源；集/场/镜结构、提示词、台词与引用以项目数据库为准，结构变更后重跑 `plan-build`。

## 工作区

脚本 cwd 是任务工作区 `out/`（`project_export` 默认把项目快照写到 `out/tmp/project.json`）：

```
tmp/project.json         项目快照（工作区路径 out/tmp/project.json）
production.json          制片计划
run-state.json           阶段与已完成项
voice-map.json           角色音色映射、参考音频与声音模式
audio/<shotKey>/*.wav    单行与合并台词
images/...               临时图
videos/<shotKey>.mp4     临时视频
reports/*.json           验收记录
```

重跑先读 `run-state.json` 与 `production.json`，只补缺项。`plan-build` 给计划写入来源标记（项目 id、大纲指纹、节点创建时间），只继承同一项目里仍存在且未重建的场次/镜头编排字段；删镜重建后旧镜字段不会套到新镜，旧计划会被 `plan_get` 提示过期，需重跑 `plan-build`。

## 阶段门禁（硬门）

- `image-jobs`、`video-jobs`、`assemble` 运行前强制校验：计划校验无 error，且 `reports/script-audit.json` 为 `verify=true`、`gate=ready` 且 `scriptHash` 与当前 `plan.script` 一致；不过直接报错退出，不生成。
- `prompt-audit` 每跑一次都把逐镜结果写进 `reports/prompt-gate.json`：`promptHash`、`dialogueHash`、`profile`、`audioMode`、`auditOk`、`reviewed`；提示词、台词、格式或声音模式一改即失效。每场 `prompt-audit` 全绿后用 `agent_delegate` 独立审读，再以 `prompt-audit mode=review` 传 `reviews:{shotKey:{passed,issues?}}` 登记；`video-jobs` 强制目标镜头 `auditOk=true`、`reviewed=true` 且 `promptHash`、`dialogueHash`、`profile`、`audioMode` 与当前一致，否则拒绝提交。
- `run-state` 写 `stage` 前复跑阶段门禁：`plan-written` 要计划校验、`reports/script-regress.json` 的 `verify pass` 与 `scriptHash` 一致、逐镜提示词全过并已审读；`script-audited` 要计划校验、回归通过、`script-audit verify` ready 且 hash 一致；`assets-designed`/`done` 要计划校验与剧本诊断 ready 一致。未过返回缺项，不得绕过；`run-state check` 只检查不写。
- 门禁唯一实现在 `scripts/gates.mjs`；失败后回对应阶段补齐并重跑，不手改报告，不伪造门禁结果。`script-regress` 的 verify 报告带当前剧本 `scriptHash`（40 位），`script-compose` 改过剧本后要重跑回归。

## 场次契约与节奏

- 每场必须写 `tone`（热度、情绪、画面能量）、`tempo`（fast/medium/slow）、`look`（palette/keyLight/fill/practicals/colorTemp/contrast/grade）、`space`（layout/axis/present/entrances）、`wardrobe`（每场每个入画角色的服装层次）。
- 每镜 `video.prompt` 由你根据场次与本镜全部相关项一次性写成业务提示词文档（`# 画面` / `# 环境声` / `# 配乐` + 语义标签），不按字段逐行拼接或套固定模板；写法与自检见 `references/prompts/剧本提示词规范.md` 与技能 `视频与成片` 的 `references/prompts/镜头视频.md`；角色名做主语、运镜/视线/互动写主体；参考图与台词用业务标签 `[[场景:ID|名]]`/`[[人物:ID|名]]`/`[[道具:ID|名]]`/`[[台词:台词ID|说话人]]` 绑定并同步到镜头 `refs`，不手写模型语法；字段改动后整体改写受影响镜头的提示词。
- 画面不出现可读文字：屏幕、招牌、报纸、文件、票据、号码只拍侧向、过肩、虚焦、反光、遮挡或熄灭；提示词不写具体文字内容，也不写“白底黑字、几行字、写着、显示着、标题、字幕”。必须读到的字由台词说出、另出静帧或后期叠加。镜头目的、调度备注、备注、情绪解释不进提示词。
- 镜头光色、镜头能量与调度继承场次契约；不得按默认夜景、冷光、低照度或恐怖质感处理热闹/明亮的场次。一场只设一个主光方向与一套调色方向；单镜变化必须有画面内光源或主观视角依据。
- 写了 `scene.sound` 的场次，环境声、音效、拟音与配乐按声点执行：声点触发必须落在可核对的台词字或动作上，循环声有停止行，缺素材标“待配”；对白密集处宁可无乐，不用配乐解释情绪。
- 先写节拍表再拆镜：每拍写清谁对谁做了什么、说了什么、听者怎么接；一镜对应一拍或一段连续动作，不按句号拆镜。
- 单镜时长取内容需要，不凑场次目标：按技能 `剧本创作` 的 `references/methods/07-shot-duration.md` 计算（4.3 字/秒、标点停顿、0.3s 起与 0.3s 收，无台词写 `actionSec`），内容不足场次目标时补节拍或缩短目标，不把镜头拉长；内容超出时删字、并镜或拆场。
- `plan-lint` 对未配音镜头按台词估算：比估算多 0.8s 警告、多 1.5s 报错，要求收紧或写 `actionSec/durationNote`；无台词且长于 4 秒的镜头，要么写 `actionSec`，要么写一句 `durationNote`，让秒数可核对。
- `targetDurationSec` 是节奏预算，不拿镜头合计反填：合计与目标差超过 12% 时，补节拍或改目标并在场次说明里写理由，不允许悄悄把目标改成合计。
- 描述里出现角色名就必须绑定 `castId`（`state.start`、`actions`、`direction.actions`、`dialogue.castId`、提示词业务标签或 `video.references`）；否则视频不带该角色参考图。
- 同场不要连续多镜同长；无台词镜头必须有可见动作、物件变化或反应，不能靠静止拉时长。
- 相邻镜至少换一项：景别、机位、焦距或运动方向；不要连续同景别同机位。远景/全景只交代必要空间，近景/特写承担表演与信息落点。
- 连续对白优先在同一镜内完成一轮交锋；必须切时，切在攻守转换、听者反应、可见动作或插入物上，不能按句号来回正反打。一句话不拆到两镜。
- 新场次首镜先交代空间或接住上一场的动作：用建立镜、插入镜、匹配剪辑或 `scene.transition.in`，不直接跳进近景对话。
- 同场保持主轴线与人物左右关系；跳轴要写 `axisChangeReason`，且是有意剪辑。

## 空间与入场

- `space.layout` 写清人物、家具、门窗与通道的相对位置；`space.present` 列出本场在场人物；`space.entrances` 列出入口位置。
- 每镜写 `blocking / facing / eyeline / interaction`；多人物或对话镜不得留空。
- 新角色必须有入口动作并标 `entrance:true`，或已列入 `space.present`；不允许上一镜没有、下一镜突然出现。
- 同一角色在一个画面里只出现一次；同场左右关系不得无理由翻转。

## 角色一致性

- `appearance` 固定六槽：脸型五官、发型、体型、内层服装、外层服装、配饰/标志物；另记 `标志色` 与 `剪影`（常穿色、常持物、发型轮廓）。跨镜逐字沿用同一段锚点，不换同义词、不增删衣物层次，标志色与剪影不漂移。
- 每场 `wardrobe` 锁定本场服装；内层服装不随镜变化，外层变化必须写入 `continuity.characters[].changes` 并补对应参考图。
- 道具卡写清材质、尺寸参照与初始磨损；材质、比例与主色跨镜不换。状态变化（摔坏、沾血、打开）写入 `continuity.props`，并补对应状态的参考图。
- 脸、发型或内层服装在视频或自动截取的首尾帧里发生明显变化，回退到角色参考与场景定场图重生成该镜，不带着错误继续。

## 连续性

- 同场、同机位轴线、动作或时间连续的相邻镜标 `continuity=chain`；上一镜视频自动截取的尾帧优先作本镜首帧，只有通道 `referenceAudioWithFrames=false` 且带音色参考时（如百炼 HappyWan 原生带声）才把该尾帧改作参考图，不预生成本镜首帧。`referenceAudioWithFrames=true` 的通道（如 FreeVideo）可同时传音色参考与首帧。`chain` 最多连一跳；长动作优先放同一镜，或用通道原生续写（`continueFromJobId`）、干净关键帧（首+中+尾）或参考视频保持动作连贯，不反复把压缩尾帧转成下一镜首帧。
- 同场但有意切镜标 `match`；用上一镜尾帧作参考图重新构图，不强行当首帧。同场转身、跳轴、换角度但空间、光线、服装未变也归 `match`。
- 换景、换装、时间跳跃或跨场用 `cut`，按剧本独立生成，不接上一镜。
- 写下一镜提示词前先看上一镜尾帧：空间、主光、服装、在画人物（含无台词背景人物）逐项承接；仍在场的人写清位置并绑定参考，离场写明。尾帧仍有空间锚定价值时，即使不作首帧也放进参考图。
- 每镜视频必须带场景定场图与出场角色四视图；缺任一项或四视图不齐阻断，不允许纯文本或只带单类参考。
- 视频登记后自动截取首尾帧；逐镜提交前重新 `project_export` + `plan-build` 刷新上一镜尾帧，再运行 `video-jobs`（可传 `shotKeys` 只算本镜），自动决定本镜接上一镜尾帧还是新开镜头；`continue_from` 只用于同一镜头内的不间断长镜，不用于换镜。
- 素材引用统一走结构化 `references`（`kind` 为 image/video/audio/keyframe，带 `role`、`target`、`name`）和通道能力判断；业务提示词只写语义标签，模型专有标签（FreeVideo 的 `<Picture N>`/`<Audio N>`、其它模型的 `@Image1`/`@Audio1`）由应用标签适配器按当前通道 `capabilities.tagSyntax` 确定性生成，作者不手写编号。声音归属由 `[[台词:台词ID|说话人]]` 的业务绑定写出，适配器按通道语音协议生成标签与时间声明；应用不自动追加 Voice casting 或「只允许列出的说话人/每句只念一次/其他人静默」等全局规则；群戏、争吵与背景人声按剧情自然写。

## 创作门槛

- 先过五关：故事核、集纲、场价值、镜头语法、人味；`story-lint` 无 error 才能写回与生成。
- 场价值 `valueIn` 与 `valueOut` 必须不同；镜头必须有 purpose、coverage、axis、startState、endState。
- 每个说话角色有 `voiceSpec` 对象与音色参考音频（或明确例外）；有台词的镜头有 `dialogueAction`；整体剧本由 `script-compose` 从镜头数据合成。
- 诊断与改稿分角色：诊断只开单（位置、问题、原因、建议、优先级、severity），编剧执行才改 `production.json`；同一个人不得既改稿又给自己终审。
- 诊断单落在 `reports/script-audit.json`，决策落在 `reports/diagnosis-decisions.json`；`accepted/pending` 仍会阻断，`rejected` 必须写理由且只对非阻断项有效，人工阻断项必须修掉。
- 出图、配音、视频之前必须 `script-audit verify:true` 通过（`gate=ready`），且报告 `scriptHash` 与当前 `plan.script` 一致；改过剧本就重新合成、重新诊断。
- 可分镜性逐镜成立：谁在哪、做什么、观众怎么看到、时间怎么分、信息靠什么载体；心理与旁白不能替代可见动作。
- 台词、动作、画外音三选一：情绪与心理变化先落到动作、表情、视线、道具或对方反应；确需画外音（电话录音、广播、片中叙述装置）时补 `shot.narration = {type: diegetic|narrator, source, carrier}` 并在诊断中确认。`narrator` 只用于本身有叙述装置的片子，不用来救场；没有 `narration` 字段而出现旁白/心声，按阻断处理。
- 短剧单句以 12–28 字为主；超过 42 字按换招、动作或反应拆，不按字数硬切。台词行只写可配音的话，不写“他心想”“镜头拉近”这类叙述。
- 每个镜头写 `production.cost` 与 `flags`；高成本镜头必须有叙事理由，否则先拆镜或简化。
- 配音前跑 `script-audit`；有 AI 味提醒先逐条判断，不把解释、情绪直说和均匀句长直接带进成片。
- 出图前跑 `continuity-lint`；角色外貌、语言、服装、道具与地点状态要有台账和变化理由，场次契约、服装台账与左右关系不得与镜头冲突。
- 后配模式每句尽量写 `startMs`；`tts-lines` 按起点补前导静音，成片前核对第一次可见张嘴与第一句出声，时间差超过约 0.2 秒要修正。

## 后期口径

- 每镜必须有入出点与转场决策并保存进装配；全时长硬切直接拼不算成片。出点落在动作或台词收尾后 0.3–0.6 秒，入点去掉起幅空等 0–0.5 秒；台词说完前不切；`outMs - inMs ≥ 500`。
- 转场：同场同轴线硬切；时间跳跃或换场 dissolve 300–500ms 或 fade；首镜 fade 350ms；转场时长 100–1500ms；不连续叠化，不用叠化掩盖接不上。
- 字幕按 `dialogue.startMs` 与每句音频时长计时，与语音起止差 <0.2 秒；按镜头时长均分只作无计时数据时的兜底并标注；无台词镜头不写字幕。
- 响度归一约 -16 LUFS、真峰值 -1.5dB；`timeline_mixdown` 与装配总长差 <200ms；有声音设计的场次必须有环境声/音乐/音效轨，只有台词轨要在汇报里写明。

## 执行边界

- 只有成批/整库删除素材、删除项目需要先问用户；选声、造声、配音、生图、生视频、拼片、打包自行执行。
- 不伪造档案 ID、素材 ID、文件路径或成功状态。
- 语音通道先试合成一条参考音频；不要在同一条产线里按镜头切换通道。必须换通道时整条重跑并重建 `voice-map.json`。
- 同类失败第 2 次不得原样重试；第 3 次中止并报告卡点。
- 每完成一批动作更新 `run-state`；不重做已完成项。
- 异步任务（分析、关键帧队列等）后若确实还要继续同一流程，可安排本回合结束后自动续跑并等待任务完成；续跑只覆盖用户本轮要求范围内的收尾或后续步骤，不扩大到未点名的镜头或阶段；需要用户拍板或审批时不要自动续跑。

## 质量门槛

- 台词 id 全局唯一且带 `shotKey`；合并轨的 `speechEndSec` 不超过镜头时长，超出先拆镜、删字或后移镜头。
- 同场镜头时长不是平均分配；快节奏场不出现拖沓长镜。
- 说话人使用 cast 全名；台词逐字保留。
- 视频提示词只写画面与声音事件，不写“生成视频”；静音后配模式不写可辨对白，原生带声模式按模块 8 写说话人台词。
- 同场空间、光线方向、服装连续；同角色跨镜外貌与内层服装一致；人物不从画外凭空出现。
- 每镜提交前核对：提示词含本场服装、站位视线与起手落点；画面里出现的角色都已绑定 `castId`，项目镜头 `refs` 带对应参考图。
- 所有回填路径来自实际写回的结果，不手拼。

## 自主与失败

- 模型、额度、GPU、文件缺失如实报告；不静默兜底，不伪造成功。
- 生图失败重试一次；视频失败先看本机尺寸与秒数限制，降档后重试一次；仍失败保留记录。
- 没有 FFmpeg 时只交付“画面成片 + 每镜台词 WAV”，不声称已混音。
