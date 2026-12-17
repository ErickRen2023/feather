# Feather changelog

**English** · [简体中文](CHANGELOG.zh-CN.md) · [日本語](CHANGELOG.ja.md)

## beta-0.0.2 · December 17, 2026 · 17:40 UTC+8

[Download for macOS · Universal ZIP](https://github.com/ErickRen2023/feather/releases/download/beta-0.0.2/Feather-beta-0.0.2-macOS-universal.zip) · [SHA-256](https://github.com/ErickRen2023/feather/releases/download/beta-0.0.2/Feather-beta-0.0.2-macOS-universal.zip.sha256)

### Interface language

Feather now supports English and Simplified Chinese throughout the editor, settings, Git tools and macOS menus. Choose **Editor Settings → General → Interface language** to switch languages or follow your system. Your open files, undo history and search query stay in place. Feather remembers your choice when you restart.

### Editing

- **[Markdown preview](../markdown.png)** — The source and preview open side by side. Scroll either pane and the other follows. You can pause syncing or show just the source or preview.
- **Java and Go formatting** — Press ⌘⌥L to format the entire file locally and ⌘Z to undo it in one step. If you keep typing while the formatter runs, Feather discards the stale result.
- **[Font and color settings](../fonts.png)** — Try your own code in the preview and type a line spacing multiplier or drag the slider. The two settings pages share your edits and undo history. Closing settings clears the sample edits without changing your project.

### Navigation and copying

- **[File structure](../outline.png)** — Press ⌘7 to explore nested declarations, object fields and Markdown headings. In TypeScript, you can expand imported types across files. Hover over a [circular reference](../outline-cycles.png) to see the chain.
- **Copy a reference** — Press ⌘⌥⇧C to copy a symbol in its language’s notation, such as `tools.WeatherYear#main` in Java. To distinguish overloaded methods, right-click a declaration and copy its signature.
- **Copy a location** — Press ⌘⌥⇧L in a local file to copy the absolute path with a line number or selected range, such as `/Users/me/src/Main.java:42-48`. Right-click a file in the project tree or a tab to copy its name or path without line numbers.

### Desktop

- **macOS** — The project picker now lines up with the window controls. Hold ⌘ and scroll over an editor to see the [font size and reset button](../zoom.png) at the bottom center of that pane.
- **Nimbus** — The desktop app now stores the sample project on disk and carries over earlier edits on first launch. Open the 962-line [WeatherYear.java](../../examples/nimbus/tools/WeatherYear.java) to try sticky class and method headers.

Requires macOS 13 or later on Apple silicon or Intel. Unzip the download and drag `Feather.app` to Applications. This beta is ad hoc signed and has not been notarized by Apple.

## beta-0.0.1 · December 16, 2026 · 18:06 UTC+8

[Download for macOS · Universal ZIP](https://github.com/ErickRen2023/feather/releases/download/beta-0.0.1/Feather-beta-0.0.1-macOS-universal.zip)

Feather’s first public beta. Open the bundled Nimbus project and ⌘-click a function name to jump between its definition and its callers.

- **Editing** — 29 language plugins provide syntax highlighting. Completion support varies by language. Split the editor, set numbered bookmarks and customize colors. Autosave is on by default.
- **Navigation** — When a function has multiple callers, preview them next to the cursor. Choose “在引用栏展示” to keep the list in the References panel.
- **Java** — Manage multiple local JDKs and set a language level for each one. Use JDK 11 or later to check unsaved code and navigate to library sources.
- **Git** — Review diffs, stage and commit files, and resolve merge conflicts one block at a time.

Requires macOS 13 or later on Apple silicon or Intel. Unzip the download and drag `Feather.app` to Applications. The app is ad hoc signed and has not been notarized by Apple. The interface is in Simplified Chinese.

[Back to Feather](../../README.md)
