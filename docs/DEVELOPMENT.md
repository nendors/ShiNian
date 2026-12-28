# 开发与发布

新成员先阅读根目录的 [CONTRIBUTING.md](../CONTRIBUTING.md)。目录按运行边界组织，入口和命令均在根目录 `package.json` 声明：

```text
src/
  main/             Electron 主进程、归档服务、Worker 与复制子进程
    platform/windows/normalize-dates.ps1
  preload/index.js  页面唯一 Node/IPC 桥接
  renderer/         HTML、CSS、页面交互、关键词/排除/热力图组件
  shared/           主进程与界面共用的纯逻辑
tests/
  unit/             Node 原生自动测试
  desktop/          Electron 集成检查
scripts/            启动、安装包、图标与索引基准脚本
assets/             原始图标、多尺寸 ICO 及生成提示词
docs/               开发说明与性能检查
```

## 环境与命令

最低 Node.js 24+；开发与Windows CI采用 .nvmrc 固定的 Node.js 26.15.1，并使用 npm 和当前平台依赖。首次安装使用 `npm.cmd ci`；新增或更新依赖后提交 `package.json` 与 `package-lock.json`。

| 命令 | 用途 |
| --- | --- |
| `npm.cmd start` | 启动开发版，自动清除 Electron 的 Node 模式环境变量 |
| `npm.cmd test` | 自动测试，包含真实 PDF/图片 OCR 测试 |
| `npm.cmd run test:desktop` | 临时用户数据目录内检查 Electron 界面及 OCR，退出后清理临时数据 |
| `npm.cmd run test:packaged` | 通过同版本 Electron 加载安装包资源目录，检查实际分发的页面、Worker、复制子进程及 OCR；需先打包，不执行安装 |
| `npm.cmd run pack` | Windows 默认生成 NSIS 安装包，路径为 `dist/v版本号/` |
| `npm.cmd run pack:dir` | 只生成调试用应用目录 |
| `npm.cmd run icons` | 从 PNG 生成多尺寸 ICO |
| `npm.cmd run benchmark:index` | 临时目录内复现索引首次及重复检查，不扫描真实归档 |
| `node scripts/benchmark-compare-versions.cjs <官方1.4源码路径>` | 同机器、同seed万文件扫描与增量、范围索引比较 |

macOS/Linux 使用 `npm`。桌面检查截图写入 `artifacts/`，仅用于人工核对，不提交。

## 模块分工

工作台在 `src/renderer/main.jsx` 注入 preload 提供的接口。React 组件通过 `useBackend()` 读取接口，渲染时可通过 `BackendProvider` 传入测试实现。IPC 通道由 `src/preload/index.js` 调用，在 `src/main/ipc.js` 注册。

| 模块 | 职责 |
| --- | --- |
| `src/main/index.js` / `src/preload/index.js` | 窗口、托盘、IPC、设置、调度与生命周期 |
| `organizer.js` / `undo.js` | 归档规划、文件操作、内容指纹和撤销 |
| `file-tasks.js` | 整理、扫描与撤销的 FIFO 串行任务队列 |
| `duplicate-index.js` | SQLite 哈希缓存、目录索引和增量监控 |
| `dates.js` / `date-writer.js` / `normalize-dates.ps1` | 日期分析、预览、源时间写入和副本时间恢复；Windows 辅助进程通过 JSON 行通信 |
| `src/shared/file-signature.js` | 日期与查重共用的元数据签名 |
| `replace-duplicates.js` | 新副本核验、旧副本回收及待办状态修复 |
| `src/shared/task-history.js` | 主进程与界面共享的任务汇总、搜索、按日统计及筛选 |
| `content.js` / `content-worker.js` | 提取缓存、独立识别进程、PDF/Office/OCR |
| `automation.js` | 脚本执行、计划计算、macOS Finder 标签 |
| `src/renderer/index.html` / `layout.js` / `renderer.js` | 工作台、自动化、历史与应用设置 |
| `src/renderer/keywords-editor.js` / `watch-exclusions.js` / `activity-heatmap.js` | 独立界面组件，草稿、匹配预览与日历筛选 |
| `tray-icon.js` | 托盘图标 |
| `src/main/io-watchdog.js` / `copy-worker.cjs` / `retry-policy.js` | 复制隔离、无进展超时、退避重试 |
| `src/main/watch-exclusions.js` / `watch-exclusions-worker.js` | 排除规则与限时正则匹配 |
| `src/main/startup.js` | 读取和设置真实 Windows 命名启动项 |
| `src/main/process-service.js` / `service-worker.cjs` | 可复用后台进程 RPC、进度、无进展超时、进程树终止及恢复 |
| `src/main/filesystem.js` / `filesystem-worker.js` | 文件系统操作与目录监控隔离；进程内自动使用原生接口，避免递归 RPC |
| `src/main/source-monitor.js` | 事件增量源监控、稳定性复核和低频校准 |
| `src/main/dates-service.js` / `entry-store.js` | 日期服务、分块磁盘清单与只读核验快照 |
| `src/main/duplicate-index-service.js` | 重复索引数据库与扫描的进程边界 |
| `scripts/pack.cjs` / `electron-builder.config.cjs` | 安装包配置；只收集运行源码、图标及生产依赖 |

