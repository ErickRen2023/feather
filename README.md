# Feather

Feather 是一款面向本地项目的轻量多语言编辑器。桌面端使用 Tauri 2、Rust 和系统 WebView，界面由 React、TypeScript 和 CodeMirror 6 实现。项目树、文件结构、编辑标签、导航记录和快捷键沿用了 IntelliJ IDEA 的使用习惯。项目索引运行在本机 Web Worker 中，字体、语法和 TypeScript 标准库随应用提供。桌面端还可以调用本机 JDK 检查 Java 代码。

![Feather 主界面](docs/feather.png)

## 打开与试用

当前工作区的 `release/Feather.app` 适用于 Apple 芯片的 Mac，最低系统版本为 macOS 13。它使用本机临时签名，未做 Apple 公证。双击打开后默认显示内置的 nimbus 示例。示例修改保存在应用的本地存储中，不会改动源码目录里的 `examples/nimbus`。

1. 在 `src/services/forecast.ts` 第 20 行按住 ⌘ 点击 `fetchWeather`，会跳到 `client.ts` 的函数实现。按 ⇧F12 查看引用，按 Esc 关闭候选框，按 ⌥← 返回调用处。
2. 在第 15 行输入 `cache.`，用方向键选择方法，按 Tab 或 Enter 接受建议，按 Esc 关闭。也可在 `tools/analyze.py` 中跳转到 `to_celsius`。
3. 点击右上角的齿轮或按 ⌘, 打开「编辑器设置」，在「配色方案」中切换 Midnight、Darcula、Nord 或 Daylight。
4. 拖入一个本地文件夹，或按 ⌘O 选择项目。右键文件夹可新建文件和目录。编辑后会自动写回磁盘，也可以随时按 ⌘S 立即保存。

## 光标导航与分屏

- **返回与前进**保留文件、编辑区、光标行列和选区。在同一文件中点击不同位置，按 ⌥← 返回，按 ⌥→ 前进。插入或删除代码后，已记录的位置会跟随文本移动。⌘⇧⌫ 返回上一次编辑的位置。可在「常规 → 代码导航」关闭「记录光标位置」，保留跳转记录，也可打开「显示返回和前进按钮」，在搜索框左侧显示箭头。
- **跳转到相关代码**可通过右键菜单或 ⌃⌘↑ 打开。默认查找定义、实现、引用和关联文件。也可在「常规」里只查符号或只查同名源文件与测试。支持 `format.ts` 和 `format.test.ts`、`foo.py` 和 `test_foo.py`、C++ 头文件与实现等常见命名。默认只有一个结果时直接跳转，开启「始终预览相关代码」后每次都显示候选框。
- **拆分与移动**可将标签拖到另一标签旁边排序，拖到编辑区的四个边缘拆分，拖到中央合并到目标组。按住 ⌥（其他系统为 Alt）拖动可保留原标签。拖动分隔线调整大小，双击平分。多个视图共用一份文件内容，光标、滚动位置和撤销记录独立。
- **标签右键菜单**可以关闭其他标签、关闭所有标签或关闭右侧所有标签。操作以右键点到的标签为准，只影响所在编辑区。也可以向右或向下拆分同一个文件，或合并所有编辑区。
- **类与方法吸顶**默认开启。在有对应语法树的语言中，滚动时顶部最多固定四行外层声明，点击可跳回对应行。在「常规」中可关闭。

