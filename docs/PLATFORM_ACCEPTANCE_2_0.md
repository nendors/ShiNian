# 拾年 2.0 三平台验收

2026-12-28 当前2.0.0发行范围见[发行范围与限制](RELEASE_SCOPE_2_0.md)。本页历史记录按原日期及证据保留，未验证项目不宣称支持。


## 目标架构与发行格式

| 平台 | 架构 | 软件包 | 签名/安装边界 |
|---|---|---|---|
| Windows | x64 | NSIS EXE | 现有历史升级；无签名证书时明确未签名 |
| macOS | Apple Silicon arm64 | DMG、ZIP | 本机临时签名，不是开发者签名或Apple公证 |
| macOS | Intel x64 | DMG、ZIP | 必须在原生Intel runner测试，非Rosetta冒充 |
| Linux | x64 | AppImage、tar.gz | 便携或解压安装；无签名，不声称适配全部发行版 |

Mac、Linux必须真实运行安装包或便携包及实际文件事务。工具不默认读取或上传真实用户文件。Linux实际测试以Ubuntu 24.04 x64，macOS以15系列原生runner为首轮目标；旧系统、不同Linux发行版、所有特殊卷、网络盘、真实Synology和Apple系统应用能力不能从这些测试外推。

新增独立三架构候选 Actions 工作流，固定Node版本、验证CPU架构、实机单元测试和跨卷夹具、真实Electron窗口、实际构建、打包资源检查、从实际DMG安装或AppImage启动后归档合成数据，再从实际ZIP/TAR重新安装或启动并核验历史及撤销。验证成功才保存可下载候选安装包，不发布正式版。主分支发布依赖Windows、旧版安装升级和三架构全部通过，校验7个唯一软件包及SHA256并一次发布。候选未通过任何项均不得冒充正式。

官方依据：[GitHub 原生架构 runner](https://docs.github.com/en/actions/how-tos/write-workflows/choose-where-workflows-run/choose-the-runner-for-a-job)、[electron-builder 图标与平台转换](https://www.electron.build/v26/docs/features/icons-and-images/)、[AppImage](https://www.electron.build/docs/appimage/)。

## 平台功能要求

- 核心规则条件、文件事务、保留历史、恢复、重复及版本管理、内容识别、UI权限必须跨平台共用且分别实测。
- Finder 标签、别名、AppleScript、Shortcuts、Automator 等 macOS 原生接口必须按实际可用API适配；Windows与Linux需明确真实等价功能，绝不声称有不存在的Apple服务。
- Windows ADS、只读属性、快捷方式、近期记录、卸载登记与回收站各有独立语义；Linux/macOS扩展属性、权限、桌面入口、系统回收站和文件管理器适配按真实系统能力验收。
- 主配置与SQLite资料目录需要稳定、默认本地；旧数据升级、重启、应用替换、解除安装后不自动删除资料。原生系统服务没有真实测试证据时保留未验状态。
- 原生开发者签名或公证需要正式证书和账号授权，临时签名仅用于运行兼容性，不作安全信任背书。

### Linux 回收站目录容量缓存（候选）
依据 [FreeDesktop Trash Specification §7](https://specifications.freedesktop.org/trash/latest/#directorysizes)，对用户主回收站的 `directorysizes` 进行本机只读、有界解析，仅将直接目录名、合法整数及对应 `trashinfo` 修改时间完全相符的记录作为系统缓存估计；拒绝重复、越界、非法编码、链接、硬链接、未知或变化中的缓存。原本未知目录大小仍为未知；缓存为历史磁盘占用，不与普通文件逻辑字节相加，不触发容量超限或自动清理。其他卷、实际已释放空间仍未知，不读取目录正文或其子项，不修改系统缓存。隔离Linux定向测试包含实际目录、匹配/过期/重复缓存、硬链接及符号链接拒绝；ac4805 实际Linux AppImage/TAR的隔离缓存估算与原件保留验证已通过；正式版仍须复验。

### Linux 用户主动选择独立本机卷（候选）

基于 [FreeDesktop 回收站规范](https://specifications.freedesktop.org/trash/latest/)，仅在用户选择真实本机挂载卷的根目录后，从有界内核 mountinfo 核验挂载ID、设备号、文件系统类型及原生文件身份；排除网络、未知、绑定挂载、系统根及回收站下的其他挂载。对共享 sticky `.Trash/<uid>` 和独立 `.Trash-<uid>` 分开检查，只读本人的私有、安全权限目录；不枚举其他人、不创建、删除或修复，不跨卷或读取正文。只接受卷下相对原始路径；拒绝不可信绝对路径。两种范围独立展示，不能将已知容量相加冒称全盘总量。96e4c68 真实Linux独立本机挂载卷两种FreeDesktop元数据及实际安装入口验证通过；网络、绑定、未知卷仍拒绝，不假称所有磁盘支持。


## 最近完整开发候选证据（2026-12-28 00:30，北京时间）

此表只记录 `294dd9fc1ee1a9a4bdee9d367bc2bb366e30db05` 的逐架构实际结果；后续提交须独立核验。开发候选整体交互P95≤200ms，但个别主题切换耗时异常仍需观察，不把所有单次操作称为达标。

| 架构 | 测试总数/通过/失败/专属跳过 | 实际交互P95（毫秒） | 对应测试包 |
|---|---:|---:|---|
| Windows x64 | 621 / 580 / 0 / 41 | 48.3 | [覆盖安装/升级](https://github.com/nendors/ShiNian/actions/runs/52120018360/artifacts/17981011874) |
| Mac Intel x64 | 621 / 593 / 0 / 28 | 134.3 / 135.0 | [DMG/ZIP候选](https://github.com/nendors/ShiNian/actions/runs/52120018368/artifacts/17980887034) |
| Mac Apple Silicon arm64 | 621 / 593 / 0 / 28 | 69.3 / 76.2 | [DMG/ZIP候选](https://github.com/nendors/ShiNian/actions/runs/52120018368/artifacts/17980656907) |
| Linux x64 | 621 / 590 / 0 / 31 | 50.4 / 50.6 | [AppImage/TAR候选](https://github.com/nendors/ShiNian/actions/runs/52120018368/artifacts/17979809102) |

Windows首次单项时间边界测试失败，原提交[复验](https://github.com/nendors/ShiNian/actions/runs/52120018371)全部通过；每个架构的61项故障用例逐名通过；原生双Mac实际Automator合成透传的动作与结果回执符合断言，Windows实际覆盖升级及历史保留通过。测试包仍非正式发行且未正式公证/签名。双Mac实际原生锁恢复资格持久和安全撤销均源/包通过；Mac登记UTI源/包、Windows登记MIME真实安装版、Linux登记MIME AppImage/TAR实机通过；Intel包版个别视口P95 304.6ms及主题切换456.4ms，不能称全部单次及视口均达标。实际两小时长测亦完成，见验收矩阵A04。后续候选必须独立复验。正式验收仍须严格执行[九项门槛](ACCEPTANCE_2_0.md)，以同一冻结提交/同次完整正式流程的原生包、安装、2小时长测、性能、逐功能实证和SHA256为依据。真实独立同步客户端和系统媒体应用验证不能由本机文件事务或容器元数据代替。
