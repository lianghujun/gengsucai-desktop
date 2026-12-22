# 外部视频平台接入：能力矩阵与 Bridge 设计

状态：MCP/CLI/API 三通道适配器已实现并接入 Agent；百炼 Token Plan 的图片、视频、语音 API 已接入，视频默认模型为 `happywan`；官方端点仍需真实付费账号逐项验收。

## 1. 范围与原则

- 面向平台：百炼（Token Plan）、即梦、可灵、Vidu、海螺。先确认官方接口与条款，再决定接入方式。
- 默认本地优先：平台调用由用户本机发起，不经过我方服务器；不上传素材到未知中转服务。
- 平台能力以官方接口与条款为准，按接口确认与设计评审接入。
- 所有外部动作受 Agent 访问档位约束：平台提交、额度与状态查询、平台调用在每次询问与自动审批档执行前确认，完全访问档不审批。
- 结果回收：图片与视频结果都登记为镜头结果，不进入素材库；语音结果落会话工作区，用于角色音色参考，不回填镜头音轨。

## 2. 能力矩阵（截至 2026-12，需逐项复核）

| 平台 | 官方 API | 认证 | 任务模型 | 主要能力 | 当前结论 |
|---|---|---|---|---|---|
| 百炼（Token Plan） | 阿里云百炼个人 Token Plan（`token-plan.cn-beijing.maas.aliyuncs.com`）；另有 `bailian-cli`（`bl`）命令行 | API Key（`Bearer sk-sp-...`）或 CLI 登录态 | 图片同步返回；语音同步返回；视频异步提交 + 查询；CLI 为同步执行并直接下载文件 | 文生图/参考图生图、文生视频/图生视频/首尾帧/参考图/视频/音频生视频、语音合成 | 已接入 API 与 CLI；视频默认 `happywan`，模型与端点按 Token Plan 文档，结果 URL 有效期短，需及时下载 |
| 即梦 | 火山引擎开放平台提供同源模型接口，部分视频接口文档处于下线/更新中 | 火山引擎签名鉴权，企业/资源包 | 异步提交任务 + 查询 | 文生视频、图生视频（首帧/首尾帧）、数字人 | 有官方 API，但版本与可用性需按账号与地域确认；优先走火山引擎官方文档 |
| 可灵 | 官方开发者平台已开放视频/图像 API，并提供官方 MCP/CLI | API Key（Bearer）或 AccessKey/SecretKey 派生 JWT | 创建任务 + 轮询查询 | 文生视频、图生视频、首尾帧、动作控制、音频 | 官方 API 与 MCP/CLI 均已提供；MCP/CLI 仅支持个人工作区付费积分 |
| Vidu | 开放平台 API（platform.vidu.cn） | API Key / Token 鉴权 | 异步任务 + 查询 | 文生视频、图生视频、参考生视频、首尾帧、数字人 | 官方 API 已确认；单次约 3–16 秒，具体模型与价格需按账号复核 |
| 海螺（MiniMax） | 开放平台 API（platform.minimaxi.com） | API Key | 异步任务/查询 | 文生视频、图生视频、首尾帧、主体参考、音频 | 官方 API 已确认；文本/语音/视频/音乐分 endpoint，需按账号开通 |

> 说明：平台接口、模型版本、价格与条款变化很快。实现前必须重新核对官方文档与账号实际权限，不能以上表作为接入承诺。Vidu、海螺已确认存在官方开放平台 API，仍需在账号维度核对具体模型、配额与商用条款。百炼 Token Plan 使用个人计划端点与 `sk-sp-` 密钥，不能与百炼通用 DashScope 密钥或端点混用。

## 2.1 平台选择的归属

- 平台不进入项目设置：`ai_projects` 不存平台字段，项目只保留类型、画幅、分辨率与制作配置。
- 平台在提交时由媒体通道确定：`media_route_list` 列出图片、视频、语音三类通道（模型 / MCP / 接口）；项目通道在制片工作台顶栏通道菜单选择，素材库与新项目沿用设置页全局默认。`media_generate` 只带 `kind`（`image` / `video` / `audio`）与目标，通道 ID 由运行时解析，Agent 不能绕过配置直接点名供应商；斜杠命令与技能只描述目标，不绑定服务。
- 同一平台可有图片、视频、语音多条能力；结果按 `kind` 落盘与登记，不混用。
- 素材包按通用 profile 导出；平台专属提交参数由平台接入层在提交时生成。

## 2.2 生图与生视频的默认行为