导航操作参考 [IntelliJ IDEA 的源码导航](https://www.jetbrains.com/help/idea/navigating-through-the-source-code.html)。快捷键可以在设置中重新绑定。

![三个可独立滚动的编辑区](docs/splits.png)

## 复制代码位置

右键点击符号，选择「复制引用」可获得适合粘贴给 AI 或同事的符号名称。可解析的调用会先定位到声明。选中多行后选择「复制行位置」会得到项目相对路径和行范围，如 `src/services/forecast.ts:20-25`。单行示例为 `src/main.ts:12`。

| 文件或语言 | 「复制引用」示例 |
| --- | --- |
| JavaScript、TypeScript 与 JSX、TSX | `src/services/client.ts#fetchWeather` |
| Java | `org.app.Service#start(String, int)` |
| Python | `tools.analyze.Service.run` |
| Go | `api.Server.Start` |
| Rust | `crate::api::Server::start` |
| C、C++ | `start`、`api::Server::start` |
| Kotlin、PHP 的常见声明 | `dev.app.App.start`、`App\Net\Server::start` |

每个 [语言插件](src/language/plugins.ts) 都有一个 [ReferenceProvider](src/language/references.ts)，分别实现 `reference` 和 `lineLocation`。设计参考 [IntelliJ IDEA 的复制操作](https://www.jetbrains.com/help/idea/working-with-source-code.html)和 [PyCharm 的 Copy Reference](https://www.jetbrains.com/help/pycharm/working-with-source-code.html)。仅有语法高亮的插件可使用通用声明识别。符号不明确、插件停用或超过分析上限时回退到行位置。

## 自定义编辑器

- 「常规」默认开启自动保存和输入补全。可单独调整自动换行、缩略图和缩进。升级时保留已保存的设置。
- [「字体」](docs/fonts.png)可以输入本机字体名，设置 8–48 px 的字号、字重、行距和连字。默认开启「滚轮调整字号」。在代码区按住 ⌘ 滚动时，[右上角的提示](docs/zoom.png)会显示当前字号。点击「恢复到 14 px」或按 ⌘0 即可恢复设置中的字号。设置为 18 px 时，按钮也会变成「恢复到 18 px」。关闭滚轮缩放后仍可用键盘调整。Windows 和 Linux 使用 Ctrl。
- 「配色方案」支持用取色器或十六进制颜色值调整编辑区、语法高亮和界面。要保留原配色，先点「另存为…」创建副本。单个颜色和整套配色都能还原。
- [「语言支持 → 语言插件」](docs/plugins.png)顶部的按钮可一次开启或关闭全部 29 个常用插件，搜索和筛选不影响操作范围。全部启用时显示「全部关闭」，有插件停用时显示「全部开启」。也可按名称或扩展名搜索，逐个开关。停用后文件随即切换到纯文本，保留内容、撤销记录、全文搜索和保存，后台索引同时移除对应语言的符号。开启后自动恢复解析。
- 「快捷键」可以搜索操作、修改或移除现有绑定，点加号添加另一种快捷方式。录制第一组合后，可点击第二组合再录制一次。支持键盘、鼠标键、滚轮、触控板重按与捏合，均可配合修饰键。鼠标和触控板绑定在编辑区生效。连续组合需要在 2.2 秒内完成，按 Esc 取消。遇到冲突会列出受影响的操作。

![录制键盘与鼠标的连续组合](docs/shortcuts.png)

## 行书签

右键点击行号可给该行添加或移除书签，紫色标签会随代码行移动。按 F3 切换当前行书签，F2 和 ⇧F2 在项目内循环跳转。按 ⌘F3 可输入文件名、行号或代码筛选，再用 ↑ ↓ 和回车跳转。也可按 ⌘2 打开书签侧栏直接选择。桌面端按项目路径在本机保存书签，无需改动项目文件。

右键点击行号后，点击或直接键入 0–9 中的一个数字即可设置编号。例如，设为 3 后，按 ⌘⌥3 就能从项目中的其他文件跳回这一行。快速跳转框也支持输入 `#3` 查找该书签。在「快捷键」里搜索「跳转到书签 3」可更换组合键。

每个项目中的编号唯一。带圆点的数字已分配给其他行，选择它会转移编号，原位置保留普通书签。再次点选当前行已选中的数字可取消编号。

![行号区的书签菜单](docs/bookmarks.png)

## 查看调用

在 `src/utils/format.ts` 的 `toCelsius` 定义上按住 ⌘ 或 Ctrl 点击，编辑器会在函数名下方列出引用。只有一处调用时直接跳转。按 ⇧F12 可以随时打开引用候选框，包括只有一处引用的情况。

候选框包含文件路径、行列号和高亮的代码片段。点击某一项，或用 ↑ ↓ 选择后按回车即可跳转。按 Esc 或点击框外关闭。只有点击「在引用栏展示」才会打开或更新底部引用栏。遇到多个可能的定义时也可以这样选择。

![引用候选框](docs/references.png)

## 自动保存

默认开启。停止输入 0.5 秒后，Feather 会把连续修改合并为一次保存。切换文件、窗口失焦、关闭标签、切换项目或退出桌面版时会立即保存待写入的更改。内置示例保存在应用本地存储中。可在右上角的编辑器设置中关闭自动保存。

状态栏会显示保存进度。遇到磁盘文件已被外部修改、只读或写入失败时，编辑内容会留在标签页中，该文件的自动保存暂停。解决问题后点击状态栏重试或按 ⌘S。存在外部修改时，可在「快捷键」为「导出当前文件」设置组合键，用它导出副本，再重新打开磁盘文件进行比对。

也能从工作区根目录直接启动一个项目或单个文件。以下命令打开磁盘上的示例，保存会修改实际文件。

```sh
open -n ./release/Feather.app --args "$PWD/examples/nimbus"
```

![输入 cache. 后的成员补全](docs/completion.png)

## 本地 Git

在桌面版打开仓库根目录，再按 ⌘9、点击标题栏的分支名或侧栏的 Git 图标。需要本机安装 Git 并配置提交身份。普通本地目录可以先在面板里初始化仓库。内置示例、单文件和浏览器预览都不直接操作 Git。

1. **比较更改**。选择文件，对比 HEAD 与工作区、HEAD 与暂存区，或暂存区与工作区。通过上下箭头定位差异，支持折叠未修改行。「历史」可查看最近 40 次提交及其相对第一父提交的差异。
2. **提交或修订**。加减号可暂存和取消暂存。勾选「仅暂存区」会保留未暂存的修改。关闭它后，将暂存并提交勾选文件的全部磁盘内容，其他已暂存文件保持原样。输入说明，点击提交或按 ⌘Enter。勾选「修订上次提交」并确认会执行 `git commit --amend`，替换最近一次提交。
3. **保存后自动操作**。打开 Git 面板中的「自动操作」，选择「自动暂存」或「自动暂存并提交」。默认关闭，按仓库单独记忆。自动提交会合并 2.5 秒内连续保存的文件，提交说明按文件名生成。只处理 Feather 写入的文件，按整份文件暂存，包含该文件原有的未暂存修改。其他文件不会一并提交。关闭项目或退出时会处理待提交队列。
4. **本地分支**。首次提交后点击 Git 面板的分支名，可新建、切换分支或确认合并。切换现有分支与合并要求先保存并清理工作区，成功后会重新加载受影响的标签。远程拉取、推送及变基的继续或终止请使用终端。

![工作区与 HEAD 的差异对比](docs/git.png)

合并产生冲突时，左右两侧显示当前和传入版本，中间是可编辑的合并结果。按箭头跳至下一处冲突，选择「接受当前」「接受传入」或「保留双方」，也可以查看共同祖先、手动修正或撤销。确认没有未解决的标记后，点击「保存并标记已解决」写入并暂存。解决全部文件后，填写提交说明，点击「完成合并」。冲突和合并期间暂停自动 Git 操作。合并草稿只在明确保存后写入磁盘。

![逐块处理合并冲突](docs/merge.png)

## 常用操作

| 操作 | macOS | Windows / Linux |
| --- | --- | --- |
| 打开项目 / 单个文件 | ⌘O / ⌘⇧O | Ctrl+O / Ctrl+Shift+O |
| 快速查找文件，使用 @ 前缀查符号 | ⌘P | Ctrl+P |
| 全局搜索 / 文件内查找替换 | ⌘⇧F / ⌘F | Ctrl+Shift+F / Ctrl+F |
| 跳转到定义 | ⌘ 点击、⌘B、F12 或触控板重按 | Ctrl 点击、Ctrl+B 或 F12 |
| 查找引用 | ⇧F12 | Shift+F12 |
| 返回 / 前进 | ⌥← / ⌥→ | Alt+← / Alt+→ |
| 返回上次编辑位置 | ⌘⇧⌫ | Ctrl+Shift+Backspace |
| 跳转到相关代码 | ⌃⌘↑ | Ctrl+Alt+Home |
| 复制引用 / 复制行位置 | ⌘⌥⇧C / ⌘⌥⇧L | Ctrl+Alt+Shift+C / Ctrl+Alt+Shift+L |
| Git 更改与提交 | ⌘9 | Ctrl+9 |
| 手动补全 | Ctrl+Space 或 ⌥/ | Ctrl+Space 或 Alt+/ |
| 新建 / 保存 / 全部保存 | ⌘N / ⌘S / ⌘⇧S | Ctrl+N / Ctrl+S / Ctrl+Shift+S |
| 文件结构 / 切换书签 | ⌘7 / F3 | Ctrl+7 / F3 |
| 快速跳转书签 / 书签侧栏 | ⌘F3 / ⌘2 | Ctrl+F3 / Ctrl+2 |
| 跳转到数字书签 | ⌘⌥ + 数字 0–9 | Ctrl+Alt + 数字 0–9 |
| 上一个 / 下一个书签 | ⇧F2 / F2 | Shift+F2 / F2 |
| 设置 | ⌘, | Ctrl+, |
| 缩放 / 恢复设置的字号 | ⌘ 滚轮 / ⌘0 | Ctrl 滚轮 / Ctrl+0 |
| 接受补全 / 切换注释 | Tab 或 Enter / ⌘/ | Tab 或 Enter / Ctrl+/ |

重按跳转使用 WebKit 的 Force Touch 事件，需要触控板和系统支持并开启用力点按。事件行为参见 [Apple 的 Force Touch 说明](https://developer.apple.com/library/archive/documentation/AppleApplications/Conceptual/SafariJSProgTopics/RespondingtoForceTouchEventsfromJavaScript.html)。没有压力事件时可用修饰键点击或键盘跳转。捏合依赖系统向视图提供手势事件。部分组合由操作系统接管，功能键可能需要同时按 Fn，可以在设置里另选组合。

## 语言和项目范围

| 范围 | 当前能力 |
| --- | --- |
| TypeScript、TSX、JavaScript、JSX | TypeScript 语言服务提供类型推断、属性和方法补全、悬停信息、跨文件定义、引用与部分诊断。支持常见相对导入和 `@/` 到 `src/` 的映射。 |
| Java | 本机 JDK 提供语法、类型诊断和库定义跳转。项目内保留符号索引、成员提示、定义与引用候选。 |
| Python、C、C++、Go、Rust | 通过 Lezer 语法树索引常见声明、局部作用域和参数，提供项目符号补全、定义与同名引用候选。对常见接收对象提供成员提示。同名、重载、继承、复杂模块映射的解析可能不准确。 |
| HTML、CSS、SCSS、Vue、JSON、SQL、MySQL、Markdown、XML、YAML、TOML、Kotlin、Swift、C#、PHP、Ruby、Lua、Shell、Dockerfile | 使用 CodeMirror 语言包按文件名加载高亮、相应的语言提示和文件内单词补全。 |

- 单文件模式只访问所选文件。跨文件分析请打开整个目录。大项目索引构建期间可能暂时查不到符号。
- 桌面端支持 5 MiB 以内的 UTF-8 文本，保留 UTF-8 BOM 和常见的 CRLF / LF 换行风格。超过 50 万字符的文件暂停后台分析。
- 项目树最多列出 3 万项。后台索引默认跳过依赖、版本控制和常见构建目录，最多扫描约 800 个候选文件或约 600 万字符。全局搜索和跳转基于已索引内容与打开的文件。刷新项目会重建索引，已打开的标签保留当前内容。
- 清单之外的文件按纯文本打开，仍可编辑、搜索和保存。项目诊断仅供编辑参考。未集成编译运行和调试器。
- 浏览器预览取得文件系统写入权限后也支持自动保存。只支持导入副本的浏览器需手动按 ⌘S 或 Ctrl+S 下载修改后的文件，避免每次停笔都触发下载。部分快捷键可能被浏览器或操作系统占用。

### Java 解析器

打开「编辑器设置 → 语言支持 → Java 语言设置」，也可以从[「语言插件」](docs/plugins.png)里点击「前往 Java 语言设置」。停用 Java 插件后，两个入口都会置灰，重新启用会保留原来的配置。桌面版使用本机安装的 JDK 11 或更高版本，设置对这台电脑上的所有项目生效。

- 在[「本机 JDK」列表](docs/java-settings.png)中扫描、添加、重命名或移除 JDK。选择包含 `bin/java` 和 `bin/javac` 的主目录，macOS 也支持 `.jdk` 包或其中的 `Contents/Home`。移除只影响列表，不会卸载 JDK。
- 「当前 JDK」可指定一个安装版本，也可自动使用列表中第一个可用的 JDK。每个 JDK 单独保存语言标准，默认跟随 JDK。
- [「Java 语言标准」](docs/java-standards.png)优先列出当前编译器支持的[长期支持版本](https://www.oracle.com/europe/java/technologies/java-se-support-roadmap.html)，并标注[主要特性](https://docs.oracle.com/en/java/javase/26/language/java-language-changes-release.html)。点击「显示全部版本」可以选用其他标准。用方向键浏览，回车确认，Esc 收起菜单。
- 例如，选用 JDK 21 和 Java 8 时，编辑器会用 [`javac --release`](https://docs.oracle.com/en/java/javase/21/docs/specs/man/javac.html#compiling-for-earlier-releases-of-the-platform) 按 Java 8 的语法和标准库 API 检查代码，标出 `"ab".repeat(2)` 等不兼容的调用。源码跳转仍使用所选 JDK 的源码，项目的 Maven 或 Gradle 配置保持不变。

### Java 代码检查和跳转

- 编辑时直接检查未保存的内容。例如在示例 `Station.java` 类中添加 `String a = 1;`，编辑器会标出 `1`，在[「问题」面板显示类型错误](docs/java-diagnostics.png)。网页版和未检测到 JDK 时只检查基础语法和部分字面量类型错误。
- 按住 ⌘（Windows 和 Linux 使用 Ctrl）点击 `String` 可定位到 `java.lang.String`。优先打开 JDK 的 `src.zip` 或依赖的 `*-sources.jar`，缺少源码时显示从二进制类读取的声明。库标签只读，支持后退和前进。
- 打开项目文件夹后，可解析 `lib/`、`libs/` 下的 JAR，以及 Maven 和 Gradle 默认本地缓存中能按项目清单直接定位的依赖。支持 POM 中的明确版本和简单版本属性、Gradle 脚本中的字面量坐标。不会联网拉取依赖、执行构建脚本或运行注解处理器。复杂继承、传递依赖和动态构建配置可能无法解析。

## 从源码构建

准备 Node.js 22.12 或更高版本、npm、稳定版 Rust 和相应平台的 Tauri 2 系统依赖。在此 Mac 上，`scripts/desktop.mjs` 优先使用 PATH 中的 Cargo，没有时会使用本地 `~/Library/Caches/feather-tools` 中已安装的工具链。

```sh
npm ci
npm run desktop
```

单独运行 Web 开发服务用 `npm run dev`，默认端口为 1420。桌面开发模式会自行启动该服务。构建当前平台的包用 `npm run package`。macOS 只需要应用包时运行 `npm run package -- --bundles app`，输出到 `src-tauri/target/release/bundle/macos/`。

## PR 的 macOS 测试包

仓库的默认分支包含两个工作流和 `.github/scripts` 后，启用 GitHub Actions 即可使用。需要允许工作流使用 macOS 运行器、所列 Actions 和写入 PR 评论的权限。使用仓库自带的 `GITHUB_TOKEN`，无需配置个人令牌或 Apple 签名证书。

- [构建工作流](.github/workflows/pr-macos.yml)在 PR 打开、重新打开和源分支推送新提交时运行，草稿 PR 也会构建。它检出 PR 源提交，运行单元测试，用 Tauri 构建兼容 Apple 芯片和 Intel 的通用应用。同一个 PR 连续推送时会取消过时的任务。修改标题、描述和评论不会触发编译。存在合并冲突时 GitHub 会暂停 `pull_request` 构建，外部贡献者的首次运行可能需要维护者批准。详见 [GitHub 的 PR 事件说明](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request)。
- [评论工作流](.github/workflows/pr-macos-comment.yml)通过 [workflow_run](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run) 接收构建状态。它只运行默认分支上的脚本，根据 GitHub 元数据核对 PR、分支和提交。机器人会更新同一条评论，成功后显示下载链接、提交号和过期时间，失败时显示构建记录。构建任务仅有仓库读取权限，评论任务不会下载或执行 PR 的程序。
- 登录有仓库读取权限的 GitHub 账号，点击 PR 评论或构建摘要里的链接即可下载 ZIP。默认保留 14 天，实际期限以仓库设置和评论为准。过期后可在 Actions 重新运行该次构建。[制品上传步骤](https://github.com/actions/upload-artifact#usage)直接保存现有 ZIP，解压一次即可得到 `Feather.app`。测试版使用临时签名，未做 Apple 公证，仅运行可信来源的测试包。

在本机复现[通用版构建](https://v2.tauri.app/reference/cli/#build)可使用下面的命令。需要 macOS、Xcode 命令行工具、Node.js 24 和 Rust stable。打包脚本会解压并检查两种架构、可执行权限和签名，输出到 `release/Feather-macOS-universal.zip`。

```sh
rustup target add --toolchain stable aarch64-apple-darwin x86_64-apple-darwin
npm ci
npm test
node --test .github/scripts/pr-comment.test.cjs
npm run package:macos
```

## 自测

```sh
npm test
npm run build
npx playwright install chromium webkit
npm run test:e2e
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

本机单独运行 Cargo 可以先在当前终端执行 `source ~/Library/Caches/feather-tools/env`。端到端测试使用生产构建。桌面端集成测试通过 [Rust 测试适配器](src-tauri/examples/desktop_bridge.rs) 运行。Java 用例需要 JDK 11+，覆盖未保存内容的类型检查、JDK 切换、语言标准、源码跳转和只读保护。Git 测试需要 Git 和 Cargo，操作临时仓库，验证暂存、自动提交、修订、历史、分支切换和多处冲突的解决。其他用例验证同文件光标导航、分屏拖拽、声明吸顶和复制代码位置，也覆盖字体与配色自定义、插件启停、快捷键录制与冲突处理、跨文件书签、定义和引用、模拟 WebKit 重按与捏合、输入补全、文件保存、搜索、诊断和小窗口布局。Chromium 使用临时浏览器文件系统验证保存冲突，WebKit 验证导入与下载。桌面版还用独立的磁盘工程验证了冷启动、导航、标准库补全、保存和退出提示。
