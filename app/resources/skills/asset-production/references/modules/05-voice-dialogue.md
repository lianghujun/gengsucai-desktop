# 模块 5：音色与台词

**适用**：定声音模式、在视频前锁定角色音色参考；静音后配模式下合成台词与背景音并回填轨道。
**读**：`references/prompts/声音设计.md`、技能 `制片流水线` 的 `references/constraints.md`；选声、造声与音色参考的做法读技能 `角色声音` 的 `references/选声配音.md`；需要电话、广播、耳语、机器人等人声音效时读技能 `人声音效`。

本模块用到：技能 `角色声音`（选声、造声、写 `voiceSpec` 与音色参考）；技能 `制片流水线` 的脚本 `tts-lines`（负责台词编排、合成调用与合并，只用于后配模式）；应用当前可用的语音通道（模型、平台 TTS、MCP，由项目制作配置决定，在制片工作台顶栏通道菜单中选择）；应用里的角色音色与镜头音轨操作。语音通道不绑定，换通道时保持同样的落点与格式契约；人声音效由技能 `人声音效` 负责。所有语音生成通过应用的媒体生成入口提交，不直接调用供应商工具。

**术语**：角色参考的那段音频统一叫 **音色参考音频**，简称 **参考音频**；角色音色记录叫 **音色**（`voiceSpec` 对象）。不再使用“声线”与“参考声音”。

## 先定声音模式

整条产线只选一种，写进 `voice-map.json` 的 `audioMode`，并确认项目 `videoAudioMode` 已设为同一模式（项目制作配置在制片工作台顶栏通道菜单统一选择，写分镜提示词前必须先定；需要时用 `project_update` 设置 `videoAudioMode`；仅视频通道 `capabilities.nativeAudio=true` 时可选 `native`，否则固定 `post`。项目是真源，`project_export` + `plan-build` 会把 `audioMode` 带入计划）：

- `native`：视频通道原生带声。先用 `media_route_list kind=video` 确认当前通道的 `capabilities.nativeAudio` 与 `referenceAudioWithFrames`；具体以通道清单为准。
- `post`：视频通道静音，后期合成台词与背景音。

选择顺序：

1. 用户点名要原生带声或指定了视频模型 → 以用户为准。
2. 通道支持原生带声，且 `referenceAudioWithFrames=true` 或不要求用上一镜尾帧作本镜首帧 → 用 `native`，台词与声音由视频模型一次产出。
3. 需要严格尾帧接龙控制且通道 `referenceAudioWithFrames=false`、或通道不支持原生带声 → 用 `post`。

不要逐镜切换模式。`referenceAudioWithFrames=false` 的通道参考音频与首尾帧不能同用：选 `native` 就把上一镜尾帧改作参考图，选 `post` 才能把上一镜尾帧作本镜首帧；为 `true` 的通道可同时传参考音频与首尾帧。

## 阶段 A：视频前锁定音色

加载技能 `角色声音`，按它的工作顺序为每个说话角色完成选声或造声、写 `voiceSpec`、写音色参考；本模块不重复它的细节。

1. 把本模块定好的 `audioMode`、当前语音通道与项目角色清单交给技能 `角色声音`；它负责按六层写 `voiceSpec.prompt`、试听、定稿，并用 `cast_add` 写进项目角色（只写 `voiceSpec.prompt`）、用 `cast_voice_set` 写进音色参考。
2. 技能回报后核对项目角色：每个说话角色都要有 `voiceSpec` 与音色参考，或记录了明确例外；只写 `voice-map.json` 不算完成。缺的让它补齐，不重设计。
3. 由本模块在 `voice-map.json` 记录 `audioMode`、`channel`、`referenceSource` 与背景音状态，并确认项目 `videoAudioMode` 已设为同一模式（制作配置中已选或通过 `project_update` 设置）；`voice-map.json` 只作工作区记录，项目角色与项目设置才是真源。如果已写过提示词后再改声音模式（含切换视频通道导致声音模式变化），旧提示词与 `prompt-gate.json` 记录失效，必须回模块 2 整镜重写并重审。

音色参考与声音模式无关：即使走 `post`，角色资产也要完整。

原生带声模式到这一步就结束：台词已随视频生成，不再跑 `tts-lines`。

## 阶段 B：静音视频后的台词与背景音