`media_generate` 的平台默认值只在传入 `shotId` 时从当前镜头与项目推导；不传 `shotId` 时必须显式给提示词与素材。

| 输入 | 默认来源 | 说明 |
|---|---|---|
| 提示词 | `shot.positivePrompt` | 不传 `shotId` 时为空则报错，不拼平台模板 |
| 时长 | `shot.durationMs / 1000` | 仅视频；未给则交给平台默认，成片前需核对 |
| 分辨率 | 项目 `resolution` | 只允许 `720P` / `1080P`，不接受像素或 MP 档 |
| 画幅 | 项目 `aspectRatio` | 与分辨率分开传，宽高由适配器推导 |
| 首帧 | `firstFramePath`/`media.first` > `firstFrameAssetId` > 自动承接上一镜尾帧 > 镜头 `firstRel` > 镜头源图片素材 | 视频绑定 `shotId` 且未显式给首帧/尾帧/参考媒体时，按 `continuity` 与通道 `referenceAudioWithFrames` 自动接上一镜自动截取的尾帧（`chain` 作首帧、`match` 作参考；`false` 且带音色参考时 `chain` 改参考图）；`includeShotFrames=true` 才带本镜 `firstRel`（图片默认开启），并回退到源图 |
| 尾帧 | `lastFramePath`/`media.last` > `lastFrameAssetId` > 镜头 `lastRel` | 只在有 `shotId` 且 `includeShotFrames=true` 时取本镜 `lastRel`（视频默认关闭，图片默认开启） |
| 参考图 | 无 | 显式传 `referenceAssetIds` / `referencePaths` / `referenceUrls` / 结构化 `references kind=image`；绑定 `shotId` 时自动带本镜引用的场景、人物、道具参考图（`includeCastRefs=false` 可关），视频强制带场景定场图与出场角色参考图 |
| 参考视频 | 无 | 不默认启用，只认显式 `referenceVideoPaths` / `referenceVideoUrls` / 结构化 `references kind=video`；不传就完全不带，参考视频按素材时长计费，不做任何自动推导 |
| 参考音频 | 无 | 显式 `referenceAudioCastIds`（项目角色音色参考音频）、`referenceAudioUrls` 或结构化 `references kind=audio`；镜头有台词时自动带台词说话人的音色参考（显式给参考音频时不自动追加），按合并后实际音频顺序换算 `<Audio N>`，FreeVideo 参考生成在 `subject_definitions` 声明 `<Audio N> is the voice-timbre reference for <Subject N> (S#)` 并在 `retention_analysis` 写 `<Audio N>: reference - ...`。参考音频前 6 秒至少 4 秒本人连续说话、开头无音乐；它只提供音色与声音风格，实际台词与说话人对应必须写进提示词，不能把参考音频当台词轨 |
| 关键帧 / 续写 | 无 | 结构化 `references kind=keyframe`（`frame=first/last/middle`，`atMs`）或 `middleFrames` 映射支持通道的中途关键帧（FreeVideo `media.middle` 需同时有首尾帧）；`continueFromJobId` 映射 `continue_from`（FreeVideo，与首尾帧/中途帧互斥），`firstFrameReference` 映射 `first_frame_reference`；不支持该能力的通道忽略并在说明中标注 |

