# 2.0 开发进度

公开仓库从清理后的源码开始，仅记录在本仓库实际取得的验证结果。2.0 为开发候选，当前未正式发布。

- 公开仓库候选7dc531a：Windows 450项（433通过、17项平台专属跳过、0失败），Mac ARM及Linux实际安装包验收通过；Mac Intel实际Automator调用失败或超时，旧错误未区分原因；新60秒上限和分类错误提示需真实复验；Windows覆盖安装需使用本公开仓库重新构建的1.4安装包固定SHA256。实际性能比较成功，长压仍在运行。

- 公开仓库候选 6d4fd151：Windows 452项（435通过、17项平台跳过、0失败），Linux和两种原生macOS各452项（439通过、13项平台跳过、0失败）。Mac Intel及ARM实际Automator均通过；Windows从本仓库正式1.4真实覆盖升级、撤销旧操作、卸载重装及保留独立历史均通过。四架构真实安装包均核对第三方许可证据的SHA256。Windows真实114次交互P95 48ms；Mac Intel、ARM、Linux均低于200ms。Windows同机10000文件对比候选P95 278.06ms、1.4为264.24ms，扫描完整摘要一致、并发峰值16、重复索引查询1行。证据：[Windows](https://github.com/nendors/ShiNian/actions/runs/51819501409)、[三架构](https://github.com/nendors/ShiNian/actions/runs/51819501684)、[实际升级](https://github.com/nendors/ShiNian/actions/runs/51819502085)、[同机性能](https://github.com/nendors/ShiNian/actions/runs/51819502017)。这是已验证的开发候选，两小时综合长压尚未完成，不等同正式发行。

2026-12-26：公开仓库候选7dc531a在真实Windows Node26.15.1完成[两小时综合长压](https://github.com/nendors/ShiNian/actions/runs/51815654468)，实际7203秒、10000初始/10120监控文件、2378次轮询、480真实事务/960输出、120重复阻断、120文件变更、11重启、0错误/0校准差异，最长轮询364ms。此证据属于7dc531a，不得拼接替代其他提交的长测；6d4fd151同SHA长测已启动。

公开候选 fe4d813 ：Mac Intel 465项（448通过、17平台跳过、0失败），本次原生plutil从隔离合成App包读取标识成功，实际DMG/ZIP安装、历史及撤销通过；Linux 465项（449通过、16平台跳过、0失败），实际AppImage包读取隔离XDG回收站元数据且不改动来源、安装替换后撤销通过。Windows 465项中唯一失败是FreeDesktop的POSIX路径解析在Windows测试主机使用了平台默认路径（443通过、21跳过）；在后续阶段明确使用POSIX路径语义、增加反斜线文件名测试，重新执行四架构回归。Mac ARM上次任务取消并非通过。此次未发布。证据：[Windows](https://github.com/nendors/ShiNian/actions/runs/51831115696)、[实际Mac/Linux](https://github.com/nendors/ShiNian/actions/runs/51831115747)。

- 公开候选 b9a670e（旧 ISC 授权）：Windows、Linux、Mac Intel/Apple Silicon 实际安装验收通过，Mac两种架构读取系统 App 清单时保守报告不完整，因此不创建基线；Linux 二次安装后孤立回收站原件及元数据保持。此轮四端下载包来自同一提交，不是正式发行。证据：[Windows升级](https://github.com/nendors/ShiNian/actions/runs/51837253966)、[Mac/Linux](https://github.com/nendors/ShiNian/actions/runs/51837254021)。
- 公开候选 06ab14b 自有代码改为 GPL-3.0-only。Windows 467项（446通过、21平台跳过）及覆盖升级通过；Linux 467项（451通过、16跳过）与Mac ARM 467项（450通过、17跳过）通过实际安装；Mac Intel 初次原生 Automator 测试超过60秒，单独复验，不提高超时门槛。不同提交的测试不可拼接成正式验收。[Windows升级](https://github.com/nendors/ShiNian/actions/runs/51838095485)、[原生三架构](https://github.com/nendors/ShiNian/actions/runs/51838095502)。

06ab14b 的 Mac Intel 原生 Automator 单项失败后，在同一提交仅重试失败的任务（未改60秒限制）：第二次真实合成工作流10.879秒，467项450通过、17平台跳过、0失败，真实DMG/ZIP安装、迁移及撤销与本次构建许可证据一致；两次桌面全局P95 164.1/134ms。首次失败保留原始记录。至此 GPL-3.0-only 同一提交四架构候选已完成实际原生安装验证，仍不等同正式全门禁。

- 公开候选 6d4fd151 的第二轮[真实两小时长压](https://github.com/nendors/ShiNian/actions/runs/51819501619)完成：7202秒、初始10000文件、监控10120、2377轮询、480真实事务/480历史/960输出、120重复阻断、120真实变更、11重启、0错误/0校准差异，最长轮询382ms、初扫970ms。仅属于该提交。下一轮535c9784已实际启动。
- 最新 GPL 候选 de6d15f：Windows 470项447通过/23平台跳过；Linux 470项454通过/16跳过；Mac Intel/ARM 各470项453通过/17跳过，全部0失败。Windows 1.4覆盖升级与卸载重装保留历史/规则/索引，实际保护目录保留来源且远端状态未验证；Mac两架构安装后的主废纸篓只读统计实际完整，App清单各有12个未知别名导致保守拒绝写基线；Linux隔离回收站原件和元数据保留。四架构实际安装包证据：[Windows](https://github.com/nendors/ShiNian/actions/runs/51844018827)、[Mac/Linux](https://github.com/nendors/ShiNian/actions/runs/51844018784)。此为同一提交的可安装开发候选，仍不等同正式发行。

- 候选 f936fe6（GPL）：手动查询本仓库公开正式版本，固定无凭据 GET，拒重定向/无自动安装；不上传文件、设置或已安装版本。Windows 473项450通过/23平台跳过，Mac两种架构各473项456通过/17跳过，Linux 473项457通过/16跳过，全部零失败；实际四架构安装、桌面烟测、旧版覆盖升级保留历史/规则/索引通过。Mac清单仍有12未知替身而安全拒绝写基线；下批只允许同根已独立核验的直接App重复替身去重。证据：[Windows](https://github.com/nendors/ShiNian/actions/runs/51847067794)、[覆盖升级](https://github.com/nendors/ShiNian/actions/runs/51847067726)、[Mac/Linux](https://github.com/nendors/ShiNian/actions/runs/51847067780)。此为开发候选，未正式发布。

- 候选 08b4e2a：Windows 474项450通过/24跳过、Linux 474项458通过/16跳过、Mac ARM 474项457通过/17跳过，均零失败，实际包验证与Windows旧版覆盖升级通过。Mac ARM实际App目录扫描12未知替身中11个被已独立验证的同根直接App安全去重，仍有1未知替身且保守拒绝写基线。Mac Intel 474项456通过/17跳过/1失败，唯一失败为实际原生Automator执行超过原60秒超时，到达安全拒绝分支。已单独复验该任务，未修改限制，不把三端结果冒称四端同提交通过。证据：[Windows](https://github.com/nendors/ShiNian/actions/runs/51851053292)、[升级](https://github.com/nendors/ShiNian/actions/runs/51851053344)、[Mac/Linux及复验](https://github.com/nendors/ShiNian/actions/runs/51851053302)。

- 08b4e2a 的 Mac Intel 同一任务复验仍失败：合成 Automator 实际执行超过60秒，474项456通过/17跳过/1失败，保留原两次失败，未提高生产超时或冒称四端通过。后继 016612e 的实际原生 Intel 测试通过（19.002秒），ARM 4.070秒；并针对Intel CI专属资源争用采用测试文件并发2，完整保留用例及实际60秒限制。
- 候选 016612e（GPL）：Windows 476项451通过/25跳过，Mac Intel/ARM及Linux各476项459通过/17跳过，全部零失败；实际四架构软件包，Windows从1.4覆装与卸载重装保留数据，通过源保留/拒重复且远端状态仍未验证。Mac Intel/ARM 的本地二进制下载来源属性实际经过文件系统worker匹配且不返回URL，Home Trash完整；应用扫描各11同根别名去重、1未知替身拒保存基线。114交互P95 Windows 48.3ms、Mac Intel两包134.4/135.7ms（单视口222.4ms）、ARM 68/67.6ms、Linux 50.4/50.4ms。四架构同一候选：[Windows](https://github.com/nendors/ShiNian/actions/runs/51854615598)、[Mac/Linux](https://github.com/nendors/ShiNian/actions/runs/51854615599)。[同机性能](https://github.com/nendors/ShiNian/actions/runs/51854615631)10000文件全扫描P95 223.718ms vs 1.4的231.628ms，摘要一致、并发16；增量4.073ms vs 0.541ms，不能声称所有路径提速。仍是测试候选、未正式发布。

- 候选871d5036（GPL）：Windows 478项453通过/25平台跳过；Mac Intel/ARM和Linux各478项461通过/17平台跳过，全部零失败。真实旧版覆盖升级与卸载重装、保留历史规则索引，合成同步保护源保留且拒绝重复；真实远端状态未验证。Mac Intel降低测试文件并发后真实Automator 6.059秒（原60秒生产上限未改变），ARM 3.813秒；Home Trash只读完整、App仍有1未知别名而不保存基线。双包全局114交互P95 Intel 150/134.8ms、ARM 68.2/67.5ms、Linux 50.4/50.4ms，Windows 48.2ms。四架构同提交实际[安装升级](https://github.com/nendors/ShiNian/actions/runs/51858096673)、[Mac/Linux](https://github.com/nendors/ShiNian/actions/runs/51858096696)、[Windows](https://github.com/nendors/ShiNian/actions/runs/51858096771)；这是开发候选，非正式发行。
- 535c9784 第三轮[真实两小时综合压力测试](https://github.com/nendors/ShiNian/actions/runs/51833592966)通过：7202秒，10000初始文件/10120监控，2381轮询、480真实事务、480历史、960输出、120重复阻断、120真实变更、11重启、0错误/0修正，最长轮询357ms。该证据专属于535c9784，不替代其他提交的长压。

- 候选3e8bd134（GPL）：Windows 479项454通过/25平台跳过，Mac Intel/ARM及Linux各479项462通过/17平台跳过，全部0失败。四平台实际构建与安装包验证、Windows 1.4覆盖升级/撤销/卸载重装保留历史规则索引通过。六份缺失原生许可原文独立哈希验证并进入安装证据；仍保留复合原生二进制许可审查范围。Mac Intel/ARM真实Automator 5.664/3.868秒，Home Trash完整；App目录各11同根替身去重、1未知仍拒写基线。114次交互全局P95 Windows47.9ms、Intel134.1/134.1ms、ARM67.6/67.9ms、Linux50.7/50.5ms。[Windows](https://github.com/nendors/ShiNian/actions/runs/51861789303)、[真实升级](https://github.com/nendors/ShiNian/actions/runs/51861789210)、[Mac/Linux](https://github.com/nendors/ShiNian/actions/runs/51861789103)；仍非正式发布。

- 候选a9d7e74：Windows 479项454通过/25跳过、Intel Mac及Linux各479项462通过/17跳过，三端0失败，实际覆盖升级通过、保留源且远端未验证。Intel Mac实际未知替身确认为嵌套目标（aliasNested:1），仍禁止写入基线；Mac ARM任务取消且无可读日志，不能判断成功或产品失败。Intel双包P95 134.6/172.1ms（部分视口327.4ms），Linux50.6/50.5ms、Windows48.4ms。[Windows](https://github.com/nendors/ShiNian/actions/runs/51864169064)、[覆盖升级](https://github.com/nendors/ShiNian/actions/runs/51864169094)、[原生](https://github.com/nendors/ShiNian/actions/runs/51864169058)。08:00已交付前一同提交四架构通过的3e8bd134测试包，非正式2.0。
- 多版本局部比较支持保留行序与重复行的有界LCS，显示双方行号、未对齐行总量及截断提示；完整原始文件哈希与归档/撤销安全门禁不变。本机双卷完整480项463通过/17平台跳过/0失败，真实文件专项7/7通过；Chromium fixture三视口、双主题、七导航与新比较交互通过（fixture往返P95不是Electron性能）。等待同提交四架构安装验收。

- 候选443b8f2：Windows 480项455通过/25平台跳过，Mac Intel/ARM和Linux各480项463通过/17跳过，四架构0失败。实际构建、安装、Windows覆盖升级和卸载重装保留记录；同步保护源保留且远端未验证。两Mac实际嵌套替身各1，均不记录基线；Automator Intel10.390秒、ARM2.725秒。真实使用114次交互全局P95 Windows47.8ms、Intel139.5/133.4ms、ARM83.1/67.2ms、Linux50.5/50.5ms。[Windows](https://github.com/nendors/ShiNian/actions/runs/51868046816)、[升级](https://github.com/nendors/ShiNian/actions/runs/51868046843)、[Mac/Linux](https://github.com/nendors/ShiNian/actions/runs/51868046872)。非正式发布。
- 纯文本严格解码修复：支持UTF-8和带BOM的UTF-16LE/BE，拒绝无效序列和NUL，旧宽松缓存不能用于此类新证据。真实四种编码、六种坏编码、旧缓存及实际整理链验证通过，保留原件、阻断回收，无目标输出。本机双卷481项464通过/17平台跳过/0失败（111786ms）；等待同提交原生验收。

- 候选090c872：严格文本编码与旧缓存专项在Windows、Mac Intel/ARM、Linux全部实际通过；Windows481项456通过/25跳过，其他各481项464通过/17跳过，全部0失败。实际安装升级、旧历史规则索引保留，合成同步源保留并拒重，远端未验证。两Mac实际1未知嵌套替身仍不写基线；Automator Intel10.631秒/ARM5.711秒。114交互全局P95 Windows48ms、Intel133.6/199.4ms（部分视口266.8ms）、ARM77.4/68.6ms、Linux50.7/50.5ms。[Windows](https://github.com/nendors/ShiNian/actions/runs/51871600269)、[升级](https://github.com/nendors/ShiNian/actions/runs/51871600290)、[原生](https://github.com/nendors/ShiNian/actions/runs/51871600265)。09:00已向用户提供此同提交四端候选，非正式发行。
- 版本预览明确上游24000字符截断与不完整末行；真实空与无法提取分别处理。仅版本文本比较不生成无用图像，手动改名预览独立保留。真实版本8/8、内容及CI门禁4/4，本机双卷482项465通过/17平台跳过/0失败（165738ms），等待四架构同提交实际验收。

- 候选6fda0ed：版本预览截断、空文本及提取失败专项四架构实际通过；Windows482项457通过/25平台跳过，其他各482项465通过/17跳过，全部0失败。真实安装升级及旧记录保留、合成同步源保留并拒重，远端未验证。双Mac各1未知嵌套替身仍拒写基线，真实Automator Intel11.998秒/ARM7.521秒。114次交互全局P95 Windows48ms、Intel133.7/134.8ms、ARM81.3/69.6ms、Linux50.5/50.5ms。[Windows](https://github.com/nendors/ShiNian/actions/runs/51874258903)、[升级](https://github.com/nendors/ShiNian/actions/runs/51874258925)、[原生](https://github.com/nendors/ShiNian/actions/runs/51874258899)。仍为候选。
- 本机新增Finder原生标签、颜色、注释规则只读，保留缺失和未知条件阻断、不直接回收。专项18项14通过/4平台跳过、全量双卷484项466通过/18跳过/0失败（155793ms）。需双Mac真实合成xattr原生验收，原生写入未完成。

- 候选4f3b20a：Windows与Linux实际通过，Windows旧版安装升级通过；两种Mac架构均在真实Finder合成xattr测试失败，根字符串的plutil JSON转换不能解码。保留[原始失败记录](https://github.com/nendors/ShiNian/actions/runs/51878024673)，10:00交付上一同提交四架构成功的6fda0ed测试包，不冒称本次四端通过。[同机性能](https://github.com/nendors/ShiNian/actions/runs/51878024705)：10000文件全扫P95 228.832ms vs 1.4的211.691ms，摘要一致；增量5.553ms vs 0.622ms，未宣称速度全面提升。
- 修复Finder限定二进制属性解析：用有界、非递归、只读的根字符串/平面字符串数组解析取代plutil JSON，严格验证偏移、引用、长度及字符编码；保留原生合成xattr测试，跨平台新增有效及恶意清单fixture。专项19项15通过/4平台跳过/0失败，需真实两Mac复验。
- 同步归档新增源目录、同步根、目标父链与暂存及安装身份核验，真实合成专项8/8通过；目录替换或链接拒绝写入，保留来源及恢复记录。修复Finder前的同步批次真实本机双卷486项468通过/18平台跳过/0失败（132027ms）；不等同真实同步客户端验收。
- Finder修复与同步安全合批后，本机完整第二卷回归487项469通过/18平台跳过/0失败（129214ms），八组独立Python plistlib生成的规范字符串/数组向量也通过。保持双Mac真实xattr测试原样，等待原生复验。

- 候选b7feaf58：Windows、Linux及Windows安装升级实际成功；两种Mac真实Finder fixture已经经过标签/颜色/注释的六个正负匹配、证据不泄露、链接拒绝及原始属性/文件字节保留核验，随后在恶意属性fixture试图使用仅创建接口覆盖已有属性时失败（原生EEXIST 17）。[原始双Mac失败](https://github.com/nendors/ShiNian/actions/runs/51881510001)保留；不把本次当四端通过。修正fixture：明确断言已有属性拒绝覆盖且原属性保持，再在独立文件设置异常属性原生检查拒绝，生产保护不改，双Mac仍须实机全量复验。新两小时综合长压已启动，证据独立归属于b7feaf58。
- b7feaf58 [同机性能比较](https://github.com/nendors/ShiNian/actions/runs/51881509966)：10000文件全扫 P95 117.534ms（1.4为161.881ms），扫描摘要一致；增量P95 0.678ms（1.4为0.381ms），范围索引重复查询0.539ms（1.4为0.416ms），没有宣称每条路径均更快。
- b7feaf58 四架构均实际通过同步归档目录别名与替换目标祖先专项，但本地合成路径测试不等于真实同步客户端。Windows487项461通过/26平台跳过/0失败，Linux487项469通过/18跳过/0失败；双Mac各487项469通过/17跳过/1失败（上述测试fixture）。修正后本机全量真实双卷回归ℹ tests 487，ℹ pass 469，ℹ fail 0，ℹ skipped 18，ℹ duration_ms 42737.368434；不更改生产保护。 

- 候选0af6731：Windows、Intel/ARM Mac、Linux同一提交全部实际测试、软件包和原生安装通过；真实Finder异常fixture与正常读取均通过，既有属性仍拒绝覆盖；11:00已交付同提交四架构测试候选。尚未正式发版，真实同步客户端、系统专属集成、第三方许可和正式验收未全部完成。
- 开始原生Finder可逆写入核心：独立二进制清单编码器与标签/指定色/注释修改规划，拒绝同名歧义及畸形值，保留旧值原字节；专用原生CAS只接受两种已知Finder属性，精确身份/原值及fd锁核验，默认不改复制创建保护。仅内部原语和隔离fixture，尚无规则或IPC入口，需接持久授权事务与撤销恢复。定向5项4通过/1 Mac平台跳过，真实双Mac测试待CI。
- 0af6731 实际全量计数：Windows487/461通过/26跳过，Mac双架构各487/470通过/17跳过，Linux487/469通过/18跳过，全部0失败。真实界面114交互全局P95 Windows47.8ms、Intel145.4/152.9ms、ARM68.9/68.3ms、Linux50.5/50.6ms。[Windows](https://github.com/nendors/ShiNian/actions/runs/51884007739)、[升级](https://github.com/nendors/ShiNian/actions/runs/51884007834)、[原生](https://github.com/nendors/ShiNian/actions/runs/51884007746)。真实安装保留源并拒绝重复，remoteStatus仍unverified。
- 11:00新原语合批本机真实双卷全量：ℹ tests 492，ℹ pass 473，ℹ fail 0，ℹ skipped 19，ℹ duration_ms 43917.489584；八组独立Python plistlib解码验证通过，渲染构建通过。

- cfb58595 实际双Mac原生Finder CAS隔离文件修改、精确原字节恢复、身份/旧值不符拒绝均通过。[Mac/Linux原生CI](https://github.com/nendors/ShiNian/actions/runs/51888194327) ARM及Linux完整成功，Intel独立已有Automator fixture报告成功退出但输出计数0（预期1），保留失败，已原提交单独复验，不改测试门限；Windows验证及安装升级通过，不将三端称为四端全过。
- 原生编辑独立持久登记：私有目录、独占文件、文件与目录fsync、来源身份/修订与完整内容和非目标属性核验、原值/目标值及撤销分阶段持久记录。真实本地登记重开、重复编号拒绝、链接/目录替换、非Mac拒绝通过；双Mac独立文件真实应用/撤销、注入登记失败前不写、结果登记失败后状态不确定且拒绝重复与撤销，等待实机CI。尚未注册规则、历史和用户IPC，不能宣称原生编辑用户功能完整。
- 持久登记合批最终本机完整真实双卷回归：ℹ tests 495，ℹ pass 475，ℹ fail 0，ℹ skipped 20，ℹ duration_ms 93438.798316；私有权限、登记伪造身份拒绝、重复ID、目录替换专项通过，Vite构建通过。

- 12:00 同提交 a9ba05c 四架构候选实际通过：Windows 495/465/0/30、Intel与ARM Mac各495/477/0/18、Linux495/475/0/20（总数/通过/失败/平台跳过）。[Windows升级](https://github.com/nendors/ShiNian/actions/runs/51891466606)真实保留历史/规则/索引及独立归档；[原生Mac/Linux](https://github.com/nendors/ShiNian/actions/runs/51891466612)两种Mac原生Finder登记、重开、原值恢复、文件变化与不确定操作拒绝均通过；此前cfb58595原Intel Automator失败原提交复验成功。四个候选包同SHA且非过期。实际同步客户端、系统媒体/快捷指令及第三方许可仍未完成，非正式版。
- 原生Finder终端规则接入候选正在验证：明确授权与字段有界、预览无写入、历史持久与硬链清理后正式提交、私有登记与历史绑定的人工撤销、导入/同步剥离及停用、未确认不重试；真实Mac规则和Electron IPC fixture新设为验收门禁。
- 接入候选真实本机完整第二卷回归497项477通过/20跳过/0失败（41879ms）；专项38项37通过/1跳过/0失败，Vite renderer 446.71kB / gzip136.79kB。新候选双Mac实际规则、已安装桌面IPC测试待CI。

- 12:30 b7feaf58 [实际两小时压力测试](https://github.com/nendors/ShiNian/actions/runs/51881509985)完成：7204秒、10000初始文件、10120监控、2371轮询、480真实事务/历史、960输出、120重复阻断、120变更、11重启、零错误/校正、最大轮询449ms，证据artifact17890682823，仅归属该提交。
- 9d74326：Windows/升级/Linux/ARM Mac实际通过，ARM源版及打包版Finder用户入口IPC真实执行和撤销均通过；Intel Finder专项也已通过，但原有真实Automator fixture超60秒，保留原失败、原提交单独复验。新验证脚本隔离Intel Automator完整测试文件，再运行所有其余测试，保持实际断言、生产60秒、无失败后的自动重跑，修正UI中旧30秒描述。
- 第三方许可新证据：Canvas 1.1.1 实际Linux x64原生SBOM 12项Skia vendor精确DEPS固定提交全部匹配；从每个实际仓库固定Gitiles版本获取18份许可/通知原文，SHA256、Git blob及大小核验入清单；打包验证实际各平台SBOM固定版本及原文哈希。包含FreeType FTL信用及IJG声明。嵌套许可、二进制对应和Electron/Chromium仍待审，不声称全部完成。
- 四个 npm 注册表目标原生包实际下载并独立校验锁定 SHA512（约55MB），每个平台包内SBOM 12项固定版本全部相同；记录原始SBOM SHA256并打包复核。许可/触发路径专项8/8，本地生成51包许可汇总580578字节，Vite446.71kB/136.79gzip。仍不代表完整二进制源码义务已满足。
- 四份真实包内SBOM均为138项，9项未声明、4项MPL-2.0；未声明名称/版本一致（只有各自平台复合 .node 名称不同）。前6个registry和2个workspace原文证据、4个MPL源码已单独记录，复合二进制项仍不能从父许可证推断。
- 实际本机第二卷使用新分区运行器执行全部85个测试文件：隔离3项2通过/1平台跳过；剩余496项477通过/19平台跳过，合计499/479/0/20，零失败（合计约171秒）。未改变真实Mac Automator断言、生产时间限制。

- 13:00 当前候选 c395998 四架构真实全部通过：Windows500/470/0/30、Linux500/480/0/20、Mac ARM500/482/0/18（默认Node测试发现独立分区脚本作为额外一项，后续改名避免），Intel隔离3/3/0/0加496/478/0/18，共499/481/0/18；独立真实Automator用时10.7秒且原断言不变，源码及包版Finder操作通过，四架构真实许可证据与安装均通过。9d74326的原Intel复验及完整四端也已通过、13点发用户。c395998四包同SHA核验有效，待14点进展再发。
- 新运行时许可证据：实际精确Electron DEPS锁定Node和Chromium，获取3份原始上游许可并核对Git blob和SHA256，加入实际打包。新增构建/实际安装通知完整性与主进程运行时版本门禁，四端仍需实际CI，非已完成许可审查；Intel分区运行脚本改名，避免Node默认测试发现额外运行。新增原生Finder全部标签及注释明确清除，现值缺失无动作、原始字节登记、其他属性保留、精确撤销，待双方Mac真实专项。
- 13点新合批已实际完整本机双卷503项482通过/21平台跳过/0失败（40326ms），运行时许可/现有许可/触发专项10/10，Finder专项10项7通过3平台跳过，Vite447.11kB/136.90gzip。实际四端运行时完整通知和版本门禁尚待新CI。c395998 Intel源版1280浅色单视图P95 310.6ms，整体134.6ms；包版整体142.1ms，不宣称每个单视图都达标。

- 13:30 回归55d5af9：Windows源码测试、Linux与两种Mac真实安装包及运行时两份原始许可字节与版本核验成功，双Mac Finder明确清除与撤销通过；Windows独立候选安装升级任务在打包前失败，Electron 45 npm 包按需下载安装二进制，旧取得许可步骤没有先触发该入口。保留原失败 [51900307150](https://github.com/nendors/ShiNian/actions/runs/51900307150)，已修复准备步骤先解析锁定的Electron入口，严禁外部覆盖、验证实际可执行路径后继续原始许可和安装门禁；新增独立懒加载回归（3/3），待四架构真实重新验证，不降门禁。

- 14:00 同提交7e052dd真实四端成功：Windows504/473/0/31、Linux504/483/0/21、ARM Mac504/486/0/18、Intel Mac独立3/3/0/0加501/483/0/18，即504/486/0/18。Windows升级安装、历史/规则/索引与卸载重装保留，实际Electron45.3.3/Node24.22.3/Chromium156.0.8078.100及两份原始运行时通知在四架构完整验证；两种Mac实际Finder清除和撤销。四包相同提交且无过期。源及包UI整体P95 Windows48.3ms、Linux50.5/50.5、ARM67.1/74.1、Intel133.9/134.8。该候选不是正式版，原生复合组件对应源码、真实同步客户端等仍待。
- 新X03独立原地重命名已接入规则编辑、诊断、实际pipeline、恢复中心只读账本和历史撤销，核心隔离12项零失败，含精确身份、日期、冲突、重启与中断。新增四端真实桌面预览/文件操作/持久登记/撤销/防重门禁；当前仍开发候选。
- 本轮实际本机完整第二卷508项487通过/21平台跳过/0失败（114344ms，开始后新增两专项另验），独立改名+规则同步新增专项4/4，包含同内容冲突不回收、清理编号、不同动作也禁止未确认身份自动处理及同步导入停用；Vite450.41kB/137.39gzip。另新增真实桌面规则编辑器保存与IPC入口测试，待同提交四架构CI。

- 14:30 e82afe1 Windows/Intel Mac/Linux 真实规则编辑、IPC预览、执行、历史撤销、防重复全部通过（510总项各平台0失败）；Windows独立安装升级保留历史成功。ARM本轮首次队列未开始即取消，无日志，不声称已通过，已原提交仅重新调度ARM。当前完整候选仍7e052dd。同步额外目标复核与Finder动态变量新本机513项492通过/21跳过/0失败（104785ms）；下一合批待四架构CI。
- 实际核对Canvas固定Cargo.lock与SBOM全部123 registry crate原始归档、SHA256（总18,201,123字节）、许可表达式、226原始通知引用（87去重文本、311043字节）；七个归档无独立许可文本从确切crate VCS commit根许可补齐，selectors保留源头MPL文件头和既有MPL全文。构建增加实际SBOM覆盖、原Cargo lock、原文区间双重校验。非全原生法律结论。

- 15:00 e82afe1 ARM原排队取消后真实复跑通过，四架构510项零失败，实际独立原地改名全验收。15:30 e8771d4实际Windows514/483/0/31、Linux514/493/0/21、ARM514/496/0/18、Intel独立3/3/0/0加511/493/0/18；Windows安装升级、四端原始Rust许可与同步额外目标全部保留、双Mac动态Finder工作流及历史撤销源/包均通过。同SHA四个包API核实未过期，真实UI P95 Windows47.8、Linux50.4/50.4、ARM69.7/68.5、Intel133.5/167.4ms。正式版尚待同SHA完整验收。
- 新增本机智能文件夹：独立持久筛选、只读元数据、根目录身份核验、保护目录与分页。专项4/4（含实际后台进程），真实IPC和安装包待验。

- 16:00 1479a04实际四端518项零失败，Windows487/31、Linux497/21、ARM500/18、Intel独立3+515（500/18），真实智能查询源/包、升级及许可通过；UI P95 Windows47.9、Linux50.7/50.5、ARM67.9/67.6、Intel134/133.7ms。同一Windows机器1.4与2.0实际比较：10,000项结果及摘要一致、lstat并发16、10,100调用；全扫中位108.66→121.22ms，P95 132.87→137.44ms；单变化中位0.253→0.282ms，P95 0.434→3.831ms（5次样本首笔波动大），重复范围索引中位0.353→0.436ms，双方仅1条SQL记录。保留真实波动和轻微退化，不宣传全面变快，正式同提交门禁仍需复验。
- 新增应用残留人工归档真实安全事务：二次确认、完整应用清单和精确用户目录重检、身份与完整目录变化阻断、同卷不覆盖、历史先保存再回收隔离原件，撤销可还原。隔离专项3/3（含历史写入失败保留双份），真实用户原生完整清单未验证，不自动移除。

- 新增同名不同内容冲突的单项人工另存：来源副本名由指纹前12位导出，已存在相同副本不重复创建，确定原目标不被纳入受管覆盖历史，禁止自动模式、冲突覆盖或删除。增加实际IPC与源/包验收。

- 16:30 1376290实际Windows 523/492/0/31 与升级安装、Linux523/502/0/21和原生包通过；Intel Mac独立3项加520/502/0/18、源版新冲突功能及UI P95 134.7ms通过，但真实包版GPU初始化失败后分类编辑列表在固定20ms观察点尚未正确加载（[原失败证据](https://github.com/nendors/ShiNian/actions/runs/51920162230/job/160525285882)）；ARM未得到执行日志。不能算四端通过。分类初始化改为首次打开时在绘制前初始化并保护草稿，烟测按实际列表及对话框状态有界等待，不取消行数/后续操作或独立P95门槛，等待新的四端真实验证。

- 新增本机EML头部From条件：独立后台读取最多32KiB前缀、仅解析明确单个From、缺失及歧义阻断，证据不返回邮件地址或正文、禁直接回收。隔离专项2/2（含实际后台和无敏感证据），真实源/包复制fixture待CI，不等于Mail/Outlook原生附件或邮件来源。

- 17:00 177f59c真实四端525项零失败：Windows494/31、Linux504/21、ARM507/18、Intel独立3加522/504/18=507/18；真实源/包EML、冲突双方保留、Intel分类弹窗、Windows安装升级均通过。四端同SHA且未过期。UI P95 Windows48、Linux50.4/50.5、ARM67/68.1、Intel134.9/138ms。同runner真实1.4/2.0比较：10k全扫中位160.85→158.21ms/P95 173.19→195.51，单变化中位.250→.336ms/P95 .517→2.970，范围索引重复中位.505→.624ms（各仅1条SQL记录）；不宣称全面性能提高。
- 新增SFTP中断只读核验：历史绑定配置ID、目标URL与随机暂存及长度/SHA，拒绝新主机/配置漂移，指纹核验，分别判定最终和暂存的完整内容、不同长度或未知，短文件不续写、不改原工作流状态。真实回环专项9项（前8项及新增实际持久中断记录分别通过），不冒称自动续传。

- 新增FFmpeg固定源码证据：Chromium DEPS确切 blob f4343b9d，FFmpeg commit9db86ce，实际19MB两次下载容器哈希不同但完整Git tree92494155一致（11114文件97,656,731B），Electron四份补丁原文和原GN配置逐一核git blob并在实际树顺序apply通过。新增正式源附件的必要验证，Python离线实测完整树和构建输入通过，独立Source-NOTICE；仍不宣称实际重建或其他运行时义务完成。

- FFmpeg源附件正式相同脚本在线实测第三次归档下载成功（实际压缩SHA256 0fed3f3659a37ab028b92b7f55c61628eac72fd44c381ba66af33c85746bd776；完整11114文件、原树92494155一致），生成VERIFIED-TREE.json及全部原始补丁/配置。离线两份压缩归档亦通过；许可专项8/8。

- 18:00 候选 183c99e 四端实际529项零失败：Windows498/31、Linux508/21、ARM与Intel511/18（Intel独立3+526）。ARM原队列取消且无日志，单独重跑实际成功。真实源版/安装包回归、SFTP实际回环只读恢复、FFmpeg固定源码输入门禁、EML条件与冲突双方保留通过。Windows实际升级安装通过。实际UI整体P95 Windows48.1、Linux50.6/50.5、ARM82.7/68.7、Intel134.3/135.7ms（Intel源版一视图200.6ms）。同SHA四候选包在Actions可下载，正式仍1.4.0。
- 本机隔离Linux万文件长测初扫2.803秒、307秒24事务48输出、99轮询、0异常/校正后环境会话中断；不是两小时通过。之前 Windows 真实完整两小时证据保留；当前候选正式长测仍需复验。
- 修复潜在同步保护根路径大小写/Unicode别名绕过：新增保守 portable 比较仅用于禁止边界（不能授权写入），精确根优先，并在实际同步安全归档入口独立核验来源重叠。实际隔离文件测试10/10通过，新增两项，覆盖别名路径源及目标、非重叠同名前缀、零事务/不回收；等待四端验证，不称实际远端已完成。

- 19:00 候选 9f2f534 四架构实际531项零失败（Windows500/31、Intel与ARM513/18、Linux510/21）；实际安装升级成功；UI整体P95 Windows47.8、Intel134.2/133.8、ARM66.8/78.9、Linux50.5/50.6ms。同源万文件两小时实际长测运行中，未提前标为通过。正式仍1.4。
- 后续SFTP安全加固：持久登记绑定原主机指纹摘要、同URL身份变更和旧无绑定一律不连接，旧登记不改，真实回环专项待四端确认。

- 19:45后停止卡包图像设计、恢复拾年全力优先。新增主动选择目录的超龄未完成下载只读检查，非递归、不自动处理，Windows新增直接属性探测选项保持既有递归默认。实际单层元数据、分页、源字节/旧历史不变、身份变化及同步/私有别名拒绝专项；正式原生回归待确认。

- 20:00核验5099dd5 Windows实际536项0失败，真实目录junction非递归属性、下载检查IPC与真实安装升级通过。同一runner的本轮全扫描中位212→223ms，尾延迟及单文件/范围索引比原1.4稍慢，绝不宣称全面更快；实际两小时门禁仍继续。
- 后续碎片人工归档：候选不自动删除，用户两次确认、独立同卷512MiB上限、无覆盖且两份独立内容验证、历史保存前保留私有原件、可恢复及撤销。3项隔离实际专项通过，正式四端回归待验。

- 20:30核验686c092四架构真实539项0失败、真实安装升级通过，手动下载碎片可撤销归档、历史失败保留两份独立字节、实际来源/安装包只读和未授权拒绝均通过；同SHA候选四端包已生成。9f2f534两小时真实7204秒长测零失败，5099dd5同源独立长测继续。
- 后续SFTP中断恢复补充：用户只读核验后可明确确认新建一次独占暂存完整重发同文件，原主机/路径/内容证据锁定，若远端最终存在不写入；独立持久状态阻止重启重发/原工作流后续动作，旧暂存不动，非自动断点续写。真实隔离SSH回环12/12通过，四架构待复验。

### 2026-12-27 01:00 候选证据（非正式）
- `99548f74b3b870a077c9018d09a1d845f47f3405` 实际两小时监控（[运行 51956467271](https://github.com/nendors/ShiNian/actions/runs/51956467271)）：7204秒，初始10000文件、10120监控、2338次轮询、480项真实事务/960输出、11次重启、0错误/0校正。不同提交不得引用为本次正式长测。
- `c0b862fcff84398e40a9a4f53666885b7adc7cbf` 实际 Windows 559项（527通过/32平台跳过）、Intel及Apple Silicon各559项（537通过/22平台跳过）、Linux 559项（535通过/24平台跳过），各零失败。Windows [实际升级](https://github.com/nendors/ShiNian/actions/runs/51975210640)，[三架构实际原生与安装包](https://github.com/nendors/ShiNian/actions/runs/51975210527)；两Mac及Linux的本地离线命名反馈实际重启后仍存一条，Windows实际精确身份通过。Intel源版总P95 184ms、包版133.9ms，部分视口仍超200ms；不得声称所有视口均达标。
- 最新UI派生结果复用提交 `63c7876c9285cd9e274242e8003335ef0ad883c6` 本机559项零失败；原生新候选待复验。正式版仍1.4.0，真实同步客户端及最终72项与九门槛尚未完成。

## 2026-12-27 03:00（北京时间）最新完整开发候选

- 96e4c68c2925bd8f703c7eb2849aefbb3fa6b091：四架构565项全部零失败（Windows531/34平台跳过，Intel/ARM/Linux各541/24跳过）。四架构实际 Git 索引审核 388 项、28 Markdown、58本地链接、155源码模块零错误和词法疑似未引用项；Windows 覆盖升级与卸载重装、真实 Mac/Linux 双包四件说明/许可原文哈希匹配均通过。实际 UI 源/包全局P95 Windows47.7ms、Intel134.1/133.9ms、ARM74/68.1ms、Linux50.6/50.5ms；本次实测各视口P95均低于200ms（最高Intel195.1ms）。
- Linux 真实本机挂载两种 FreeDesktop 回收站只读格式及安装包独立卷入口测试通过；受保护同步归档使用隔离合成文件校验，不替代真实群晖或第二设备。
- [Windows](https://github.com/nendors/ShiNian/actions/runs/51990284246/artifacts/17928223435)｜[Intel](https://github.com/nendors/ShiNian/actions/runs/51990284218/artifacts/17929407198)｜[ARM](https://github.com/nendors/ShiNian/actions/runs/51990284218/artifacts/17927719990)｜[Linux](https://github.com/nendors/ShiNian/actions/runs/51990284218/artifacts/17928817583)。实际原生候选和四架构 A03 的61项逐项日志均通过，非正式发布。
- 独立历史候选7f5d2c5真实[两小时长测](https://github.com/nendors/ShiNian/actions/runs/51959989726/artifacts/17927502521)：7202秒，10000初始/10120监控，2376轮询、480真实事务、960输出、11重启、0错误/0修正，最长轮询365ms，正式候选仍需同SHA重新验收。

## 2026-12-27 04:00（北京时间）：568 项候选及主题复验

- 52cdf0e4dfc15d404f4b2031aa4c0bd666fa2182：Windows 568/534/0/34；Linux、ARM、Intel 各568/544/0/24（总项/通过/失败/平台跳过；Intel 3项独立执行加565项主套件）。[Windows源版](https://github.com/nendors/ShiNian/actions/runs/51997892115)、[实际覆盖升级、卸载重装](https://github.com/nendors/ShiNian/actions/runs/51997891982)、[三架构原生复验](https://github.com/nendors/ShiNian/actions/runs/51997892036)。Windows、Linux、ARM 整体通过；Intel 单元零失败，但真实桌面在1440×900深色切换时报告 Real theme was not applied，未完成源码烟测和打包，不属于完整四架构候选。
- 实际界面总P95：Windows48.1ms，Linux源/包50.5/50.5ms，ARM67.9/71.4ms；Intel 未完成整组，1280×720深色视口P95 232.8ms，不补造总值。此前完整565项候选链接仍有效。
- 修复方向：明确主题在 React 布局阶段应用，只有「跟随系统」订阅媒体查询；实际烟测通过设置控件发起并核验持久状态、DOM与真实背景色，等待连续两帧正确状态，5秒明确失败期限，不依赖60ms固定延迟。主题切换耗时单列，不替代或降低既有114个交互样本 P95≤200ms 门槛。实际构建后的 Chromium 夹具（非真实IPC）使用180ms延迟偏好保存及系统外观切换，1280×720、1440×900、1920×1080 三视口、两主题/七视图通过；其含Playwright往返的P95为227.0/180.2/137.5ms，不能作为原生A06通过证据。四架构原生修复复验待运行。

## 2026-12-27 04:30（北京时间）最新完整开发候选

- 7a88cfed4ea10482c7985b838183c825a7b0ae83 四架构各570项零失败，Windows536通过/34平台跳过；Intel、ARM、Linux各546通过/24平台跳过（Intel 4项独立+566项主套件）。真实原生源码/包各6主题组合验证，Intel 原失败修正实测通过；实际UI全局P95 Windows47.9ms，Linux50.5/50.5ms，ARM67.4/67.1ms，Intel134.6/150.8ms。Intel包版个别视口239.6ms，主题切换最高233.9ms（源码），不声称每视口均小于200ms。两Mac原生Automator实际暂存后拒绝变化输入的专项通过。四架构A03同一61项实际日志各61/61零失败；真实Git索引391项、28 Markdown、59本地链接、155源码模块零错误；Windows覆盖升级及两次安装4件说明/许可、Mac/Linux双包4件说明/许可精确字节均通过。
- 下载同提交的临时候选：[Windows](https://github.com/nendors/ShiNian/actions/runs/52002027101/artifacts/17933173558)｜[Intel](https://github.com/nendors/ShiNian/actions/runs/52002027203/artifacts/17933569149)｜[ARM](https://github.com/nendors/ShiNian/actions/runs/52002027203/artifacts/17933680712)｜[Linux](https://github.com/nendors/ShiNian/actions/runs/52002027203/artifacts/17933061962)。本轮未完成真实同步客户端及原生系统媒体索引/实际授权Shortcuts验收；正式版仍1.4.0。

- 新增C20本机图片原始宽/高像素条件；PNG/JPEG/GIF/WebP 合成真实文件、边界损坏、预览日期投影时独立版本凭据、实际归档保留来源和同步保护拒绝均通过（5项）。实际构建后的浏览器夹具三视口可选择高度、比较操作与像素值（未连接真实IPC）；同轮浏览器往返导航P95 304.9/263.5/147.5ms，不替代原生交互验收。新Electron源码/包的真实预览、复制与不明头部拒绝已加入烟测，待真实CI。

## 2026-12-27 05:00（北京时间）最新完整开发候选

- bdf70b19cf149a01f4952486094d10756afc3658 四架构各575项零失败（Windows541/34平台跳过，Intel/ARM/Linux各551/24；Intel 4项独立+571主套件）。Windows实际源码图片尺寸预览/复制与未知拒绝通过；Mac/Linux源码与包均通过，Windows覆盖升级/卸载重装及Mac/Linux双包4件说明与许可字节一致。四架构61项A03逐名称均实际通过，实际Git索引393项，28 Markdown、59链接、156源码模块、零错误及词法候选。实际UI全局P95：Windows47.9ms，Linux50.5/50.4ms、ARM68.8/75.3ms、Intel166.1/134.4ms；Intel源版1440×900浅色视口306.6ms，单次主题切换最大732.2ms，不能把全局达标说成全部视口达标。
- 同机Windows [对比证据](https://github.com/nendors/ShiNian/actions/runs/52005529717/artifacts/17933484093)：1万文件完整摘要相同，10100次lstat、峰值16；1.4→候选完整中位156.05→167.83ms、P95 158.50→176.68ms（5次样本）；单项事件中位0.261→0.331ms、P95 0.452→3.339ms；3万无关索引记录时两版SQL均仅1行，重复查询中位0.478→0.601ms。候选略慢，不宣传所有性能更快。
- 同候选四架构：[Windows](https://github.com/nendors/ShiNian/actions/runs/52005529673/artifacts/17934950411)｜[Intel](https://github.com/nendors/ShiNian/actions/runs/52005529715/artifacts/17935006011)｜[ARM](https://github.com/nendors/ShiNian/actions/runs/52005529715/artifacts/17934399964)｜[Linux](https://github.com/nendors/ShiNian/actions/runs/52005529715/artifacts/17934399512)。正式1.4.0未变，真实同步与原生系统媒体/授权快捷指令验收仍有缺口。

### 针对Intel视图响应的下一候选

保持规则、历史、设置、工作台内容树挂载，仅切换父section可见性；对输入状态及明确依赖的操作回调复用构建元素，避免切换标签时重新构建不相关的卡片；搜索、分页、运行计划草稿与后端新状态仍须准确刷新。真实源码/包增加切换历史再返回规则后搜索保持的检查，不计入也不减少现有114样本。隔离Chromium（非真实IPC，1440×900、26规则、同机交替4轮、每版84次三帧导航）全局P95 53.4→51.6ms、最大82.9→66.6ms，规则导航12次P9582.9→66.6ms，属于小样本本机结果，原生Intel仍待复验。尝试的扫描微优化在同机11轮1万文件的完整结果（含精确元数据和顺序）一致，但全量P95 239.43→287.57ms、排除目录波动及单项事件波动不稳定，未合入，也不放弃文件身份校验来追求速度。

### 版本整理界面异步结果保护（开发候选）

发现真实界面在版本比较或归档预览未返回时，切换到其他页再返回会清空选择，但旧异步结果仍可能重新出现。新增界面选择/作用域版本、同步失效及在途操作锁：切页、切换来源、搜索、刷新、重新选择或关闭开发者开关，立即失效旧比较/计划；迟到响应不向新选择展示，不执行或自动重试。已经由用户明确提交的真实归档仍等待结果、保留全局历史并报告确切结果，不因换页重放。确认前必须有当前选择、比较与计划，禁用期间不允许发起。后端原有精确身份/摘要、事务与恢复检查不变。

实际构建版 Chromium 隔离夹具三视口通过：等待中的比较→切页→释放旧结果，结果不再出现；等待中的归档预览→切页→释放旧计划，不出现确认按钮、不调用归档；重新选择的新计划显式确认仅一次；开发者开关禁用及恢复正确。此为带可控延迟的真实渲染测试，非真实文件IPC；同SHA真实原生复验仍待运行。

### 命名整理候选和改名确认的界面隔离（开发候选）

命名整理的翻页、刷新或离开页面曾可能保留上一页的识别结果和改名令牌；切页还会解除实际在途操作的忙状态。现在以作用域版本和同步失效清除旧选择，迟到识别结果不进入当前页面；开发者关闭功能即失效旧确认。已明确提交的改名保留实际在途锁、全局结果和历史，不隐式重试。当前文件名、令牌和学习选项随明确确认固定，未确认操作不会改文件；后端精确身份与恢复验证不变。真实构建版使用隔离可控延迟夹具验证切页旧识别、翻页、禁用/恢复及已提交后切页仅执行一次；不是实际原生IPC验收，须继续同SHA四平台回归。

**已复验的同一候选 73a927b99c18be6468dd5895883f7d5b3dceac6a**：Windows、Intel Mac（4+571）、ARM Mac、Linux 各575项零失败（Windows 541通过/34平台跳过，其余551通过/24平台跳过）；每架构61个A03名称实际通过。Git索引393路径、28 Markdown、59本地链接、156源码模块、0错误/词法候选。实际Windows覆盖升级/卸载重装、历史/规则/索引与独立备份保留；Mac/Linux安装两种包、四件文档/许可精确一致。界面全局P95 Windows48.2ms、Intel135.1/133.4、ARM73.1/83.7、Linux50.7/50.5（源码/包）；Intel源版个别视口233.8ms、ARM包版个别视口245.6ms，不能宣称所有视口均低于200ms。候选包：[Windows](https://github.com/nendors/ShiNian/actions/runs/52011486636/artifacts/17936946440)｜[Intel](https://github.com/nendors/ShiNian/actions/runs/52011486653/artifacts/17936378977)｜[ARM](https://github.com/nendors/ShiNian/actions/runs/52011486653/artifacts/17937570080)｜[Linux](https://github.com/nendors/ShiNian/actions/runs/52011486653/artifacts/17936973266)。仍非正式2.0。


### 文件头签名范围与证据安全（开发候选）

发现旧文件头规则在不支持的格式返回 `false`，会使否定组合甚至后续规则把无证据当已知不匹配。新规则要求原始精确版本（独立日期投影）、源路径父链与句柄，边界未知和仅在线阻断，且文件头不是完整文件证据，直接回收规则拒绝。最多读16字节，支持WAV/FLAC/7-Zip/RAR 4/5/GZIP/XZ签名，不解码、解压，也不声称验证整个档案；已知不同签名可以明确不匹配。三项实际隔离测试完成：六种文件签名、未知否定与后续危险规则阻断、原始文件日期投影及同字节替换拒绝。新增实际Electron源/安装包GZIP文件误扩展与不支持格式预览/复制/原件保留烟测，待CI。

### 07:00 已核验同候选与系统云目录保护开发批

1bd0f7097d1978ebaf15a3e0501ef5b4921e8867 四架构各578项零失败（Windows544/34平台跳过，Intel/ARM/Linux554/24；Intel4+574独立测试）。每架构61项A03实际按名称通过；真实Git索引394路径28 Markdown59本地链接156源码模块0错误/词法候选。Windows源版、三原生平台来源和安装包真实GZIP签名预览/复制与未知拒绝通过；Windows覆盖升级/卸载重装及Mac/Linux两种包和四件手册许可通过。全局实际界面P95 Windows48.2，Linux50.5/50.6、Intel133.5/134.6、ARM69.3/81.5ms（源/包）；Intel包版1440×900浅色视口335ms，单次主题切换最大507.4ms。实际同机Windows 1.4→2.0扫描10000文件完整摘要相同，峰值16，完整中位215.40→226.66ms、P95 237.35→240.59ms；单项中位.364→.455/P95 .681→3.845ms；3万无关索引SQL均仅1行、重复中位.695→.852ms，不称全面更快。证据：[性能](https://github.com/nendors/ShiNian/actions/runs/52018996221/artifacts/17940031309)｜[Windows](https://github.com/nendors/ShiNian/actions/runs/52018996180/artifacts/17939473364)｜[Intel](https://github.com/nendors/ShiNian/actions/runs/52018996264/artifacts/17940136760)｜[ARM](https://github.com/nendors/ShiNian/actions/runs/52018996264/artifacts/17939641952)｜[Linux](https://github.com/nendors/ShiNian/actions/runs/52018996264/artifacts/17939219346)。

后续批次针对macOS系统CloudStorage按需目录：依据客户端公开目录布局，默认从自动扫描/监控、归档、文件内容读取、撤销、改名、回收和恢复清理中排除，不试图水合或识别具体客户端。子目录标记不能放宽此边界。保留普通本机同步根的既有显式授权安全复制方式；平台非Mac不增系统根，保留Windows历史OneDrive逻辑。配置32项上限不变，内部自动根合并的检查限64。隔离路径测试和原生Mac候选测试使用自造目录，不碰真实用户目录；实际安装第三方客户端和第二设备尚未通过，不能称已实机兼容。


### 09:30 同一候选的实测证据与下一开发批

bb95f28f2ceaa450ff36b94ecd9f77639a375d85 的四架构各581项零失败（Windows546/35、Linux556/25、Intel与ARM557/24；平台专属跳过）。61项故障注入逐名称真实通过，Mac两架构合成系统按需目录保护实际通过；原生安装、Windows覆盖旧版和卸载重装、真实手册许可一致。Intel真实Automator首次64.691秒输出0失败，保留原证据，同SHA复验通过；ARM两次矩阵取消、第三次真实通过。实际同SHA Windows连续7202秒、10000初始文件/10120最终监控、2369轮询、480实际事务、960输出、120重复阻断、120变更、11重启、0错误/校正、最大轮询431ms，[真实报告](https://github.com/nendors/ShiNian/actions/runs/52022571864/artifacts/17945777969)。未等同正式版或实际第三方同步客户端，不省略其余验收项。

下一开发批扩展当前日历日期区间，不改变已有规则、不隐含自动触发：界面明确当前日期与已有文件定时扫描分离；无效时钟不视为不匹配，不执行后续危险规则。当前专项20项、16通过、0失败、4平台跳过；本机完整582项、556通过、0失败、26平台跳过（79222ms）；源/包桌面真实规则IPC待原生CI验收。
