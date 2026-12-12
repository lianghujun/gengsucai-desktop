# 模块 0：故事设计

**适用**：新项目、现有剧本“莫名其妙”、分镜不自然、需要重做故事台架。
**读**：`references/methods/` 五关方法、`references/genres/` 对应赛道文件、`references/checklist-story.md`、`references/prompts/编剧.md`。

## 目标

在写集/场/镜之前，先把故事核、集纲、场价值与镜头语法定成结构化字段。不要直接跳到分镜。

## 步骤

1. 读项目现有的整体剧本、角色、备注与用户要求；确认题材、画幅、目标时长、必须保留的事实。还没有制片计划时，先把项目快照放到任务工作区 `tmp/project.json`，再用 `plan-build` 生成骨架，然后补五关字段。
2. 只读一个赛道文件（`references/genres/`）：
   - 短剧：`short-drama.md`
   - 漫剧：`animation.md`
   - 影视：`film.md`
   - 广告电商：`ads-ecommerce.md`
3. 按五关填 `production.json`：
   - `story`：premise、logline、controllingIdea、protagonist（castId/want/need/flaw/stakes/dilemma）、audiencePayoff、endingCondition；
   - `episodes[]`：goal、hook、conflict、turn、climax、endingHook、handoffState、setupPayoff；
   - `scenes[]`：purpose、valueIn、valueOut、turn、entry、exit，以及场次契约 `tone`、`tempo`、`look`、`space`、`wardrobe`（在模块 1 与分镜一起冻结）；
   - `shots[]`：purpose、coverage、axis、startState、endState、reaction、beat、dialogueAction、subtext。
4. 用 `plan-patch` 分批写入，不要一次输出整份计划。
5. 运行 `story-lint` 与 `continuity-lint`；error 清零，warning 逐条处理或记录。
6. 只有五关通过后，才进入模块 1 写回项目与写具体台词。

## 完成条件

- `story-lint` 无 error；
- 每集有目标、钩子、反扑、转折、兑现、集尾钩与交接状态；
- 每场 `valueIn != valueOut`，有 purpose/turn/entry/exit；
- 每镜有 purpose/coverage/axis/startState/endState；
- 主角、对手和主要关系能通过“换名换职业是否还成立”测试。