表内未列前缀的归档服务都位于 `src/main/`，窗口资源位于 `src/renderer/`。HTML 通过相对路径加载 `src/shared/task-history.js`；主进程使用 `__dirname` 定位 preload、页面和平台脚本，不依赖启动工作目录。

界面只调用 preload 暴露的接口，设置由主进程校验并保存。文件变更统一进入 `FileTasks` 队列。关键词及排除编辑器保留独立草稿；自动重试只在空闲时提交，普通请求按 FIFO 执行。只做预览的接口不能写源文件时间或创建历史记录。

运行时使用现有 `%APPDATA%/hazelforhinto/` 保存配置和 SQLite。安装版显式固定该路径，安装产品名称不会改变用户数据位置。复制进程、内容 Worker 与 PowerShell 必须随包保留独立文件，当前设置 `asar:false`；变更此设置前需逐项验证这些外部资源。

主进程负责排队与决策：日期后台进程创建磁盘清单，索引进程读取快照；复制进程在流中计算输入指纹，文件系统进程核实目标并生成撤销证明，最后再次校验源元数据才删除源。后台服务使用 advanced IPC 保留 Map/Date 类型，跨进程不传递完整 Stat 清单。内部 `SHI_NIAN_SERVICE_WORKER` 标记仅用于子进程，不能在外部启动环境中手动启用。修改取消/退出逻辑时需确认旧进程不再写入，不能仅用 Promise 超时释放文件变更队列。

SQLite 文件及用户配置位于 Electron 用户数据目录，不应放在源码目录。`node_modules/`、`dist/`、`artifacts/` 均已忽略；保留测试和锁文件，删除无用调试产物。

## 提交与发布步骤

1. 核对实际功能，先更新 README、CHANGELOG，以及受影响的开发说明。
2. 检查变更范围，清理临时文件；清理构建目录前先退出对应程序。
3. 运行自动测试。涉及窗口、IPC、主题或 OCR 时运行桌面检查。
4. 检查 `git diff --check` 和依赖审计；版本号与锁文件保持一致。
5. 打包并核实输出目录、运行时依赖存在，再提交并为发布打标签。
6. 2.0 起自有代码采用 GPL-3.0-only。正式发布工作流对同一通过验收的提交生成源码归档（含全部跟踪源码、构建脚本、锁文件、许可证与原 ISC 版权声明），同处附上 SHA256；用户可解压、按本页与 `CONTRIBUTING.md` 配置 Node 和依赖、运行构建及打包。原生传递组件的许可和对应源码义务仍要单独核验。

1.0.0 是当前代码与说明的初始版本，Git 历史只保留对应的一条初始提交及 v1.0.0 标签。后续功能和修复保留正常提交历史。

早期历史基线验证覆盖 59 项自动测试、实际 Electron 桌面、复制超时与恢复、自动重试、排除预览、搜索撤销、热力图筛选及本地 OCR。测试故意提交非法目录名/正则和缺失监控目录，控制台对应错误属于断言用例，最终以 SMOKE PASS 判断成功。安装包未执行实际安装/卸载，macOS 需实机验证。

规则来源由 `src/main/rule-sources.js` 统一迁移和匹配；`watches` 是启用规则来源的派生集合。关键词保存在各规则的 `keywords`，显式空列表不继承旧全局配置。规则内分类编辑先保存到草稿，提交规则时统一校验。工作台显示置顶拖放区及热力图，日期点击跳转历史筛选。


## 1.4.0 边界与回归门禁
- main 保存已验收版本，develop 迭代候选；开发文档先记录实际行为、再提交，实现与旧配置兼容。
- 不允许在真实用户目录运行测试（所有fixture为临时目录）；恢复目录不作为普通文件处理。
- npm ci / npm test / npm run build:renderer 必须成功；Windows桌面及packaged smoke从临时用户目录运行，Windows/macOS实机与真实UNC另计。
- 可选 renderer contract：安装Playwright于验证环境，构建后设置 CHROMIUM_EXECUTABLE 并运行 node tests/desktop/renderer-preview-browser.cjs（mock backend不会操作真实文件）。
- 详细重构、隐患与后续计划：[重构报告](REFACTOR_1_4.md)。

当前候选与最终真实Windows安装升级门禁请见 [阶段记录](PROGRESS_2_0.md) 和 [验收标准](ACCEPTANCE_2_0.md)，不以早期59项基线作为当前通过量。

### 后续版本的阶段门禁

develop 合并一批有意义的修改后运行短回归、候选桌面和升级校验。两小时万文件长测及性能对照仅按阶段显式触发；完整正式验收启用 full_validation 时仍要求两者通过。当前 Windows 升级基线使用官方 2.0.0 首发原始安装包，并校验固定 SHA256。候选不自动发布为正式版本。