- **百炼 API 直接接受本地图片**：首尾帧、参考图与参考音频在提交前编码为 `data:` 内联数据，不需要公网 URL，也不使用第三方中转；生图按单张原始文件 7MB、视频按 30MB 校验（Base64 会放大约 4/3），超限明确报错。其他 API 通道仍只接受公网 URL，本地路径会直接报错；CLI 通道可直接使用本地文件。
- **批量提交不改变参考链**：同一视图的多个角色/道具可用 `batch` 一次提交，内部并发最多 3 个，一次审批；单个角色的四视图仍逐视图提交，下一视图只能引用上一视图已落地的结果。
- **能力清单**：`media_route_list` 返回每条生成通道的 `capabilities`，是视频制作流水线判断原生带声与引用写法的依据：`nativeAudio` 表示通道可原生带声，`nativeAudioModels` 列出支持模型，`referenceAudio` 表示可用项目角色音色参考音频，`referenceAudioWithFrames` 表示参考音频能否与首尾帧同时使用（`true` 可同用，`false` 不可同用）；`referenceKinds` 列出可收的素材类型（image/video/audio/keyframe），`maxReferences` 是张数上限，`tagSyntax` 是适配器生成的通道参考标签写法（image/video/audio，如 FreeVideo `<Picture {n}>` / `<Audio {n}>`、即梦 `@Image{n}` / `@Audio{n}`，没有标签则为 null；作者只写业务标签 `[[场景/人物/道具/台词:...]]`，不手写编号标签），`voiceBinding` 为音色绑定方式（`tag`/`subject`/`none`），`keyframes` 为 `{max, middle, timed}`，`continuation` 表示支持原生续写。当前声明：FreeVideo 为 `<Picture {n}>` / `<Audio {n}>`、32 路参考、`voiceBinding=tag`、5 关键帧（支持中途且带时间点）、`continuation=true`，百炼为 50 路参考、无标签、`voiceBinding=none`、仅首尾帧、`continuation=false`，即梦为 `@Image{n}` / `@Audio{n}`、15 路参考、`voiceBinding=tag`，可灵/Vidu 按保守能力声明。`platform_list` 只作厂商账号与接入诊断，不用于媒体能力判断。
- **参考生视频与首尾帧的互斥按通道能力处理**：HappyWan 的帧控制模式（`first_frame` / `last_frame`）与参考生视频模式（`reference_image` / `reference_video` / `reference_audio`）互斥，参考素材之间可自由组合；官方依据：阿里云百炼《HappyWan 视频生成 API 参考》“素材组合”一节写明首帧/尾帧与参考图/参考视频/参考音频不能同时传入，混传会返回 `The two modes are mutually exclusive. Do not pass reference_xx and first_frame/last_frame at the same time.`（<https://help.aliyun.com/zh/model-studio/happywan-video-generation-api-reference>）。应用侧：HappyWan 的 `referenceAudioWithFrames=false`，`native` 带音色参考时 `chain` 自动把上一镜尾帧改作参考图，不传首帧；若调用方仍显式传入首帧/尾帧且同时有参考媒体，百炼提交层会保留参考图、移除首尾帧并返回警告；视频默认不自动带本镜旧首尾帧。
- **生图默认跟随镜头首帧**：不传 `shotId` 或镜头没有首帧/源图时才是纯文本；有首帧就带首帧。参考图仍只认显式传入。百炼图片把首帧与参考图都放入 `content` 的 `image` 项，不发送负向提示词。
- **生视频默认逐镜直出**：不预生成首尾帧，默认不带本镜旧首尾帧（只有 `includeShotFrames=true` 才带）；绑定 `shotId` 且未显式给首帧/尾帧/参考媒体时，按该镜 `continuity` 与通道能力自动接上一镜自动截取的尾帧（见上表），结果登记后由 `shot_result_add` 自动截取首尾帧；参考视频不默认启用。`chain` 尾帧接首帧最多连一跳：每条视频有损编码，反复把压缩尾帧解码再作为下一镜首帧会让压缩、色偏与清晰度损失逐跳叠加，第二跳起自动改参考图重新构图；长动作优先放同一镜，或用支持的原生续写 `continueFromJobId`、干净关键帧或参考视频保持连贯。结构化 `references` 按当前通道能力映射：FreeVideo 支持图片/视频/音频/关键帧与续写，百炼视频支持参考图/视频/音频（本地图片内联，参考视频仅 URL），即梦 CLI 支持多模态 `@Image/@Video/@Audio` 与首尾帧。各平台实际接收能力如下：

| 平台 / 模型 | 首帧 | 尾帧 | 参考图 | 参考视频 | 参考音频 | 备注 |
|---|---|---|---|---|---|---|
| 百炼 `happywan`（默认） | `first_frame` | `last_frame` | `reference_image` | `reference_video` | `reference_audio` | 帧控制与参考生视频**互斥**；参考视频不默认启用，仅显式传入才发送 |
| 百炼 `wan3.0-video` | `first_frame` | `last_frame` | `reference_image` | 不支持 | 不支持 | 非默认；传参考视频/音频会明确报错 |
| 可灵 | `image` | `image_tail` | 不支持 | 不支持 | 不支持 | 参考图不会发送 |
| 海螺 | `first_frame_image` | 不支持 | 不支持 | 不支持 | 不支持 | 只接首帧 |
| Vidu | `images[0]` | `images[1]` | 不支持 | 不支持 | 不支持 | 首尾帧同传 |
| 即梦 API | `image_urls[0]` | `image_urls[1]` | 不支持 | 不支持 | 不支持 | 参考图仅 CLI 的 `multimodal2video` 支持 |

### 百炼 HappyWan 参数映射

