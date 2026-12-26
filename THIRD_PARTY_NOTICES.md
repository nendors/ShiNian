# 第三方组件与许可

拾年（ShiNian）为独立开发的本地文件整理工具，与 Noodlesoft 或其 Hazel 产品无隶属、授权或背书关系。技术文档中对其他产品的提及仅用于功能比较。第三方商标分别归各自权利人。

本项目 2.0 起自有源代码采用 package.json 声明的 GPL-3.0-only 许可证，详见 [LICENSE.md](LICENSE.md)。既有 ISC 发布及其原版权通知继续有效，见 [旧版 ISC 声明](licenses/ShiNian-1.x-ISC.txt)。依赖项分别按其上游许可证授权，不被项目许可替代。以下锁定清单依据对应版本的 package-lock.json；平台专属可选组件仅在相应系统安装。JSZip 选择 MIT 许可分支；OCR 语言包的包装代码声明 MIT，上游 Tesseract 语言模型适用 Apache-2.0（[tessdata](https://github.com/tesseract-ocr/tessdata/blob/main/LICENSE)）。Electron、Chromium、Skia、原生二进制及其传递依赖应保留原许可证及通知。公开源代码不包含下载的第三方依赖或用户数据，正式二进制发行前需复核实际打包的依赖、许可证文本和原生组件 SBOM，不以此清单冒充完整法律审计。

| 运行时依赖 | 版本 | npm 声明或已核对上游许可 |
|---|---|---|
| `@napi-rs/canvas` | 1.1.1 | MIT |
| `@napi-rs/canvas-android-arm64` | 1.1.1 | MIT；平台可选 |
| `@napi-rs/canvas-darwin-arm64` | 1.1.1 | MIT；平台可选 |
| `@napi-rs/canvas-darwin-x64` | 1.1.1 | MIT；平台可选 |
| `@napi-rs/canvas-linux-arm-gnueabihf` | 1.1.1 | MIT；平台可选 |
| `@napi-rs/canvas-linux-arm64-gnu` | 1.1.1 | MIT；平台可选 |
| `@napi-rs/canvas-linux-arm64-musl` | 1.1.1 | MIT；平台可选 |
| `@napi-rs/canvas-linux-riscv64-gnu` | 1.1.1 | MIT；平台可选 |
| `@napi-rs/canvas-linux-x64-gnu` | 1.1.1 | MIT；平台可选 |
| `@napi-rs/canvas-linux-x64-musl` | 1.1.1 | MIT；平台可选 |
| `@napi-rs/canvas-win32-arm64-msvc` | 1.1.1 | MIT；平台可选 |
| `@napi-rs/canvas-win32-x64-msvc` | 1.1.1 | MIT；平台可选 |
| `@nodable/entities` | 3.1.0 | MIT |
| `@tesseract.js-data/chi_sim` | 1.0.0 | MIT |
| `@tesseract.js-data/eng` | 1.0.0 | MIT |
| `anynum` | 1.0.1 | MIT |
| `asn1` | 0.2.6 | MIT |
| `basic-ftp` | 6.2.8 | MIT |
| `bcrypt-pbkdf` | 1.0.2 | BSD-3-Clause |
| `bmp-js` | 0.1.0 | MIT |
| `buildcheck` | 0.0.7 | MIT（上游 LICENSE 文本）；平台可选 |
| `core-util-is` | 1.0.3 | MIT |
| `cpu-features` | 0.0.10 | MIT（上游 LICENSE 文本）；平台可选 |
| `fast-xml-builder` | 1.3.2 | MIT |
| `fast-xml-parser` | 5.12.1 | MIT |
| `idb-keyval` | 6.3.0 | Apache-2.0 |
| `immediate` | 3.0.6 | MIT |
| `inherits` | 2.0.4 | ISC |
| `is-unsafe` | 2.0.3 | MIT |
| `is-url` | 1.2.4 | MIT |
| `isarray` | 1.0.0 | MIT |
| `jszip` | 3.10.2 | (MIT OR GPL-3.0-or-later) |
| `lie` | 3.3.0 | MIT |
| `nan` | 2.30.0 | MIT；平台可选 |
| `node-fetch` | 2.7.0 | MIT |
| `opencollective-postinstall` | 2.0.3 | MIT |
| `pako` | 1.0.11 | (MIT AND Zlib) |
| `path-expression-matcher` | 1.6.2 | MIT |
| `pdfjs-dist` | 6.5.438 | Apache-2.0 |
| `process-nextick-args` | 2.0.1 | MIT |
| `react` | 19.3.1 | MIT |
| `react-dom` | 19.3.1 | MIT |
| `readable-stream` | 2.3.8 | MIT |
| `regenerator-runtime` | 0.13.11 | MIT |
| `safe-buffer` | 5.1.2 | MIT |
| `safer-buffer` | 2.1.2 | MIT |
| `scheduler` | 0.28.0 | MIT |
| `setimmediate` | 1.0.5 | MIT |
| `ssh2` | 2.0.0 | MIT（上游 LICENSE 文本） |
| `string_decoder` | 1.1.1 | MIT |
| `strnum` | 2.5.1 | MIT |
| `tesseract.js` | 7.0.0 | Apache-2.0 |
| `tesseract.js-core` | 7.0.0 | Apache-2.0 |
| `tr46` | 0.0.3 | MIT |
| `tweetnacl` | 0.14.5 | Unlicense |
| `util-deprecate` | 1.0.2 | MIT |
| `wasm-feature-detect` | 1.10.1 | Apache-2.0 |
| `webidl-conversions` | 3.0.1 | BSD-2-Clause |
| `whatwg-url` | 5.0.0 | MIT |
| `xml-naming` | 0.3.0 | MIT |
| `zlibjs` | 0.3.1 | MIT |

## 构建产物许可证据
`npm run pack` 从本次实际安装的运行时依赖收集顶层及嵌套许可证、通知和本地原生 SBOM；如包缺失明确许可文件且无已核对上游补充资料，停止打包。生成的 `THIRD_PARTY_LICENSES.txt` 随安装包附带，实际原生安装和Windows升级验收复核该文件与构建证据的SHA256。补充来源见 [licenses/README.md](licenses/README.md)。此证据不代表未列出的原生传递组件已经通过法律审核。

### 原生组件待核验清单
安装包随附证据新增实际原生 CycloneDX SBOM 的逐项审查摘要：未声明许可、可能涉及源码提供的许可分支（包括可选许可组合）单独标识，并列出从确切 Cargo purl 推导的版本定位线索，不声称线索已验证为对应源码或许可已满足。当前 Linux x64 的实际 canvas SBOM 有138项，其中9项未声明、4项标记MPL-2.0；这些以及其他平台实际清单必须独立完成原文、对应源码、通知与发行义务核验，不能只用项目 GPL 源码包代替第三方义务。

对上述四个 MPL-2.0 条目，已从发布标签 v1.1.1 对应的 Canvas Cargo.lock 和官方 crates.io registry index 核对确切版本及 SHA-256，并实际下载四份未修改 registry .crate 源码归档逐一比对通过。Manifest、原始 MPL 许可文本见 [licenses/README.md](licenses/README.md)。正式发行步骤生成独立 native-sources.tar.gz 附件并列入 SHA256SUMS；该范围只覆盖这四个已核验条目，不代替其他原生及 Electron/Chromium 传递许可与源码审查。

原生SBOM的9个未声明条目保持原始记录；另从 Canvas 精确标签锁文件逐一核验6个 registry crates 的已发布归档校验值、Cargo.toml许可与原文。六项为 MIT OR Apache-2.0 或 MIT，原始通知按字节去重但保留逐项来源和SHA256；两个 workspace 条目已定位至确切源树和Skia子模块（实际源头许可证和Fontations源码头），未将整个复合原生二进制判为单一许可。独立审查 manifest 与原始文本进入实际安装包许可证据。仍需核对 Skia 及其第三方依赖、其他构建平台的SBOM差异和复合二进制义务。

Skia 的 12 个本地传递 C/C++ 组件已逐项与 Canvas 1.1.1 实际 Linux x64 SBOM 及确切 Skia DEPS 固定提交比对，18 份原始许可及附加通知从对应仓库固定版本直接取得；SHA256、Git blob、确切 URL 记录于 [Skia 原文清单](licenses/canvas-1.1.1-skia-notices.json)。打包时校验实际平台 SBOM 的组件提交号和已核对原文，不接受未知固定版本。ICU 原始许可为 Unicode License V3 开头，不以 SBOM 的 ICU 字段代替实际许可。FreeType 选择 FTL 分支。第三方复合二进制、其余嵌套及 Electron/Chromium 对应源码证据仍须继续核对。

Portions of this software are copyright © 1996–2026 The FreeType Project (https://freetype.org). All rights reserved.

This software is based in part on the work of the Independent JPEG Group.

四个发行目标 npm 原生包已实际取得并逐一与锁定 SHA512 比对；从包中读取的 SBOM SHA256、12 项固定版本一致，打包核验这四个实际安装版本的 SBOM 原始字节。此验证不等于已从源码重建复合原生二进制。

Electron 45.3.3 精确源提交及 DEPS 固定 Chromium 156.0.8078.100、Node 24.22.3，三个原始上游总许可（含 Node 附加通知）已取得并双哈希核验，见 [运行时源清单](licenses/electron-45.3.3-runtime-sources.json)。正式构建新增原始 Electron MIT 与生成版 Chromium HTML 通知完整性门禁，实际安装逐字节核对，并核验进程中的三个运行时版本。四原生 ZIP SHA256 为锁定 Electron npm 的校验参考，非独立重建证明；完整原生传递源码及其他许可义务仍须继续复核。

### Canvas Rust registry notice evidence
从 Canvas v1.1.1 精确提交取得 Cargo.lock（Git blob 732db35f95589123f53e4786e5a904d510319d8e），实际下载 SBOM 中 123 个 registry crate 的确切归档并逐一和锁文件 SHA256 核对（共18,201,123字节）。全部已声明的 SBOM license expression 与实际归档 Cargo.toml 一致。115 个归档包含独立通知原文；其余 8 个中，7 个从归档 .cargo_vcs_info.json 的确切 Git 提交根许可证取得并核对 Git blob，selectors 使用实际归档 MPL 源文件头与已有原始 MPL 全文。原始归档及 VCS 许可证据合计226份引用、87份按字节去重文本（311043字节含索引）；详见 [Rust 许可原文清单](licenses/canvas-1.1.1-rust-notices.json) 与 [原文合集](licenses/canvas-1.1.1-rust-notices.txt)。构建中校验实际安装平台的123个 registry 项、2个workspace标记、原 Cargo.lock 和每个原始通知字节区间，拒绝未知版本、缺失或改动。此为可核对的原始许可证据，并非声称重新编译、证明全部原生链接组件或完整法律审查。

### Chromium FFmpeg 对应源码证据（Electron 动态组件）

Electron 45.3.3 固定 Chromium DEPS（Git blob f4343b9d0f157fcdc4f7917fbda793745d6ca790）将 FFmpeg 固定至 9db86ce5b5b454dfc96c435f9f0723012980c37f。实际从 Chromium Gitiles 两次下载原始源码归档，压缩容器 SHA256 不同，均按完整 Git blob/目录树核实11114文件、97,656,731字节，Git tree 92494155280ad804b8f3da29425fb0b32b6c27e4完全一致。上游 README.chromium 原文声明含 LGPL-2.1 及其他许可，源归档保留原许可与通知。Electron 固定提交明确对 FFmpeg 应用四份补丁，均实际取回原文逐一 Git blob/SHA256核验，并在确切源树上按顺序成功 apply；原始GN all/release/ffmpeg配置也校验保留（release 使用动态FFmpeg，ffmpeg.gn为另选配置，不代表实际默认包）。见 [源证据清单](licenses/electron-45.3.3-ffmpeg/manifest.json)。正式发行新增强制来源树核对，独立 native-sources 源附件包含原始归档、补丁和构建配置及实际归档校验值。不是二进制复现证明，也不等于其他原生/传递组件许可义务均完成；上游完整源树及编译指引按固定提交引用。
