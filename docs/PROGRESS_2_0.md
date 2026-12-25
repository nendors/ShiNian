# 2.0 开发进度

公开仓库从清理后的源码开始，仅记录在本仓库实际取得的验证结果。2.0 为开发候选，当前未正式发布。

- 公开仓库候选7dc531a：Windows 450项（433通过、17项平台专属跳过、0失败），Mac ARM及Linux实际安装包验收通过；Mac Intel实际Automator调用失败或超时，旧错误未区分原因；新60秒上限和分类错误提示需真实复验；Windows覆盖安装需使用本公开仓库重新构建的1.4安装包固定SHA256。实际性能比较成功，长压仍在运行。

- 公开仓库候选 6d4fd151：Windows 452项（435通过、17项平台跳过、0失败），Linux和两种原生macOS各452项（439通过、13项平台跳过、0失败）。Mac Intel及ARM实际Automator均通过；Windows从本仓库正式1.4真实覆盖升级、撤销旧操作、卸载重装及保留独立历史均通过。四架构真实安装包均核对第三方许可证据的SHA256。Windows真实114次交互P95 48ms；Mac Intel、ARM、Linux均低于200ms。Windows同机10000文件对比候选P95 278.06ms、1.4为264.24ms，扫描完整摘要一致、并发峰值16、重复索引查询1行。证据：[Windows](https://github.com/nendors/ShiNian/actions/runs/51819501409)、[三架构](https://github.com/nendors/ShiNian/actions/runs/51819501684)、[实际升级](https://github.com/nendors/ShiNian/actions/runs/51819502085)、[同机性能](https://github.com/nendors/ShiNian/actions/runs/51819502017)。这是已验证的开发候选，两小时综合长压尚未完成，不等同正式发行。

2026-12-26：公开仓库候选7dc531a在真实Windows Node26.15.1完成[两小时综合长压](https://github.com/nendors/ShiNian/actions/runs/51815654468)，实际7203秒、10000初始/10120监控文件、2378次轮询、480真实事务/960输出、120重复阻断、120文件变更、11重启、0错误/0校准差异，最长轮询364ms。此证据属于7dc531a，不得拼接替代其他提交的长测；6d4fd151同SHA长测已启动。