- 模型默认 `happywan`；Token Plan 端点与鉴权不变（`Bearer sk-sp-...`、`X-DashScope-Async: enable`、`GET /api/v1/tasks/{task_id}`）。
- `input.media` 按模式二选一：
  - 帧控制模式：`first_frame` / `last_frame`，`reference_task_type=auto`；
  - 参考生视频模式：`reference_image` / `reference_video` / `reference_audio`，三者可自由组合，`reference_task_type=reference`。
- `parameters`：`resolution` 只传 `720P` / `1080P`；`ratio` 取项目画幅；`duration` 取镜头时长（2–45 秒，未给则交给平台智能时长）；HappyWan 默认 `audio=true`，随画面生成对白、音效与音乐，不再因为没传参考音频而输出无声视频；`watermark=false`。
- **参考视频不默认启用**：只有 `media_generate` 收到 `referenceVideoUrls` 才会发送 `reference_video`。参考视频按素材时长计费，不从镜头结果、素材库或项目设置自动推导；不传就是完全不带。
- **参考音频来源**：应用素材库只有图片与文本，没有音频素材；可接入的是项目角色音色参考音频（`referenceAudioCastIds`，来自个体基础音色参考音频或 `cast_voice_set` 导入的音频）和外部音频 URL（`referenceAudioUrls`）。角色音色参考音频在本地只支持 wav / mp3、单文件不超过 15MB；适配器读文件后转 Base64 发送，不把 Base64 写入任务记录。
- 参考视频只支持公网 URL 或 OSS 临时 URL（不支持 Base64、没有本地视频素材）；参考图支持公网 URL、OSS 临时 URL 与本地图片内联，最多 50 张；参考视频最多 10 段、总时长不超过 45 秒，参考音频最多 10 段、总时长不超过 45 秒。
- 帧控制模式与参考生视频模式不能混用；需要角色/场景参考时，该镜不要同时传首尾帧，或改用支持参考图的其它通道并在计划里记录取舍。
- **原生带声 + 角色音色**：HappyWan 同时启用 `audio=true` 与 `reference_audio` 时仍属于参考生视频模式，不能传首尾帧。视频制作流水线的 `native` 模式因此用 `referencePaths` 传角色/场景图或上一镜尾帧，台词写进提示词；需要严格首尾帧控制时改用支持首尾帧与参考音频同传的通道（如 FreeVideo，`referenceAudioWithFrames=true`）。

## 3. Bridge 是什么

Bridge 是应用与外部平台之间的**本机中转层**，不是云服务：

- 应用产出素材包 → Bridge 读取 → 按平台接口上传/提交 → 轮询任务 → 下载结果 → 登记为镜头结果。
- 复用用户自己的登录态或官方密钥；密钥用 `safeStorage` 保存，不写日志。
- 实现形态按平台能力选择：
  1. **官方 API/CLI 适配器**：有稳定官方接口时优先，参数固定，不拼 shell。
  2. **浏览器扩展 + 本地消息通道**：官方无 API 或受条款限制时，用用户可见的网页操作完成上传与结果下载；扩展只做用户触发的动作。
  3. 二者组合：API 提交任务、扩展兜底登录与下载。

## 4. 账号级配额复核（2026-12）

- Vidu：未提供公开的账户余额查询接口；任务查询响应带本次 `credits` 扣减，余额需在 `platform.vidu.cn` 控制台查看。适配器保留任务响应原文，不推断余额。
- 海螺（MiniMax）：视频 API 不提供余额接口；控制台「账户管理 → 余额与账单」查看。`token_plan/remains` 只适用于 Coding Plan，不用于视频额度。
- 可灵：MCP/CLI 消耗个人工作区付费积分；CLI 通道用 `kling account` 查询，MCP 有 `query_membership_and_credits` 工具，两者都失败时提示控制台。
- 即梦：火山引擎资源包/按量计费，在费用中心查看；无统一余额接口。
- 百炼 Token Plan：不提供余额查询接口；`platform_quota` 只返回控制台路径，提示查看 Token 用量与套餐余量，不生成数字。
- 结论：`platform_quota` 在无额度工具时只返回控制台路径，不生成数字；任何估算费用必须标注来源。

## 5. 接口确认清单（每个平台逐项签收）

