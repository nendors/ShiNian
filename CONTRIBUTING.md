# 参与开发

使用 Node.js 24+，从项目根目录开始：

```powershell
npm.cmd ci
npm.cmd start
```

macOS/Linux 将 `npm.cmd` 改成 `npm`。应用没有前端编译步骤，界面由原生 HTML、CSS、JavaScript 组成。修改源码后重启开发应用即可。关闭窗口只会隐藏到托盘，重启前请从托盘退出旧进程。

## 从哪里改起

| 需求 | 入口 |
| --- | --- |
| 窗口、IPC、设置、自动监控 | `src/main/index.js` |
| 整理路径、复制移动、重复核验 | `src/main/organizer.js`、`duplicate-index.js` |
| 文件占用、无进展超时、自动重试 | `src/main/io-watchdog.js`、`copy-worker.cjs`、`retry-policy.js` |
| 监控排除及正则预览 | `src/main/watch-exclusions.js`、`src/renderer/watch-exclusions.js` |
| 页面与交互 | `src/renderer/`；关键词与热力图有独立组件 |
| 活动筛选、搜索、按日统计 | `src/shared/task-history.js` |
| 主进程与页面通信接口 | `src/preload/index.js` |
| 开机启动 | `src/main/startup.js` |
| 开发启动、安装包 | `scripts/`、`electron-builder.config.cjs` |

模块调用、数据目录、测试限制与发布流程见 [开发说明](docs/DEVELOPMENT.md)。用户行为与功能边界见 [README](README.md)。

## 验证与提交

1. 为实际修复的行为选用相关自动测试：`npm.cmd test`。测试在 `tests/unit/`，使用 Node 原生测试运行器。
2. 修改界面、IPC、主题或 OCR 时运行 `npm.cmd run test:desktop`。测试使用临时配置与文件，不操作真实归档；截图写入忽略的 `artifacts/`。
3. 修改目录、依赖或平台资源路径时运行 `npm.cmd run pack:dir`，再运行 `npm.cmd run test:packaged` 检查分发资源；发布安装包运行 `npm.cmd run pack`。
4. 提交前检查 `git diff --check`，更新功能说明与 CHANGELOG，依赖变更同时提交锁文件。说明改了什么、如何验证、尚未验证的平台。

不要提交用户文件、SQLite 数据库、安装包、依赖目录或截图。新增配置需提供旧版本缺省值；更改目录结构要同时检查入口、preload、Worker、HTML 相对资源与安装包文件清单。避免在界面直接访问 Node 或绕过任务队列执行文件变更。
