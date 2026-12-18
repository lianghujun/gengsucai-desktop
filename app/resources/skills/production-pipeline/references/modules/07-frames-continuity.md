# 模块 7：视频优先与首尾帧连续性

**适用**：镜头视频的起始帧选择、连镜、同场切镜、首尾帧回看与剪辑工作台衔接。
**前置**：本片用到的每个角色必须已生成 `head/front/side/back` 四视图并写入 `assets.characters`，每个有镜头的场次必须有空镜定场图并写入 `assets.scenes`；缺任何一项时 `video-jobs` 直接阻断并列出缺失。参考图未齐时回模块 6 补齐，不要用单张正面图、拼图或纯文字空间描述顶替。
**读**：`references/prompts/首尾帧.md`、`references/prompts/镜头视频.md`、`references/constraints.md`。

## 核心变化

不再为镜头预生成首帧、尾帧图片。每镜直接按剧本生成视频；视频登记时由 `shot_result_add` 自动截取首帧与尾帧并写回 `firstRel/lastRel`。首尾帧仍然保留，但它们是视频结果的产物，用于连镜判断、剪辑工作台预览与连续性审计，不再是视频生成的前置输入。计划里的 `firstFrame`/`lastFrame` 预生成设定已废弃；`frames.first/frames.last` 只记录 `plan-build` 从项目快照读到的自动截取路径。

**每镜视频都必须带场景定场图与出场角色四视图**；这是硬输入，不因“有首帧”或“接上一镜”而省略。四视图不齐直接阻断；首帧只解决画面起点，不解决身份与空间。

## 起始帧路由

`video-jobs` 读取计划里的 `continuity`、上一镜是否已有自动截取的尾帧、`audioMode` 与通道能力 `referenceAudioWithFrames`，逐镜决定起点：

| continuity | 条件 | 路由 | 起始方式 |
| --- | --- | --- | --- |
| `chain` | 上一镜有尾帧，且首帧可用（`post`、`native` 无音色参考、或通道 `referenceAudioWithFrames=true`） | `chain-first` | 上一镜尾帧作本镜 `media.first`；`native` 时音色参考与首帧同时传 |
| `chain` | 上一镜有尾帧，`native` 带音色参考且通道 `referenceAudioWithFrames=false` | `chain-reference` | 不传首帧；上一镜尾帧作参考图，按新镜头生成，保留原生声与音色参考 |
| `chain` | 上一镜尾帧未截取 | `chain-new` | 按剧本新开镜头，带场景与角色参考；警告连续性无像素级保证 |
| `match` | 上一镜有尾帧 | `match-reference` | 上一镜尾帧作参考图，换景别/角度重新构图 |
| `match` | 上一镜尾帧未截取 | `match-new` | 按剧本新开镜头，带场景与角色参考 |
| `cut` | 任意 | `new-shot` | 换景、换装、时间跳跃或跨场，按剧本新开镜头 |

`referenceAudioWithFrames` 从 `media_route_list kind=video` 的当前通道 `capabilities` 读取：为 `true` 时传 `true`；为 `false` 或未传时按 `false` 处理，`native`、`chain` 且本镜有说话角色与上一镜尾帧时 `video-jobs` 会告警。通道能力决定 `chain` 是接首帧还是改参考图，不按平台名单猜。

未写 `continuity` 时，场次第一镜与跨场镜头默认 `cut`，同场后续默认 `match`。只有动作、时间、机位真正连续才写 `chain`；有意硬切不要标 `chain`。

判断顺序：

1. 先看剧本是否明确换景、换装、时间跳跃或跨场；是则 `cut`，不接上一镜。同场转身、跳轴、换角度但空间与光线未变，归 `match`。
2. 同场、同一动作未完成、机位未换，才 `chain`。
3. 同场但换景别、换角度、切反应，写 `match`；上一镜尾帧只作参考，不强行当首帧。尾帧仍有空间锚定价值时保留参考。
4. 上一镜尾帧缺失时，不伪造尾帧、不把上一镜首帧静默当尾帧；按新镜头生成并保留警告。
5. 下一镜提示词定稿前先看上一镜尾帧：空间、主光、服装、在画人物（含无台词背景人物）逐项承接；仍在场的人写清位置并绑定参考，离场写明。

## 参考图规则

- 场景定场图：每镜必带，来源 `scene.sceneCastId` 或 `shot.video.references` 中的 `kind=scene`；同一场所有镜头共用一张空镜定场图。
- 角色参考：按本镜台词、动作、`state.start` 与 `kind=cast` 引用收集；每个出场角色一张，按景别与朝向选视图。
- 道具参考：只在道具特写或剧情关键物出现时带，不塞满全景。
- 参考图总数超出通道上限时，按“场景 > 主要角色 > 次要角色 > 道具”取舍并明确告警；不得静默丢掉场景图。
- 有首帧时也不过滤场景参考；首帧来自上一镜时，场景仍然要带，防止链式误差累积。
- 参考图只锁身份、道具与空间；动作、朝向、构图由提示词决定，不把参考图里的站姿复制进新镜头。

