---
name: voice-effects
description: 本机声音工作台（Voicebox）的人声适配：查看音色档案与模型、给已合成人声叠加电话、对讲机、广播、耳语、反派、机器人、水下等效果链，或新建人声音效预设。只处理人声，不做环境声、拟音或通用音效设计；可单独调用。
metadata:
  displayName: 人声音效
  version: "1.10"
---

# 人声音效

本机声音工作台的人声入口：负责音色档案查询、模型状态与人声音效链，不改变台词文本与角色设定。

## 本技能提供

- 3 个脚本：`voice-list`、`voice-model`、`voice-effects`，登记在 `scripts/manifest.json`，每个脚本的入参与返回写在清单的 `input` / `output`。
- `references/人声音效链.md`：效果类型、参数范围与常用配方。

反引号里的英文小写 id 只指本技能自己的脚本和文件；应用内操作由 Agent 按当时的工具清单选择。

## 输入

- 本机声音工作台地址（默认 `http://127.0.0.1:17493`，可用 `baseUrl` 覆盖）。
- 按动作选择的结果过滤、档案名或 ID、预设名或自定义效果链；具体字段见 `scripts/manifest.json` 中每个脚本的 `input`。

## 输出

- JSON 文本：音色档案与内置音色清单、模型状态/下载进度，或脚本执行后的效果预设与档案效果链；字段见 `scripts/manifest.json` 的 `output`。

## 边界

- 只适用于本机声音工作台（Voicebox）：音色档案、模型与效果链都由它提供。
- 这是**人声**范围：音色档案与设计模型，以及电话、对讲机、大厅广播、广场喇叭、耳语、低沉反派、机器人、水下/梦境等人声音效。不做环境声、氛围铺底、拟音或通用音效设计。
- 换用其它语音通道时不要调用本技能；把效果写进该通道支持的风格/语气参数，并在调用方约定的音色记录里如实注明。
- 效果落实在音色档案的效果链里；需要留存台账时记在工作区 `voice-map.json` 的 `effects`（可选，不写不影响交付），不写进项目角色的 `voiceSpec`。

## 用法

脚本读取本机声音服务，默认地址 `http://127.0.0.1:17493`，可用 `baseUrl` 覆盖。

- 列出现有档案与内置音色：`voice-list`。`saved` 是已存档案，`presets` 是引擎内置，语言可用 `language` 过滤。
- 按文字描述生成定制音色用 `voicebox_design_voice`、按参考音频克隆音色用 `voicebox_clone_voice`；两者只用于本机工作台的档案侧，生成后把档案 id 绑定给角色。参考音与表演试听的语音合成统一走 `media_generate kind="audio"`（传 `voice` 档案），不直接调用 `voicebox_speak` 等 MCP 生成工具；英文属性解析核对用 `voicebox_describe_voice`。
- 查看或下载设计模型：`voice-model`，`action=status` 查询，`action=download` 触发下载；下载异步，重复 `status` 直到完成。
- 列出现有预设与可用类型：`voice-effects`，`action=list`。
- 套用现有预设到档案：`voice-effects`，`action=apply`，`profile=<档案名或ID>`，`preset=<预设名>`。
- 新建自定义预设：`voice-effects`，`action=create`，`name`、`description`、`chain`；再加 `profile` 可同时套用。
- 直接给档案写自定义链：`voice-effects`，`action=apply`，`profile` + `chain`（不建预设）。
- `voice-effects` 会按效果类型与参数范围校验；越界或未知参数直接报错，不静默裁剪。

效果类型、参数范围、常用配方与设计纪律见 `references/人声音效链.md`。

## 设计纪律

- 定制音色的设计描述按六层（身份、音色、说话习惯、语言规范、起止控制、情绪基调）与三禁忌组织，不另立一套；本技能负责档案、模型与效果链。
- 主要角色优先用声音设计生成定制音色；现成预设只用于次要角色或设计能力不可用时。
- 用户没有描述地域口音时按标准普通话处理；`voice-list` 里 accent 为“未标注”的预设先试听，带地域口音的预设只在角色明确需要时使用。
- 先定基座音色，再叠人声音效；不要用效果掩盖音色不匹配。
- 试听机械、平直或与角色性别/年龄不符的，调整描述与表演参数后重做，不要直接绑定。
- 人声可懂度优先：lowpass 不要低于 2800，highpass 不要高于 700。
- 不要叠加两个 reverb 或两个 delay；需要更湿就调 wet_level。
- 极端 pitch（>±6）先合成一句短台词试听，再批量。