只在 `audioMode=post` 时执行，且在镜头视频结果登记之后。提交前确认项目 `videoAudioMode=post` 且业务提示词文档已按 post 写法通过 `prompt-audit`：没有 `[[台词:...]]` 标签或可辨对白；画面段写无声表演，环境声段写清无声环境，适配器生成的终稿包含 Silent performance / no speech / no dialogue / no voices、`non_diegetic_music: N/A` 与 `No subtitles or captions.`；如果结果仍出现模型自创人声，按模块 8 的静默约束重生成，不要用 TTS 盖住它。

1. 组装 `tts-lines` 的 `lines`：每行必须有全局唯一 `id`（`<shotKey>-<序号>`）与 `shotKey`，并尽量写 `startMs`（相对镜头开头的毫秒）。镜头里人物先有起手再开口时，`startMs` 要落在实际张嘴的时刻；不要默认从 0 开始。用当前语音通道逐行生成 16bit PCM WAV（通过应用的媒体生成入口，不直接调用供应商工具），再传 `audio`（id → WAV 路径）运行 `tts-lines`，由它收进 `audio/<shotKey>/` 并合并。
2. 读 `shots`、`budget`、`failed`、`pending`：
   - `overBySec > 0` 先拆镜、删字、后移镜头或确认尾帧补足；
   - 合并轨已按 `startMs` 补前导静音，台词结束时间超过镜头时以 `speechEndSec` 为准；
   - `pending` 续跑，不回填残缺轨。
3. 每镜台词只回填一条 `dialogue` 轨。首次合并可用 `tts-lines`；之后调 `startMs`、补足台词或加长镜头，统一用 `shot_retime`：传镜头与每句起点，它按逐句 WAV（默认 `audio/<shotKey>/<id>.wav`）重排合并，一次同步合并轨、镜头时长、台词起点、素材库台词轨与时间线，并写回 `out/production.json`；不要手写脚本或分多处改。改台词文本用 `outline_shot_update`；换音色先重新生成逐句 WAV，再 `shot_retime`。回填后看一次成片：第一次可见张嘴与第一句出声的时间差超过约 0.2 秒就调 `startMs` 再跑一次 `shot_retime`，不带着错位交付。
4. 背景音与声音提示单：
   - 先读 `references/prompts/声音设计.md` 与 `scenes[].sound`：环境声、硬音效、拟音、配乐按声点写成提示单，触发点落在可核对的台词字或动作上。
   - 逐镜背景音从 `sound.ambience`、计划里的 `audio.ambient`、`shot.foley` 或用户素材取一条，长度至少覆盖镜头；没有合适素材时用当前可用的音频生成通道生成。
   - 把逐镜背景音回填为镜头的背景轨；同一镜头只保留一条背景轨。
   - 跨镜底噪、音效与配乐在成片工作台的声音时间线按整片时间线排；渲染 `edit_render` 会自动套用时间线，走脚本路径 `assemble` 时导出整片混音 WAV 作 `masterAudio`；不要把配乐与音效硬塞进逐镜背景轨。
   - 当前能力清单里没有任何环境声/背景音通道时，明确报告“缺少背景音能力”，不要用台词 TTS 或静音冒充已完成。
5. 更新 `run-state.done.audio`、`voice-map.json` 的 `ambient` 状态与声音提示单的“待配/已核验”状态。

## 完成条件

- 每个说话角色有真实音色绑定与音色参考音频，或记录了明确例外；`voiceSpec` 与参考音已写进项目角色，不是只写 `voice-map.json`；
- `voice-map.json` 记录了 `audioMode`、`channel`、`referenceRel` 与背景音状态，项目 `videoAudioMode` 已设为同一模式；
- 原生带声：业务提示词含台词标签、适配终稿含台词块，提交时带上本镜说话角色的音色参考，成片保留原生声，不重复叠台词轨；
- 静音后配：每镜有台词轨，背景音已回填或明确报告缺失；
- 写了 `scene.sound` 的场次，声点都有可核对触发点、备用方案与素材状态；缺音频的声点标“待配”，不静默跳过；跨镜音效/配乐已进整片混音或明确说明未做。
- 每镜台词结束不超过镜头时长，或已记录补足策略；失败行没有静默跳过；
- 台词起点与画面开口一致，时间差不超过约 0.2 秒；对不上时先调 `startMs`，仍对不上再重生成视频或改用原生带声。
