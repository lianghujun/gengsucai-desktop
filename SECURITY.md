# 安全与隐私

## 报告漏洞

请通过 GitHub Security Advisories（仓库 Security 页的「Report a vulnerability」）私下报告安全问题，不要在公开 Issue 中披露可利用细节、密钥或用户数据。

## 数据边界

- 应用默认本地运行，不包含云端账号、遥测或上传逻辑。
- 外部模型、平台接口与 MCP 服务只有在用户显式配置并授权后才会收到请求内容；模型密钥使用 Electron `safeStorage` 加密保存在本机。
- 仓库不包含任何 API Key、个人素材、真实项目库或本地路径配置；测试用的 `演示库/`、设置快照与构建产物均被 `.gitignore` 忽略。
- 导出包与素材包不包含 API Key、密钥、日志或用户设置。

## 依赖与外部组件

- FFmpeg / ComfyUI / 模型文件不随安装包分发，由用户自行安装与登记。
- 第三方许可与边界见 `app/resources/licenses/`。
