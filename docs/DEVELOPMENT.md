# 开发维护

需要 Node.js 24 及以上；CI 使用固定的 26.15.1。运行 `npm ci`、`npm test`、`npm run build:renderer`、`npm run test:desktop`；Windows 安装包使用 `npm run pack`。仅提交经本地测试的小阶段成果，正式发行由 CI 验收。不要收集真实用户文件、路径、密钥或账号；测试使用临时生成的办公文件。

应用程序 ID 与历史数据目录保持旧版兼容，迁移不应改变历史数据库或用户整理记录。
