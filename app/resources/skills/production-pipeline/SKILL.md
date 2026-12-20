---
name: production-pipeline
description: 从项目剧本到成片的唯一主技能（总控）：阶段路由与硬门禁、共享脚本与门禁、按阶段调度剧本创作/资产与声音/视频与成片子技能，以及交付检查。通用流程，不绑定剧情。
metadata:
  displayName: 制片流水线
  version: "7.0"
---

# 制片流水线

把当前项目从故事核推到成片。本技能是总控入口：只保留阶段路由、硬规则、公共约束与共享脚本；每层的做法、字段、阈值与检查项在阶段子技能与 `references/` 中。

## 阶段子技能

| 阶段 | 子技能 | 负责 |
| --- | --- | --- |
| 0–3 | 技能 `剧本创作` | 五关、完整剧本拆解、场次契约与分镜计划、业务提示词写回、诊断改稿与回归 |
| 4–6 | 技能 `资产与声音` | 角色/道具/场景与连戏、声音模式/选声/台词、项目资产出图 |
| 7–9 | 技能 `视频与成片` | 视频承接与逐镜生成、终稿适配与审查、剪辑混音与交付验收 |

进入任一阶段前先 `skill_load` 对应阶段子技能，再按它列出的模块与提示词读取；阶段子技能不带脚本，脚本统一在本技能，运行前确认本技能已加载，用 `skill_run_script` 的 `skill` 填 `制片流水线`（slug `production-pipeline`）。

## 读取与回合

- **按阶段读**：开始阶段 N 时先加载对应阶段子技能，再读该阶段模块与提示词；不一次读完所有文件，不反复重读已读章节。每层只做本层，缺前置退回对应阶段补，不在当前模块代写别层。
- **跨技能引用**：正文写“技能 `名称` 的 `相对路径`”；读取或运行其它技能的文件与脚本前先 `skill_load` 目标技能，不能按当前技能目录拼路径。
- **一回合一层或一批**：一次只推进一个阶段或一个批次（如一场提示词 4–6 镜）；本层门禁通过并写 `run-state` 后收尾本回合，由目标续跑在新回合进入下一层。每阶段最多规划一次，有事实包与校验结果就直接行动，不用大段正文复述计划。

## 阶段矩阵

| 阶段 | 做什么 | 产物 | 入口门禁 | 读/用 |
| --- | --- | --- | --- | --- |
| 0 | 故事核、集纲、场价值、镜头语法、人味 | 五关字段 | 无 | 技能 `剧本创作`（模块 0、methods、genres、checklist-story） |
| 1 | 完整剧本拆解：先导演后拆镜，场→节拍→镜头 | Beat 工作单 | 五关成立 | 技能 `剧本创作`（模块 1、methods/06、剧本拆解） |
| 2 | 确认项目视频通道与声音模式、场次契约、舞台与分镜、按场手写业务提示词并写回 | `production.json`、`video.prompt` | `plan-build` 骨架；`plan-patch`/`stage-project`/`plan-lint`/`shot-plan` | 技能 `剧本创作`（模块 2、制片、场次舞台与镜头表、shot-brief、prompt-audit） |
| 3 | 剧本诊断、改稿、回归与定稿 | `reports/script-audit.json`、`reports/script-regress.json` | `plan-lint` 无 error、回归 `gate=pass` | 技能 `剧本创作`（模块 3、诊断、编剧、剧本回归、script-audit、script-regress） |
| 4 | 身份、服装、空间、语言、灯光、声音设定 | `appearance`、`voiceSpec`、`continuity` | 剧本诊断 gate=ready | 技能 `资产与声音`（模块 4、灯光氛围、continuity-lint） |
| 5 | 声音模式、选声/造声、台词与背景音、口型 | `voice-map.json`、项目音色参考与音轨 | 模块 4 定稿 | 技能 `资产与声音`（模块 5、技能 角色声音、tts-lines、shot_retime） |
| 6 | 角色/道具/场景出图并复制为项目参考 | 四视图、道具、场景图 | `script-audit` ready 且 hash 一致 | 技能 `资产与声音`（模块 6、技能 项目资产出图、image-jobs） |
| 7 | 视频连续性接法与逐镜生成参数 | `video-jobs` 输出 | 四视图与场景参考齐全 | 技能 `视频与成片`（模块 7、首尾帧） |
| 8 | 逐镜按终稿生成（只做标签适配与终稿校验）、登记抽帧、生成审查 | MP4、firstRel/lastRel、审查记录 | `script-audit` ready；`prompt-audit` 全绿且独立审读通过 | 技能 `视频与成片`（模块 8、镜头视频、video-jobs、prompt-audit、review_generate） |
| 9 | 剪辑入出点、转场、字幕、混音、预览与交付 | 成片、SRT、素材包 | 每镜有已登记结果 | 技能 `视频与成片`（模块 9、技能 成片剪辑、技能 混音策略、edit_*、timeline_*、assemble） |

