# Agent 与工具

AI 助手是应用内的本地 Agent：读取当前项目与素材上下文，调用内置工具、技能脚本与外部能力（MCP / 模型 / 平台）完成任务。

## 模型登记

- 在「设置 → 模型」登记 OpenAI / Anthropic 兼容接口：显示名、模型 ID、接口地址、密钥、上下文窗口、单次输出上限、是否支持图片输入与思考强度档位。
- 密钥使用系统 `safeStorage` 加密保存，不回显、不写日志、不进入导出。
- 对话与素材分析各自选择可用模型；模型只是外部接口配置，应用不启动本地推理服务。

## 会话与运行

- 多会话：同一项目可有多个会话；默认进入 AI 工作台；发送后立即显示用户消息，过程按行平铺展示。
- 插话：运行中按 Enter 进入插话队列，队列项可拖拽、编辑、删除，也可单独立即送入。
- 目标：发送后显示目标条（状态词 + 编辑/暂停/取消），可持续推进并在步数/预算触顶后暂停；暂停、取消会清理后续排程。
- 后台任务：图片/视频/语音等媒体任务提交后转后台，输入框上方显示任务条；完成后自动回注会话继续收尾。
- 检查点与恢复：回合中断或截断后保留检查点，提供「继续 / 重试」；重启后可恢复未完成的媒体任务与本轮进度。
- 子 Agent：按需并行处理只读检索类任务（有步数与并发上限，不递归）。

## 审批档位

| 档位 | 行为 |
| --- | --- |
| 每次询问 | 写操作、终端、网络、MCP、删除与付费调用逐次确认 |
| 自动审批 | 低风险读取直接执行，写与破坏性操作前确认 |
| 完全访问 | 不再逐次确认，但保留审计记录与撤销 |

所有生成、删除、外部调用都有审批与审计记录，可在设置的能力/审计页回看。

## 内置工具

工具注册与权限集中在 `app/src/main/agent/`，完整清单与入参见 `docs/内置工具契约.md`。主要分组：

- **素材与标签**：查询、详情、导入、标签、AI 分析（`analyze_assets`）。
- **项目与大纲**：`project_get`、`outline_shot_update`、`outline_apply`、`plan_get`、`shot_retime`、`project_export`。
- **系列与角色**：系列设定/角色卡/集顺序、`cast_*`、`series_*`。
- **画面与声音生成**：统一入口 `media_generate`（图片/视频/语音）、`media_status`、`media_route_list`；镜头结果登记 `shot_result_add`。
- **成片与时间线**：`edit_get / edit_update / edit_validate / edit_render / edit_undo / edit_redo`、叠加层、`timeline_*`、`shot_result_add`、`frame_grab`、`review_generate`。
- **任务工作区**：文件读写、目录树、临时目录、命令执行（逐次审批）与工作区预览。
- **扩展能力**：`skill_load`、`skill_scripts`、`skill_run_script`；`mcp_search`、`mcp_call`、`mcp_enable`、`mcp_request_install`；`web_search`、`web_open`。

## 斜杠命令

默认提供 `/出图`、`/出视频`、`/配音`、`/能力` 四个命令模板，媒体意图只是标记，通道由对话下方选择器决定；模板可在设置中编辑。详见 `docs/斜杠命令契约.md`。

## 技能

内置技能位于 `app/resources/skills/`，约定见 `docs/技能契约.md`。技能说明与脚本可直接被 Agent 读取/运行；脚本输出通过 `media_generate` 的 `media`、`seconds`、`aspect` 等中性字段接入，不绑定具体供应商。

## MCP 与媒体通道

- 媒体生成通道支持：登记模型、平台接口/CLI、MCP 服务器（协议适配：通用 / FreeVideo / VoiceBox）。
- MCP 支持 stdio 与 HTTP（含 OAuth），可在设置中安装、启用、检测连接并选择每个能力对应的生成工具。
- 媒体通道列表会给出 `nativeAudio`、`nativeAudioModels`、`referenceAudio`、`referenceAudioWithFrames` 等能力声明；缺通道或能力不满足时明确拒绝并给出原因，不静默替换或伪造连接。
