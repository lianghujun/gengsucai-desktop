---
name: voice-casting
description: 为项目说话角色选声或造声，写六层 voiceSpec 与 2–15 秒音色参考到项目角色；不改台词时点、不做整片合成与混音。
metadata:
  displayName: 角色声音
  version: "1.0"
---

# 角色声音

## 本技能提供

不带脚本；1 个选声参考。人声工具用技能 `人声音效` 的脚本 `voice-list`、`voice-model`、`voice-effects`；项目角色用 `cast_add` 与 `cast_voice_set` 写入。

## 适用范围

项目已有说话角色，需要定音色、写声音描述或补音色参考时使用。声音模式（native/post）由制片流水线阶段 5 先定，本技能只保证角色声音资产完整；不做整片台词合成、台词时点、口型或混音。

## 工作顺序

1. 读项目角色、`voiceSpec`、`voice-map.json` 与当前语音通道；用户点名了声音就以用户为准，已有音色且通道可用就沿用。
2. 按 `references/选声配音.md` 的决策顺序选声或造声：主要说话角色优先生成贴合角色的定制音色；次要角色才从通道清单匹配。造声或试听通过技能 `人声音效` 执行。
3. 造声提示词按六层组织：身份、音色、说话习惯、语言规范、起止控制、情绪基调；身份层第一项写性别，再写年龄与职业气质，口音写进语言层。写进 `voiceSpec.prompt`，遵守三禁忌：不写真人模仿、不放台词剧情、不写量化指标。
4. 本机声音工作台的描述解析器只识别英文声学属性词，且有已知偏差：含年龄/“中年”等描述会被固定规则压成 `elderly`，口音不解析。造声前另写一句英文属性描述送检：`female/male, young/middle-aged/elderly, low/soft pitch, slow/steady pace, clear Mandarin, no accent, calm restrained tone`；不得用否定短语（`not tired` 会被读成 `tired`）。解析只作核对参考，不作验收门槛：`gender` 为空才改写英文重试，最多两次；`age`、`accent` 与设定不符或为空时如实记录并在回报里说明引擎偏差，不反复重试、不伪造。中文六层原文仍用于设计提示词与 `voiceSpec`，英文只用于属性核对。
5. 绑定真实音色后，立刻用 `cast_add` 把名称、描述与定稿的 `voiceSpec`（只有 `prompt`）写进项目角色。
6. 准备 2–15 秒、干净单人、代表性台词的参考 WAV：优先个体已有参考，其次工作区该角色单人台词，最后按当前音色生成；不要用整镜合并台词轨。拿到 WAV 后立刻用 `cast_voice_set` 写进项目角色。
7. 在 `voice-map.json` 记录 `channel`、`profileId`、`profileName`、`designPrompt`、`referenceRel`、`referenceSource`、`referenceDurationMs`；`voice-map.json` 只作工作区记录，不是项目角色真源。
8. 回报每个角色的音色来源、`voiceSpec` 是否写齐、参考音来源与时长、仍缺项；缺的标「待配」，不假装完成。

## 边界

- 声音模式、台词 `startMs`、整片 TTS、口型与混音归制片流水线阶段 5/9；本技能不跑 `tts-lines`。
- 电话、广播、耳语等效果链用技能 `人声音效` 的 `voice-effects`；通道不支持时如实说明。
- 一条产线只用一种语音通道；失败先读错误，不在同一角色上逐镜换通道。
- 非说话角色不需要音色参考；没有参考音的角色要记录明确例外。

## 质量要求

- 主要角色不是直接套现成预设；试听机械、平直或口音不符时先重做，最多重试两次。
- 性别、年龄、口音必须写进提示词正文；项目角色的 `voiceSpec` 不存这些字段。
- 解析标签必须核对：`gender` 为空要改写英文重试，最多两次，仍空就按失败报告；`age`、口音标签为空或与设定不符，如实记录引擎偏差，不静默当作已完成，也不拿空标签当定稿。
- 角色资料、声音描述与参考音都已写进项目角色，不能只写 `voice-map.json`。
