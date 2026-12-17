# Feather 更新日志

[English](CHANGELOG.md) · **简体中文** · [日本語](CHANGELOG.ja.md)

## beta-0.0.2 · 2026 年 12 月 17 日 · 17:40 UTC+8

[下载 macOS 通用版 ZIP](https://github.com/ErickRen2023/feather/releases/download/beta-0.0.2/Feather-beta-0.0.2-macOS-universal.zip) · [SHA-256](https://github.com/ErickRen2023/feather/releases/download/beta-0.0.2/Feather-beta-0.0.2-macOS-universal.zip.sha256)

### 界面语言

编辑器、设置、Git 工具和 macOS 菜单现已支持简体中文和英文。打开「编辑器设置 → 常规 → 界面语言」，可以跟随系统，也可以手动选择。切换时会保留已打开的文件、撤销记录和查找内容，重启后仍记住你的选择。

### 编辑

- **[Markdown 预览](../markdown.png)**　源码和预览默认并排显示。滚动任一侧，另一侧会同步滚动到对应段落。可以暂停同步，也可以只看源码或预览。
- **Java 和 Go 格式化**　按 ⌘⌥L 在本地格式化整个文件，按一次 ⌘Z 即可还原。如果在格式化期间继续输入，Feather 会丢弃过期的结果。
- **[字体与配色](../fonts.png)**　可以在预览区试写自己的代码，直接输入行距倍数或拖动滑杆。切换这两个设置页会保留试写内容和撤销记录，关闭设置后清空，不会改动项目文件。

### 导航与复制

- **[文件结构](../outline.png)**　按 ⌘7 分层查看声明、嵌套字段和 Markdown 标题。TypeScript 支持跨文件展开导入的类型。遇到[循环引用](../outline-cycles.png)时，悬停即可查看引用链。
- **复制引用**　按 ⌘⌥⇧C 复制符号引用，格式随语言而定，例如 Java 的 `tools.WeatherYear#main`。要区分重载方法，可以右键点击声明，选择「复制方法签名」。
- **复制绝对位置**　在本地文件中按 ⌘⌥⇧L，复制绝对路径和行号。选中多行时会带上行号范围，例如 `/Users/me/src/Main.java:42-48`。右键点击项目树中的文件或编辑器标签，还可以复制名称或不带行号的路径。

### 桌面端

- **macOS**　窗口模式下，项目选择器与窗口控制按钮对齐。按住 ⌘ 滚动时，[字号提示和恢复按钮](../zoom.png)会出现在鼠标所在编辑区的底部中央。
- **Nimbus 示例**　桌面版首次启动时会将示例和已有修改保存到磁盘。打开 962 行的 [WeatherYear.java](../../examples/nimbus/tools/WeatherYear.java) 并向下滚动，可以看到当前类和方法的声明固定在编辑区顶部。

支持 Apple 芯片和 Intel Mac，需 macOS 13 或更高版本。解压后将 `Feather.app` 拖入「应用程序」。测试版采用临时签名，未经 Apple 公证。

## beta-0.0.1 · 2026 年 12 月 16 日 · 18:06 UTC+8

[下载 macOS 通用版 ZIP](https://github.com/ErickRen2023/feather/releases/download/beta-0.0.1/Feather-beta-0.0.1-macOS-universal.zip)

Feather 首个公开测试版。打开内置的 Nimbus 示例，按住 ⌘ 点击函数名，就能在调用和定义之间跳转。

- **编辑**　29 个语言插件提供语法高亮，补全能力因语言而异。支持分屏、数字书签和自定义配色。默认开启自动保存。
- **导航**　有多处调用时，先在光标旁预览并选择。需要保留结果时，点击「在引用栏展示」。
- **Java**　可管理多个本机 JDK，为每个 JDK 单独选择语言标准。使用 JDK 11 或更高版本可检查未保存的代码并跳转到库源码。
- **Git**　可在编辑器中查看差异、暂存和提交文件，逐块解决合并冲突。

支持 Apple 芯片和 Intel Mac，需 macOS 13 或更高版本。解压后将 `Feather.app` 拖入「应用程序」。应用采用临时签名，未经 Apple 公证，界面为简体中文。

[返回 Feather](../../README.zh-CN.md)