1. 官方文档版本与更新时间；账号/地域/白名单限制。
2. 鉴权方式：API Key / AK-SK 签名 / OAuth；配额、并发、限流。
3. 支持输入：文本、首帧、首尾帧、参考图/视频、音频；文件格式与大小。
4. 输出：时长、分辨率、帧率、音频、格式；结果 URL 有效期。
5. 任务接口：提交、查询、取消、失败码与重试策略。
6. 计费：按次/按秒/资源包/积分；失败是否扣费。
7. 条款：是否允许自动化/插件；商用与二次分发限制；内容审核规则。
8. 结果回收：下载鉴权、防盗链、跨域与本地保存限制。
9. 是否提供官方 CLI；CLI 参数、退出码、并发与日志。
10. 数据边界：上传素材是否用于训练、保留周期、删除机制。

## 6. 适配器设计

统一内部接口（主进程）：

```ts
interface PlatformAdapter {
  id: 'bailian' | 'jimeng' | 'kling' | 'vidu' | 'minimax'
  submit(input: PlatformSubmitInput): Promise<PlatformTaskResult>
  status(taskId: string): Promise<PlatformTaskResult>
}
```

- 实现位置：`src/main/platforms.ts`（通道分派与密钥）与 `src/main/platform-adapters.ts`（API/CLI 适配）。
- Agent 工具：`media_route_list`、`media_generate`、`media_status`，以及只读的 `platform_list`、`platform_quota`；平台提交、查询与平台 MCP 调用由应用内部执行器完成。结果登记用通用工具 `shot_result_add`。
- API 端点（已实现）：
  - 百炼 Token Plan（`Authorization: Bearer sk-sp-...`）：
    - 图片：`POST /api/v1/services/aigc/multimodal-generation/generation`，同步返回图片 URL；`size` 按画幅换算，默认 `qwen-image-3.0-pro`。
    - 语音：`POST /api/v1/services/audio/tts/SpeechSynthesizer`，同步返回音频 URL；默认 `qwen-audio-3.0-tts-plus`，`voice` 默认 `longanhuan_v3.6`。
    - 视频：`POST /api/v1/services/aigc/video-generation/video-synthesis`，带 `X-DashScope-Async: enable`；`GET /api/v1/tasks/{task_id}` 查询；默认 `happywan`，首尾帧控制与参考生视频互斥，参考视频不默认启用、显式传 URL 才发送，参数按 2.2 节映射。
  - Vidu：`POST /ent/v2/text2video`、`POST /ent/v2/img2video`（`Authorization: Token`），`GET /ent/v2/tasks/{id}/creations`。
  - 海螺：`POST /v1/video_generation`、`GET /v1/query/video_generation?task_id=`、`GET /v1/files/retrieve?file_id=`。
  - 可灵：`POST/GET /v1/videos/text2video|image2video`；密钥为 API Key 或 `AccessKey:SecretKey`（后者派生 HS256 JWT）。
  - 即梦：火山引擎 V4 签名，`Action=CVSync2AsyncSubmitTask` / `CVSync2AsyncGetResult`，密钥为 `AccessKey:SecretKey`。
- CLI 契约：
  - 可灵官方 CLI：`kling text_to_video|image_to_video --model … --quiet` 提交，`kling query_tasks <generationId> --quiet` 查询，解析 `generationId` / `status` / `works[].url`；额度用 `kling account --quiet`。
  - 即梦官方 CLI：`dreamina text2video|image2video|frames2video|multimodal2video --prompt … --poll=0` 提交，`dreamina query_result --submit_id=…` 查询；读取 `submit_id` / `gen_status` / `result` / `fail_reason`，额度用 `dreamina user_credit`。会员内测，仅合法登录态，不把退出码当成功。
  - 其他平台不显示 CLI。
