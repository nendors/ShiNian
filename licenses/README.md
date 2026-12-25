# Supplemental upstream notices

The following license texts supplement npm packages whose distributed tarballs omit a standalone notice or embed native code. The source snapshot blob IDs are recorded; they supplement rather than supersede the installed package declarations.

- nodable-entities-MIT.txt: https://github.com/nodable/val-parsers/blob/HEAD/LICENSE (blob 561468f111a66df52cc0f1934642bb9fdd22a212)
- tr46-MIT.txt: https://github.com/jsdom/tr46/blob/HEAD/LICENSE.md (blob 62c0de28a830d3ae3a006c9e1e7df19067e409a7)
- tessdata-Apache-2.0.txt: https://github.com/naptha/tessdata/blob/HEAD/LICENSE (blob 261eeb9e9f8b2b4b0d119366dda99c6fd7d35c64)
- skia-BSD-3-Clause.txt: https://github.com/google/skia/blob/HEAD/LICENSE (blob e32636d5668d51ca7a938ae6cef93c795c656d7c)

- canvas-1.1.1-source-manifest.json: annotated release tag v1.1.1 resolves to commit 4627c0f8ddec93d8b25f2e24e6d7055a23b92691. Four MPL-2.0 versions match that Cargo.lock and official crates.io index, and downloaded registry archive SHA-256 verified locally. MPL-2.0-cssparser.txt and MPL-2.0-dtoa-short.txt are the original LICENSE texts from the verified registry archives. The selectors archive includes MPL source headers but no separate LICENSE; supply the MPL text alongside it. Source manifest does not assert that all other native dependencies have been reviewed.

- canvas-1.1.1-license-review.json: six previously undeclared registry crates (anstyle, clap, clap_builder, clap_lex, cxxbridge-cmd, strsim) were downloaded at the exact locked versions; archive SHA-256 matches the tagged Cargo.lock. Their Cargo.toml declarations are MIT OR Apache-2.0 or MIT, and all original license texts are included under canvas-rust-* (byte-identical texts deduplicated; manifest records each source and SHA-256). The package-internal canvas and unpublished skia-fontations entries are mapped to exact workspace/submodule source evidence, including Skia's exact b94213a11b3a2edadfae89f0c57a7f4ab72772c9 license (identical to bundled Skia text) and Fontations source header. The native .node composite and other transitive components remain separate review scope. This is provenance evidence, not a legal certification.
