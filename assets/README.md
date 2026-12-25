# 应用图标

- `icon.png`：内置 imagegen 生成的原始图，保留透明背景。
- `icon.ico`：运行 `npm.cmd run icons` 由 PNG 转换，含 16、24、32、48、64、128、256 像素尺寸。用于 Windows 安装包和快捷方式。
- 窗口、托盘和界面读取同一 PNG。修改原图后重新生成 ICO，再打包。

生成方式：内置 `image_gen`，无外部 API 密钥。最终提示词如下：

> Use case: logo-brand. Asset type: final desktop application icon, square 1024 by 1024, for ShiNian (拾年), a calm local file organizer that archives files by year and keywords. Create ONE polished original icon, not a sheet or mockup. Center a bold simple mint and warm-ivory folder containing three neatly aligned archive tabs; integrate a clean abstract annual calendar/time arc subtly into the folder silhouette, communicating files finding their place through time. Premium restrained desktop utility aesthetic, softly dimensional but crisp with large simple shapes legible at 24px. Deep forest green rounded-square tile, subtle sage green shading, warm ivory and pale mint foreground. Generous internal padding, consistent corner curves, balanced frontal view, no perspective clutter. Only the area outside the rounded-square tile is truly transparent alpha, no checkerboard, no external cast shadow. No text, letters, numbers, logos from existing brands, watermarks or decorative sparkles. Use the existing app identity palette forest green #295e4d, sage #83bd7c, warm ivory #f5f6ef. A finished production app icon, memorable and clear.