- 通道矩阵：通道以用户在设置 → 能力 → 生成通道下添加的 `mediaChannels` 为准，所有通道平铺一张列表，顶部「＋ 添加通道」，行内开关启停、共用添加/编辑弹窗，通道自身勾选服务生图/视频/配音；接口/CLI 通道绑定厂商协议（百炼支持 API/CLI，可灵支持 CLI/MCP/API，海螺支持 MCP/API，即梦支持 CLI/API，Vidu 支持 API）；同一厂商只保留一条通道，切换接入方式时替换原通道；MCP 通道选服务器与协议适配，并为每个勾选能力从服务器工具清单里显式选择生成工具，异步任务再选查询工具与任务号字段；未选或所选工具不在清单时通道不可用并写明原因，不按名称猜工具。
- 连接状态：CLI 执行账号命令验证登录与积分，MCP 真实加载并列出工具，API 无安全探测接口时只显示“配置已保存，不提供联网校验”；API 使用明确地址，CLI 使用官方安装包区域。百炼提供 API 与 CLI 通道、无 MCP；API 不做联网校验与余额探测，CLI 用 `bl auth status` 验证登录，额度仍只给控制台路径；设置里的额度按钮只在可灵/即梦 CLI 通道出现。
- 结果取回后按用途各走各的工具：图片、视频、语音都写 `platform_tasks` 的 `kind`；同步成功的结果在提交时自动下载，异步任务由 `media_status` 查到结果 URL 后下载到会话工作区 `out/media/<通道>/`，回传本地路径与 URL；多个结果并行下载，单个失败只记警告。视频与图片结果用 `shot_result_add` 登记为镜头结果；语音结果落会话工作区，用于角色音色参考，不回填镜头音轨；文件不进素材库；首尾帧用 `shot_frame_apply` 写回镜头。
- 任务写入 `platform_tasks`；输入状态与结果 URL/本地路径可重启恢复，提交前按访问档位审批。

- `PlatformSubmitInput`：`kind`（`image` / `video` / `audio`）、提示词、负向、模型、时长、分辨率、画幅、首/尾帧与参考图 URL、参考视频 URL、参考音频 URL 或本地角色音色参考音频路径，结构化 `references`（`kind/role/target/name/path/url/use/view/atMs/frame/tag`）、`middleFrames`（`{path|url, atSec}`）、`continueFromJobId`、`firstFrameReference`、`voiceBindings`，语音的音色、格式与采样率，以及本地路径；即梦/可灵 CLI 直接使用本地文件；百炼 API 把本地图片、首尾帧与参考音频编码为 `data:` 内联数据后提交，其他 API 通道只接受公网 URL，不能静默忽略本地路径。百炼语音用 `prompt` 传台词原文，默认输出 MP3；百炼视频首尾帧控制与参考生视频互斥。
- 分辨率与画幅分开传入：分辨率只取 `720P` / `1080P`（短边），画幅只取比例；适配器的宽高、`size` 等参数由二者推导，不接受 MP 档，旧值在提交前归一。
- 提交与查询是同步调用：Agent 拿到 taskId 后在工具时间线展示，再用 `media_status` 轮询；图片与语音可能同步返回结果，视频按异步任务轮询；不进入本地 GPU 队列。
- 图片结果由 `shot_frame_apply` 回填镜头首/尾帧，或经 `library_import` 显式入库；视频结果只存为镜头结果文件，不入素材库。
- 失败保留请求与响应摘要，支持重试；不在日志写密钥或完整签名。

## 7. 通道交互

- 生成通道在设置 → 能力 → 生成通道统一配置；项目在制片工作台顶栏通道菜单选择生图/视频/配音通道，素材库与新项目沿用设置页全局默认。
- 媒体提交与结果在工具时间线展示；后台任务完成后自动回传，敏感动作按三档自治审批。

## 8. 安全与权限

- 外部平台调用属于敏感动作：审批支持本次/本项目/始终，持久授权可在「AI 助手」页撤销；完全访问档不再审批。
- 扩展只获得用户当前页面所需权限；不读取其他站点；本地消息通道使用随机令牌与来源校验。
- 平台密钥、OAuth Token 用 `safeStorage`；界面只显示掩码与状态。

## 9. 当前边界

- 生成通道由用户在三组能力下自行添加，常见组合为百炼 API（图片/视频/语音）、可灵 CLI、海螺 MCP、即梦/Vidu API。通道可随时替换，契约不变。
- 图片与视频结果都登记为镜头结果；图片结果可经 `library_import` 入库，或经 `shot_frame_apply` 回填项目镜头首/尾帧；语音结果落会话工作区，用于角色音色参考，不回填镜头音轨。
- 百炼结果 URL 有效期短，`media_status` 必须在拿到 URL 后及时下载；过期需重新提交，不能把失效 URL 当成功。
- 百炼 HappyWan 的参考视频只接受公网/OSS URL，应用素材库没有视频与音频素材；参考视频不默认启用，只有显式传 `referenceVideoUrls` 才发送，参考音频用项目角色音色参考音频或外部 URL。
- 参考视频不会默认附加，也不会从镜头结果自动推导；按素材时长计费，需要时由 Agent 或用户显式传入。
- 费用只展示平台返回信息，不内置预算上限；提交由 Agent 三档自治与确认控制。
- 浏览器扩展与本地 Bridge 仍为后续项，当前不提供入口。