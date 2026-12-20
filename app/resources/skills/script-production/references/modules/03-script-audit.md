# 模块 3：剧本诊断与修订

**适用**：计划已通过 `plan-lint`，需要在写回项目、出图、配音之前，把故事、台词与“能不能拍”诊断清楚。
**读**：`references/prompts/诊断.md`、`references/prompts/编剧.md`、技能 `制片流水线` 的 `references/prompts/质检.md`、`references/checklists/dialogue-human.md`、技能 `制片流水线` 的 `references/constraints.md`。
**前置**：模块 0 五关已过，模块 2 的 `plan-lint` 无 error，`script-regress` 回归 `gate=pass`（单元无遗漏、关键剧情不丢、对白逐字保真或已写 `dialogueNote`，规则见 `references/prompts/剧本回归.md`）。

## 谁改、谁判、谁验

| 角色 | 权限 | 禁止 |
| --- | --- | --- |
| 编剧执行 | 唯一能改 `production.json` 正文、台词与调度 | 不给自己出终审结论，不静默忽略诊断单 |
| 剧本诊断 | 只出问题、原因、建议与优先级；可增加人工发现 | 不直接改台词、不改剧情、不替制片做商业决策 |
| 制片 | 给预算、合规、题材与成本约束；决定重大取舍 | 不润色台词，不替诊断做叙事终审 |
| 质检/围读 | 验证诊断是否闭环、台词能否演、镜头能否拍 | 不在诊断阶段重写剧本 |

原则：**诊断只开单，编剧才改稿；阻断项未清零，不写回项目、不进入媒体生成。**

## 步骤

1. 跑 `script-compose`，从镜头数据合成整体剧本 `script`；再跑 `script-regress` verify，门禁必须 `gate=pass` 且报告 `scriptHash` 与当前 `script` 一致（未过先回模块 2 补分镜字段并重验）。整体剧本是诊断的输入，不是第二次创作。
2. 按 `references/prompts/诊断.md` 与 `references/methods/05-dialogue-human.md` 逐项诊断，把发现写进 `reports/diagnosis-decisions.json` 的 `findings`：每条带 `id`、`code`、`severity`、`priority`、位置、问题、原因、建议与状态；`severity` 取 `error`（阻断）/ `important`（重要）/ `suggestion`（建议）/ `polish`（润色）。不靠词表判断，逐条给可核对依据。
3. 跑 `script-audit`（收集模式）校验账本：生成 `reports/script-audit.json`，按发现与决策算 `gate`；只报告，不改稿。
4. 把决策写进 `reports/diagnosis-decisions.json`：
   ```json
   {
     "decisions": {
       "DIALOGUE_ONLY:E1S1K2": { "status": "accepted", "reason": "补动作与站位" },
       "SAME_VOICE:整体": { "status": "rejected", "reason": "本段刻意的同质化旁白，已确认" }
     },
     "findings": [
       {
         "id": "MANUAL_SPACE:E1S2",
         "code": "MANUAL_SPACE",
         "severity": "blocking",
         "location": "E1S2",
         "problem": "场次没有写清人物相对位置与出入口，无法分镜",
         "cause": "场次只写了事件结果，没有写空间关系",
         "suggestion": "补 entry/exit 与人物站位，再拆镜",
         "priority": "P0"
       }
     ]
   }
   ```
   - `accepted`：确认要改，但问题仍在时复核会继续阻断。
   - `rejected`：不采纳，必须写 `reason`；仅对非阻断项有效。
   - `pending`：待定，复核仍阻断。
   - 人工发现修复后从 `findings` 删除；否则会持续阻断。
5. 编剧按诊断单用 `plan-patch` 修改；一次只改一类问题，先结构（场次 `stage`、镜头 `camera/state/state.props` 与 `blocking/facing/eyeline`）后台词；改完先 `stage-project` → `plan-lint` → `script-compose`，再按 `shot-brief` 重写受影响镜头的提示词并跑 `prompt-audit`。
6. 修正后更新账本，再跑 `script-audit` 复核模式（`verify: true`）：
   - `gate=ready` 才算通过；`blocked` 时按 `findings` 继续修。
   - 已修复的条目会从当前发现中消失，并在报告的 `resolvedDecisions` 里留下记录；不要手改报告。