## 自动截取与逐镜刷新

- `shot_result_add` 登记视频后，用已登记 FFmpeg 抽取首帧（0s）与尾帧（`-sseof -0.12`，失败回退 `-0.5`），文件写入项目 `ai-projects/<projectId>/frames/`，并更新该镜 `firstRel/lastRel`。
- `plan-build` 会把项目快照的 `firstAbs/lastAbs` 写进计划 `frames.first/frames.last`；`video-jobs` 未收到 `assets.frames` 时自动读取这些绝对路径并校验文件存在，接龙不需要手拼相对路径，也不要用不存在的路径占位。
- 逐镜生成时必须先刷新再算下一镜：每完成一镜并 `shot_result_add` 登记抽帧后，重新 `project_export` + `plan-build`，再对下一镜运行 `video-jobs`（可传 `shotKeys` 只算本镜）。不要一次算完全部镜头再逐个提交，否则后续镜头拿不到上一镜刚截取的尾帧，`chain` 会错误落入 `chain-new`。
- 抽取成功时，剪辑工作台、镜头详情与后续 `video-jobs` 直接读到新帧；不需要手工 `shot_frame_apply`。
- 未登记 FFmpeg 时，视频结果仍登记，但会给出警告且不写首尾帧；先补 FFmpeg 再重新登记该结果或人工 `frame-extract`。
- 抽帧失败（视频损坏、容器时间轴异常）时保留视频结果，记录警告，不伪造帧文件；必要时人工 `frame-extract` 后写回。
- 剪辑工作台以镜头当前 `firstRel/lastRel` 做预览与连续性审计。切换 take 并保存工作台后，主进程按所选视频 take 自动重抽首尾帧；未登记 FFmpeg 或抽帧失败时解除旧帧引用并留警告，不用旧 take 的帧冒充新 take。
- 新视频结果登记后，工作台自动把该结果设为当前 take，避免结果、首尾帧与所选 take 脱节。
- 首尾帧不作为素材入库；删除镜头结果时同步清理对应帧文件的逻辑按项目清理执行，不手工删库。

## 步骤

1. 确认四视图与每场定场图已写入 `assets`；缺图先回模块 6。
2. 导出项目快照并运行 `plan-build`（首镜前一次；此后每登记一镜补跑一次），让计划里的 `frames` 跟上刚自动截取的尾帧。
3. 对当前镜运行 `video-jobs`，传 `assets`、`shotKeys:[本镜 key]`、`outlineIds`、`resolution`、`audioMode`、`referenceAudioWithFrames`（从当前通道 `capabilities` 读，仅 `true` 时传 `true`）；读取返回的 `jobs`、`blocked`、`warnings`。
4. 对 `blocked` 镜头补场景或角色参考，不绕过；禁止改走纯文本视频。
5. 按 `startMode/startReason` 逐镜提交视频：一次只提交一镜，等结果回注并 `shot_result_add` 登记、首尾帧写回后再提交下一镜，禁止批量提交；传 `video-jobs` 的整份 `args`（含 `media` 场景与角色参考）。`chain-first` 确认 `media.first` 是上一镜尾帧且 `media.references` 仍含场景与角色；`chain-reference` 确认上一镜尾帧在 `media.references` 且未传首帧。
6. 视频完成后 `shot_result_add` 登记，自动截取首尾帧；看一次结果与首尾帧，确认人物、空间、服装、光位没有跳变。
7. 下一镜先重跑 `project_export` + `plan-build` 刷新上一镜尾帧，再跑 `video-jobs` 生成该镜参数；写下一镜提示词前先看该尾帧，承接空间、光位、服装与仍在场的背景人物，需要时先 `outline_shot_update` 改组写回。每完成一镜把任务 ID 写入 `run-state.done.videos`，不靠任务号代替尾帧。
8. 更新 `run-state.done.frames` 与 `run-state.done.videos`；两项按视频登记结果记，不按预生成图片记。

## 完成条件

- 每镜视频都带场景定场图与出场角色四视图；
- 同场连续镜的提示词承接上一镜尾帧的空间、光线、服装与仍在场的人物，背景人物点名并绑定参考；
- `chain` 镜头优先使用上一镜自动截取的尾帧作首帧；只有通道 `referenceAudioWithFrames=false` 且带音色参考时改作参考图并明确告警；`true` 时首帧与音色参考同时提交；
- `match` 不重复生成首帧，`cut` 不强行接上一镜；
- 每镜提交前重新刷新计划与 `video-jobs`，链式镜头的首帧来自上一镜刚自动截取的尾帧；
- 每个视频结果都有自动截取的首尾帧，或明确记录 FFmpeg/抽帧失败；
- 剪辑工作台能读到最新首尾帧，连续性审计无未解释的跳变；
- 没有为镜头预生成首帧/尾帧图片，也没有把纯文本视频当兜底。