## 硬规则

1. **阶段门是硬门**：`image-jobs`、`video-jobs`、`assemble` 会强制检查 `reports/script-audit.json` 的 `verify=true`、`gate=ready` 与 `scriptHash` 一致；`video-jobs` 还强制检查目标镜头的提示词已通过 `prompt-audit` 独立审读记录且提示词、终稿格式（profile）与声音模式（audioMode）未改过。`run-state` 写 `stage` 前会复跑对应门禁，未过拒绝写入并返回缺项。门禁不过回对应阶段补齐，不绕、不伪造报告。
2. **提示词质量门**：写提示词前先查 `media_route_list`：项目制作配置（对话模型在对话输入区切换；生图/视频/配音通道与声音模式在制片工作台顶栏通道菜单选择）；视频通道决定提示词格式（FreeVideo 通道为 `freevideo-h3`，其他为 `generic`，`videoPromptProfile` 由通道自动推导，不要用 `project_update` 设置）；声音模式取项目当前 `videoAudioMode`（`native`/`post`，仅通道 `capabilities.nativeAudio=true` 时可选 `native`，否则固定 `post`，阶段 5 可用 `project_update` 设置）。项目配置未就绪或未选视频通道时先如实报告并请用户在制片工作台顶栏通道菜单中选择（确需修正时可用 `project_update` 传 `videoRouteId` 指定可用通道）；项目 `positivePrompt` / 计划 `video.prompt` 是业务提示词文档（`# 画面` / `# 环境声` / `# 配乐` + 语义标签），不再有中文母稿或阶段 8 翻译，发送时只经唯一标签适配器生成模型终稿。按场小批手写业务提示词与 `coverage`（引用正文原文），禁止脚本、模板或生成器拼装；每场 `prompt-audit` 全绿后用 `agent_delegate` 独立审读（只给业务提示词可读文本与镜头目的，不给 `coverage`），再用 `prompt-audit mode=review` 登记审读结果；有问题先重写再审。写法见 `references/prompts/剧本提示词规范.md` 与技能 `视频与成片` 的 `references/prompts/镜头视频.md`。
3. **生成门槛**：五关与 `story-lint` 无 error 才能写分镜；`script-regress` verify `gate=pass` 才能写提示词；`script-audit verify` `gate=ready` 且 `scriptHash` 一致才能写回项目、出图、配音与出视频；`voiceSpec` 与音色参考在阶段 5 写入项目角色。
4. **格式与素材边界**：资产落点、命名、计划快照、证据与不伪造约束以 `references/constraints.md` 为准；计划是工作区编排文件，不替代项目真源。
5. **执行边界**：只有成批/整库删除素材、删除项目先问用户；选声、造声、配音、生图、生视频、拼片、打包自行执行。同类失败第 2 次不得原样重试。生图、视频、语音只走 `media_generate`，通道由项目制作配置决定（制片工作台顶栏通道菜单选择）。
6. **视频逐镜串行**：一次只提交一镜（同镜抽卡多条候选除外），结果回注、登记、自动截取首尾帧并 `review_generate` 后再下一镜；只要求某镜时完成该镜即止，不自动推进下一镜。抽卡按系统提示的分镜抽卡设置登记候选，选片后才抽帧。提交前 `project_export` + `plan-build` 刷新上一镜尾帧，再 `video-jobs`（可传 `shotKeys`）取整份 `args`。细则见技能 `视频与成片` 的模块 7、8。
7. **后期只用工具落地**：装配、时间线、字幕、混音走 `edit_*`、`timeline_*`、`frame_grab`、`shot_retime` 与 `assemble`；不写一次性脚本改装配，不在汇报里口头承诺未落地的对齐。
8. **进层先查前置**：用 `plan-view`、`pipeline-audit`、`plan_get`、`project_get`、`skill_scripts` 查现状与契约，不读 `.mjs` 源码猜参数，不写脚本翻 `production.json`；`production.json` 只给脚本读写。
9. **如实收口**：失败与缺失如实报告，不伪造 ID、路径或成功状态；校验失败先读全部 errors 分组修，两轮无减少就停并汇报；每批更新 `run-state`，续跑只补缺。
10. **规则只写流程与契约**：不写死角色、镜头、场次或剧情；了解与梳理时读完即停，用户明确执行才进阶段。

