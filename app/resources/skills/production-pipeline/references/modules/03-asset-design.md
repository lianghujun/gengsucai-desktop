# 模块 3：资产设定

**适用**：故事五关通过后、出图之前，建立角色、道具、场景和连续性的可核对设定。
**读**：`references/genres/` 对应赛道、`references/prompts/美术.md` 第 1–3 节、`references/constraints.md`。

## 目标

让后续出图、出视频和跨镜交接有同一套事实。资产设定不是写形容词，而是写可复现、可核对、会影响镜头的锚点。

## 步骤

1. 读 `cast`、`scenes`、`shots`，盘点实际出场的人物、道具、地点；只给影响认人、复用、连戏的条目建档。
2. 补角色 `appearance`，固定六个槽位，后续所有提示词逐字沿用同一段锚点：
   - 脸型骨相、眉眼鼻唇特征、发际线与发质；
   - 正/侧/背都能认出的体态或轮廓；
   - 内层服装（衬衫/T恤/打底）与外层服装（外套/制服/披风）分开写；
   - 配饰、永久印记、主要角色身高体型参照。
   内层服装是身份的一部分，不得随镜变化；外层变化只能由剧本触发并记入 `continuity`。
3. 补角色 `voice`：
   - 语言习惯：看什么、信什么、怎么称呼人、被追问时的回避方式、被逼急时的句长；
   - 声音 `voiceSpec` 四段：性别 · 年龄 · 姓名 · 效果。
4. 为每场补 `look`、`space` 与 `wardrobe`：
   - `look`：`palette`、`keyLight`、`camera` 由场次价值与 `tone` 推导，不要默认夜景、冷光或低照度；
   - `space`：`layout`（人物、家具、出入口的相对位置）、`axis`（主轴线）、`present`（本场在场人物）、`entrances`（入口位置）；
   - `wardrobe`：每场每个入画角色的服装层次，必须与参考图一致；变装先写 `continuity` 变更，再补该套装参考图。
5. 写 `continuity` 台账：
   - `characters`：base + changes（sceneKey / before / after / reason）；
   - `props`：id、name、base（尺寸/材质/印记）与持有人/开合/破损变化；
   - `locations`：sceneCastId、base（空间结构/出入口/固定陈设）与灯光/天气/断电变化。
   只记影响后续镜头的净变化，不逐场重抄不变项。
6. 场景必须绑定 `sceneCastId`；需要独立参考图的道具/地点补 `imageNeeds` 提示词。
7. 运行 `continuity-lint`；未知场次、状态变化缺理由、同场主光乱跳、服装台账与镜头冲突、左右站位翻转先修。
8. 更新 `run-state.stage = assets-designed`。

## 完成条件

- 每个说话角色有 `voice` 与 `voiceSpec`；
- 每个出场人物有可画的六槽外貌锚点，不靠“年轻漂亮/气质冷峻”；
- 每场有 tone/tempo/look/space/wardrobe，且镜头没有与场次契约冲突；
- 每个场景有 `sceneCastId`，地点/道具的连续性有 base 与变化理由；
- `continuity-lint` 无 error；
- 出图前没有待拍板的身份、物件归属或年代错位。