7. 只有诊断 gate 通过后，才写回项目大纲与镜头，再进入资产、配音、出图与视频。
8. 用 `run-state` 写 `stage=script-audited`；脚本会复跑计划校验、回归报告与剧本诊断门禁（`verify=true`、`gate=ready`、`scriptHash` 一致），未过按返回的缺项补齐再写。

## 诊断维度（逐项过）

### 1. 结构
- 每场是否有明确 purpose、价值翻转（valueIn ≠ valueOut）、转折与进出点。
- 每集是否有目标、反扑、兑现、集尾新问题与交接状态。
- 伏笔是否埋下并有回收；回收是否改变人物处境，而不是只做解释。

### 2. 人物
- 主角 want / need / flaw / stakes / dilemma 是否在具体行动中成立。
- 对手是否有独立筹码与反扑，而不是等主角来赢。
- 关系变化是否由事件推动；删掉一场戏，关系是否毫无变化。

### 3. 逻辑与连续性
- 因果链是否闭合；人物为什么在这个时间、这个地点做这件事。
- 时间跳跃、闪回、平行线是否在场景或调度里写清。
- 道具、服装、伤痕、天气、光线变化是否有场次与理由（`continuity-lint`）。

### 4. 台词
- 遮住角色名还能分出谁在说吗；每个角色的用词、句长、称呼与回避方式是否不同。
- 情绪是否被直接说破；潜文本是否被台词解释掉。
- 台词是否可演：有动作目标（`dialogueAction`）、有停顿/打断/抢白的位置。
- 信息是否只能靠对白；能否改成道具、动作、反应或画面。

### 5. 可分镜性（重点）
- **空间**：谁在哪、和谁什么相对位置、从哪进哪出；`entry/exit`、首帧站位与轴线是否支持拆镜。
- **动作**：关键节拍是否能被看见；是否用“意识到/感到/回忆起”替代了动作。
- **时间**：闪回、时间跳跃、并行事件是否标明；观众是否能分清先后。
- **信息载体**：关键信息是否只在台词里；有没有可见的物件、动作或反应承接。
- **表演**：演员是否有戏可演；反应镜头是否有落点。

### 6. 制作可行性
- 镜头是否标了 `production.cost`（low/medium/high）与 `flags`（crowd / vfx / stunt / aerial / special-equipment / location-change / animal / child）。
- 高成本镜头是否有叙事理由（`production.note`）；没有理由的爆炸、群演、航拍、打斗、追车、水下、特殊器材，先拆镜或简化。
- 同场重复转场、昂贵调度是否能用切镜、遮挡或画外处理替代。

## 完成条件

- `story-lint`、`continuity-lint`、`plan-lint` 无 error。
- `script-regress` verify `gate=pass`；改稿后回 `stage-project`/`plan-lint` 并重新 `script-compose` 与 `script-regress` 复验，再 `shot-brief` 重写受影响提示词并过 `prompt-audit`。
- `script-audit` 复核 `gate=ready`；或只剩带理由 `rejected` 的非阻断项。
- `reports/script-audit.json` 存在，`scriptHash` 与当前 `plan.script` 一致。
- 所有 `important` 发现已修复或带理由拒绝；所有 `blocking` 发现已消失。
- 可分镜性检查能回答：谁在哪、做什么、观众怎么看到、时间怎么分、信息靠什么载体。
- 旁白/内心独白已转成可见动作、反应或道具；确需保留的画外音已补 `shot.narration`（声源、载体、类型）并在诊断决策中确认。
- 连续对白没有按句号切碎：纯台词镜头不超过连续 3 个，切点有反应或动作落点。
- 高成本镜头已标 `production`，并有叙事理由或简化方案。