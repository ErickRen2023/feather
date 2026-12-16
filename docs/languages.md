# 语言支持与 Java 设置

[← Feather](../README.md)

| 范围 | 当前能力 |
| --- | --- |
| TypeScript、TSX、JavaScript、JSX | TypeScript 语言服务提供类型推断、属性和方法补全、悬停信息、跨文件定义、引用与部分诊断。支持常见相对导入和 `@/` 到 `src/` 的映射。 |
| Java | Prettier Java 插件提供文件格式化。本机 JDK 提供语法、类型诊断和库定义跳转。项目内保留符号索引、成员提示、定义与引用候选。 |
| Python、C、C++、Go、Rust | Go 支持用内置的 `go/format` 格式化文件。这些语言通过 Lezer 语法树索引常见声明、局部作用域和参数，提供项目符号补全、定义与同名引用候选。对常见接收对象提供成员提示。同名、重载、继承、复杂模块映射的解析可能不准确。 |
| Markdown | 语法高亮、层级标题导航、实时预览和双向同步滚动。见[使用指南](guide.md#markdown-预览)。 |
| HTML、CSS、SCSS、Vue、JSON、SQL、MySQL、XML、YAML、TOML、Kotlin、Swift、C#、PHP、Ruby、Lua、Shell、Dockerfile | 使用 CodeMirror 语言包按文件名加载高亮、相应的语言提示和文件内单词补全。 |

- 单文件模式只访问所选文件。跨文件分析请打开整个目录。大项目索引构建期间可能暂时查不到符号。
- 桌面端支持 5 MiB 以内的 UTF-8 文本，保留 UTF-8 BOM 和常见的 CRLF / LF 换行风格。超过 50 万字符的文件暂停后台分析。
- 项目树最多列出 3 万项。后台索引默认跳过依赖、版本控制和常见构建目录，最多扫描约 800 个候选文件或约 600 万字符。全局搜索和跳转基于已索引内容与打开的文件。刷新项目会重建索引，已打开的标签保留当前内容。
- 清单之外的文件按纯文本打开，仍可编辑、搜索和保存。项目诊断仅供编辑参考。未集成编译运行和调试器。
- 浏览器预览取得文件系统写入权限后也支持自动保存。只支持导入副本的浏览器需手动按 ⌘S 或 Ctrl+S 下载修改后的文件，避免每次停笔都触发下载。部分快捷键可能被浏览器或操作系统占用。

## Java 解析器

打开「编辑器设置 → 语言支持 → Java 语言设置」，也可以从[「语言插件」](plugins.png)里点击「前往 Java 语言设置」。停用 Java 插件后，两个入口都会置灰，重新启用会保留原来的配置。桌面版使用本机安装的 JDK 11 或更高版本，设置对这台电脑上的所有项目生效。

- 在[「本机 JDK」列表](java-settings.png)中扫描、添加、重命名或移除 JDK。选择包含 `bin/java` 和 `bin/javac` 的主目录，macOS 也支持 `.jdk` 包或其中的 `Contents/Home`。移除只影响列表，不会卸载 JDK。
- 「当前 JDK」可指定一个安装版本，也可自动使用列表中第一个可用的 JDK。每个 JDK 单独保存语言标准，默认跟随 JDK。
- [「Java 语言标准」](java-standards.png)优先列出当前编译器支持的[长期支持版本](https://www.oracle.com/europe/java/technologies/java-se-support-roadmap.html)，并标注[主要特性](https://docs.oracle.com/en/java/javase/26/language/java-language-changes-release.html)。点击「显示全部版本」可以选用其他标准。用方向键浏览，回车确认，Esc 收起菜单。
- 例如，选用 JDK 21 和 Java 8 时，编辑器会用 [`javac --release`](https://docs.oracle.com/en/java/javase/21/docs/specs/man/javac.html#compiling-for-earlier-releases-of-the-platform) 按 Java 8 的语法和标准库 API 检查代码，标出 `"ab".repeat(2)` 等不兼容的调用。源码跳转仍使用所选 JDK 的源码，项目的 Maven 或 Gradle 配置保持不变。

## Java 代码检查和跳转

- 编辑时直接检查未保存的内容。例如在示例 `Station.java` 类中添加 `String a = 1;`，编辑器会标出 `1`，在[「问题」面板显示类型错误](java-diagnostics.png)。网页版和未检测到 JDK 时只检查基础语法和部分字面量类型错误。
- 按住 ⌘（Windows 和 Linux 使用 Ctrl）点击 `String` 可定位到 `java.lang.String`。优先打开 JDK 的 `src.zip` 或依赖的 `*-sources.jar`，缺少源码时显示从二进制类读取的声明。库标签只读，支持后退和前进。
- 打开项目文件夹后，可解析 `lib/`、`libs/` 下的 JAR，以及 Maven 和 Gradle 默认本地缓存中能按项目清单直接定位的依赖。支持 POM 中的明确版本和简单版本属性、Gradle 脚本中的字面量坐标。不会联网拉取依赖、执行构建脚本或运行注解处理器。复杂继承、传递依赖和动态构建配置可能无法解析。
