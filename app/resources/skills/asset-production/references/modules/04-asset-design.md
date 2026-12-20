# 模块 4：资产设定

**适用**：故事五关通过后、出图之前，建立角色、道具、场景和连续性的可核对设定。
**读**：技能 `剧本创作` 的 `references/genres/` 对应赛道、技能 `项目资产出图` 的 `references/角色定妆.md` 与技能 `项目资产出图` 的 `references/道具与场景.md`、`references/prompts/灯光氛围.md`、技能 `制片流水线` 的 `references/constraints.md`。

## 目标

让后续出图、出视频和跨镜交接有同一套事实。资产设定不是写形容词，而是写可复现、可核对、会影响镜头的锚点。

## 步骤

1. 读 `cast`、`scenes`、`shots`，盘点实际出场的人物、道具、地点；只给影响认人、复用、连戏的条目建档。
2. 补角色 `appearance`，固定六个槽位，后续所有提示词逐字沿用同一段锚点：
   - 脸型骨相、眉眼鼻唇特征、发际线与发质；
   - 正/侧/背都能认出的体态或轮廓；
   - 内层服装（衬衫/T恤/打底）与外层服装（外套/制服/披风）分开写；
   - 配饰、永久印记、主要角色身高体型参照；
   - 标志色与剪影：常穿色、常持物、发型轮廓，跨镜不漂移。
   内层服装是身份的一部分，不得随镜变化；外层变化只能由剧本触发并记入 `continuity`。
3. 补角色 `voice`：
   - 语言习惯：看什么、信什么、怎么称呼人、被追问时的回避方式、被逼急时的句长；
   - 计划里的声音 `voiceSpec` 是选声要求：`gender`（性别）、`age`（年龄段）、`effect`（效果）、`accent`（口音）可选，`prompt` 写六层造声提示词（没有造声需求留空）；写到项目角色时只落 `prompt`。造声写法见技能 `角色声音` 的 `references/选声配音.md`。
4. 为每场补 `look`、`space`、`wardrobe` 与 `sound`：
   - `look`：`palette`、`keyLight`、`fill`、`practicals`、`colorTemp`、`contrast`、`grade` 由场次价值与 `tone` 推导，先保证曝光与可读，默认不用低照度、死黑、冷绿或恐怖光；不要默认夜景、冷光；一场一个主光方向、一套调色方向；
   - `space`：`layout`（人物、家具、出入口的相对位置）、`axis`（主轴线）、`present`（本场在场人物）、`entrances`（入口位置）；
   - `wardrobe`：每场每个入画角色的服装层次，必须与参考图一致；变装先写 `continuity` 变更，再补该套装参考图；
   - `sound`：按 `references/prompts/声音设计.md` 写环境声、配乐进出、声点与静默；声点触发落在台词字或动作上，没有声点就留空，不铺满配乐。
5. 写 `continuity` 台账：
   - `characters`：base + changes（sceneKey / before / after / reason）；
   - `props`：id、name、base（材质/尺寸参照/主色/初始磨损）与持有人/开合/破损变化；材质与比例跨镜不换，状态变化补对应参考图；
   - `locations`：sceneCastId、base（空间结构/出入口/固定陈设）与灯光/天气/断电变化。
   只记影响后续镜头的净变化，不逐场重抄不变项。
6. 场景必须绑定 `sceneCastId`；需要独立参考图的道具/地点补 `imageNeeds` 提示词。
7. 运行 `continuity-lint`；未知场次、状态变化缺理由、同场主光乱跳、服装台账与镜头冲突、左右站位翻转先修。
8. 用 `run-state` 写 `stage=assets-designed`；脚本会复跑计划校验与剧本诊断门禁，未过先回前层补齐。

## 完成条件

- 每个说话角色有 `voice`（语言习惯）与 `voiceSpec` 对象；
- 每个出场人物有可画的六槽外貌锚点，不靠“年轻漂亮/气质冷峻”；
- 每场有 tone/tempo/look/space/wardrobe，且镜头没有与场次契约冲突；
- 每个场景有 `sceneCastId`，地点/道具的连续性有 base 与变化理由；
- `continuity-lint` 无 error；
- 出图前没有待拍板的身份、物件归属或年代错位。