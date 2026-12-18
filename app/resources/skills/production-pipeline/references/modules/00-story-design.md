# 模块 0：故事设计

**适用**：新项目、现有剧本“莫名其妙”、分镜不自然、需要重做故事台架；用户给的是完整剧本/小说段落时，先按本模块从剧本提炼五关，再进入模块 1 拆解。
**读**：`references/methods/` 五关方法、`references/genres/` 对应赛道文件、`references/checklist-story.md`、`references/prompts/编剧.md`；完整剧本的拆解方法在模块 1 再读。

## 目标

在写集/场/镜之前，先把故事核、集纲、场价值与镜头语法定成结构化字段。不要直接跳到分镜。

## 步骤

1. 读项目现有的整体剧本、角色、备注与用户要求；确认题材、画幅、目标时长、必须保留的事实。还没有制片计划时，先用 `project_export` 把项目快照导出到任务工作区 `out/tmp/project.json`，再用 `plan-build` 生成骨架，然后补五关字段。如果输入是一份完整剧本而不是故事梗概，先从剧本提炼故事核、集纲、场价值与镜头语法；五关通过后，再进入模块 1 做 Scene→Beat 工作单。不要把整稿直接写回 `script`。
2. 只读一个赛道文件（`references/genres/`）：
   - 短剧：`short-drama.md`
   - 漫剧：`animation.md`
   - 影视：`film.md`
   - 广告电商：`ads-ecommerce.md`
3. 按五关填 `production.json`：
   - `story`：premise、logline、controllingIdea、protagonist（castId/want/need/flaw/stakes/dilemma）、audiencePayoff、endingCondition；
   - `episodes[]`：goal、hook、conflict、turn、climax、endingHook、handoffState、setupPayoff；
   - `scenes[]`：purpose、valueIn、valueOut、turn、entry、exit，以及场次契约 `tone`、`tempo`、`look`、`space`、`wardrobe`（在模块 2 与分镜一起冻结）；
   - `shots[]`：purpose、coverage、axis、startState、endState、reaction、beat、dialogueAction、subtext（只写故事层意图；具体拍法、台词与调度在模块 2）。
4. 用 `plan-patch` 分批写入，不要一次输出整份计划。
5. 运行 `story-lint` 与 `continuity-lint`；error 清零，warning 逐条处理或记录。
6. 只有五关通过后，才进入模块 2 写回项目与写具体台词。

## 完成条件

- 完整剧本输入时，五关已从剧本提炼通过；Scene→Beat 工作单归模块 1；
- `story-lint` 无 error；
- 每集有目标、钩子、反扑、转折、兑现、集尾钩与交接状态；
- 每场 `valueIn != valueOut`，有 purpose/turn/entry/exit；
- 每镜有 purpose/coverage/axis/startState/endState；
- 主角、对手和主要关系能通过“换名换职业是否还成立”测试。
