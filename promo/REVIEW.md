# 梗视频 · 宣传片 REVIEW（v3）

对应 `SPEC.md`，HyperFrames 0.10.49，1920×1080 / 30 fps / 45.5 s；成片 `renders/gengshipin-promo-v3.mp4`。

## 交付核对

- 成片：`renders/gengshipin-promo-v3.mp4`，H.264 + AAC 48 kHz 立体声，45.5 s，1365 帧，39.0 MB；渲染耗时 50.1 s。
- `hyperframes check`：lint 0 error / 0 warning；runtime 0 / 0；motion 0 / 0；contrast 21/21 通过；audio 0 / 0；craft 保留 2 条提示（标题/正文小于 28 px 的可读性建议与片尾刻意 hold 的 `dead_stretch`）。
- 抽帧核对（最终 MP4）：0.5 / 2.8 / 4.8 / 6.6 / 9.5 / 12.4 / 15.6 / 17.8 / 19.6 / 22.3 / 24.5 / 27.8 / 30.9 / 33.4 / 35.6 / 37.2 / 40.5 / 45.2 s，以及 11.2–13.6 s 逐 0.08 s 亮度采样，确认真实界面录制在成片中持续播放、逐镜切换、时间线播放头与面板切换均发生。
- 音频：Integrated -15.0 LUFS，True Peak -2.2 dBFS，LRA 3.2 LU；BGM 45.5 s（2.4 s 渐弱）+ 17 条 SFX；四路站内录制静音。

## 模板与素材

- 模板：Video Shotcraft `cursor-flyover`（整页俯瞰 → 四站相机巡览 → 用户光标/点击涟漪 → 拉回俯瞰）；站间 hop 与点击涟漪参数按其参数表实现。
- 真实界面：`assets/ui/station-agent.mp4`、`station-shots.mp4`、`station-edit.mp4` 来自应用 1440×980（1K 屏幕实际窗口）30 fps 屏幕录制；`station-final.mp4` 为真实成片循环；全部画面没有虚拟绘制界面、没有静态截图轮播。
- 剧本无关：展示数据已脱敏为「示例项目 / 示例系列 / 画面NN / 角色NN / 场景NN」，片中不出现任何具体剧本名、角色名或剧情文案；文案只讲素材库、系列化、制片、成片与 Agent 能力。
- 隐私：录制使用隔离副本；成片不出现本地绝对路径、密钥或用户个人数据。