## 顺序

0 五关 → 1 拆解 → 2 确认项目视频通道与声音模式，计划、舞台、按场手写业务提示词、`prompt-audit` + `prompt-audit mode=review` 写回 → 3 `script-compose`、`script-regress`、`script-audit verify` 定稿 → 4/5 资产设定与声音 → 6 `image-jobs` 出图 → 7/8 逐镜 `video-jobs` 按业务提示词只做适配与校验、`media_generate` 生成、登记抽帧、`review_generate` → 9 加载技能 `成片剪辑` 与 `混音策略` 剪成片与混音，必要时 `assemble` 兜底。

每层结束更新 `run-state`；阶段间用 `pipeline-audit` 看缺口。阶段子技能只定边界与门禁，细则见对应模块、阶段子技能引用文件、`references/constraints.md` 与 `references/flow.md`。

## 技能矩阵与资源

- 脚本 20 个，见 `scripts/manifest.json`：进度 `run-state`（带阶段门禁）；计划 `plan-build`、`plan-view`、`plan-patch`、`stage-project`、`plan-lint`、`story-lint`、`continuity-lint`、`pipeline-audit`；节奏 `shot-plan`；剧本 `script-compose`、`script-regress`、`script-audit`；提示词 `shot-brief`、`prompt-audit`；声音 `tts-lines`；生成 `image-jobs`、`video-jobs`；回收与拼片 `frame-extract`、`assemble`。生成审查用应用工具 `review_generate`，没有再包脚本。
- 公共文件：`references/constraints.md`、`references/flow.md`、`references/prompts/剧本提示词规范.md`、`references/prompts/质检.md`、计划与进度模板 `assets/templates/`。阶段模块、方法、赛道、提示词与检查表见三个阶段子技能及各自 `SKILL.md`。
- 写法：反引号英文小写 id 指本技能脚本或文件；引用其它技能的文件写“技能 `名称` 的 `相对路径`”；技能名与工具名分开。脚本用 `skill_run_script`：`skill` 填中文名 `制片流水线`（slug `production-pipeline`），`script` 填 manifest id，`args` 传参数。选声与音色参考走技能 `角色声音`，档案与效果链走技能 `人声音效`。
- 生成不绑服务：图片、视频、语音只走 `media_generate`，通道由项目制作配置决定（制片工作台顶栏通道菜单选择，素材库用全局默认）；服务不可用就换通道，产物契约不变。先预检技能、MCP、平台与斜杠命令，记下每阶段通道；整类缺失就阻断该阶段。读 `media_route_list kind=video` 按 `capabilities.nativeAudio` 与 `referenceAudioWithFrames` 定声音模式，不用平台名单判断。
