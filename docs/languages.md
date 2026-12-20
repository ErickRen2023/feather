# 语言支持与 Java 设置

[← Feather](../README.md)

| 范围 | 当前能力 |
| --- | --- |
| TypeScript、TSX、JavaScript、JSX | TypeScript 语言服务提供类型推断、属性和方法补全、悬停信息、跨文件定义、引用与部分诊断。支持常见相对导入和 `@/` 到 `src/` 的映射。 |
| Java | Prettier Java 插件提供文件格式化。本机 JDK 提供类型诊断和源码导航。桌面端支持 Maven 导入、任务执行、外部库浏览和 Lombok 生成成员定位。 |
| Python、C、C++、Go、Rust | Go 支持用内置的 `go/format` 格式化文件。这些语言通过 Lezer 语法树索引常见声明、局部作用域和参数，提供项目符号补全、定义与同名引用候选。对常见接收对象提供成员提示。同名、重载、继承、复杂模块映射的解析可能不准确。 |
| Markdown | 语法高亮、层级标题导航、实时预览和双向同步滚动。见[使用指南](guide.md#markdown-预览)。 |
| HTML、CSS、SCSS、Vue、JSON、SQL、MySQL、XML、YAML、TOML、Kotlin、Swift、C#、PHP、Ruby、Lua、Shell、Dockerfile | 使用 CodeMirror 语言包按文件名加载高亮、相应的语言提示和文件内单词补全。 |

- 单文件模式只访问所选文件。跨文件分析请打开整个目录。大项目索引构建期间可能暂时查不到符号。
- 桌面端支持 5 MiB 以内的 UTF-8 文本，保留 UTF-8 BOM 和常见的 CRLF / LF 换行风格。超过 50 万字符的文件暂停后台分析。
- 项目树最多列出 3 万项。后台索引默认跳过依赖、版本控制和常见构建目录，最多扫描约 800 个候选文件或约 600 万字符。全局搜索和跳转基于已索引内容与打开的文件。刷新项目会重建索引，已打开的标签保留当前内容。
- 清单之外的文件按纯文本打开，仍可编辑、搜索和保存。项目诊断仅供编辑参考。可信 Maven 工程可以运行构建任务，未集成调试器。
- 浏览器预览取得文件系统写入权限后也支持自动保存。只支持导入副本的浏览器需手动按 ⌘S 或 Ctrl+S 下载修改后的文件，避免每次停笔都触发下载。部分快捷键可能被浏览器或操作系统占用。

## Java 解析器

打开「编辑器设置 → 语言支持 → Java 语言设置」，也可以从[「语言插件」](plugins.png)里点击「前往 Java 语言设置」。停用 Java 插件后，两个入口都会置灰，重新启用会保留原来的配置。桌面版使用本机安装的 JDK 11 或更高版本，设置对这台电脑上的所有项目生效。

- 在[「本机 JDK」列表](java-settings.png)中扫描、添加、重命名或移除 JDK。选择包含 `bin/java` 和 `bin/javac` 的主目录，macOS 也支持 `.jdk` 包或其中的 `Contents/Home`。移除只影响列表，不会卸载 JDK。
- 「当前 JDK」可指定一个安装版本，也可自动使用列表中第一个可用的 JDK。每个 JDK 单独保存语言标准，默认跟随 JDK。自动模式下，已导入的 Maven 模块优先匹配其编译版本对应的已注册 JDK。手动选择优先。
- 缺少本机 JDK 时可以选择 Temurin 11、17、21 或 25，点击「下载 JDK」。桌面端从 Adoptium 下载，校验 SHA-256 后安装到 Feather 的私有目录。
- [「Java 语言标准」](java-standards.png)优先列出当前编译器支持的[长期支持版本](https://www.oracle.com/europe/java/technologies/java-se-support-roadmap.html)，并标注[主要特性](https://docs.oracle.com/en/java/javase/26/language/java-language-changes-release.html)。点击「显示全部版本」可以选用其他标准。用方向键浏览，回车确认，Esc 收起菜单。
- 例如，选用 JDK 21 和 Java 8 时，编辑器会用 [`javac --release`](https://docs.oracle.com/en/java/javase/21/docs/specs/man/javac.html#compiling-for-earlier-releases-of-the-platform) 按 Java 8 的语法和标准库 API 检查代码，标出 `"ab".repeat(2)` 等不兼容的调用。源码跳转仍使用所选 JDK 的源码，项目的 Maven 或 Gradle 配置保持不变。

## Java 代码检查和跳转

- 编辑时直接检查未保存的内容。例如在示例 `Station.java` 类中添加 `String a = 1;`，编辑器会标出 `1`，在[「问题」面板显示类型错误](java-diagnostics.png)。网页版和未检测到 JDK 时只检查基础语法和部分字面量类型错误。
- 按住 ⌘（Windows 和 Linux 使用 Ctrl）点击类型、方法或字段，也可按 F12。左侧「项目 → 外部库」可展开当前 JDK、依赖包和类。多模块工程按模块分组，书本图标指示源码是否已关联。
- 优先使用所选 JDK 的 `src.zip` 和依赖对应版本的 `-sources.jar`。没有源码时按需获取并校验 CFR 0.152，使用实际字节码反编译。底栏会注明反编译状态。首次离线且没有缓存 CFR 时，会退回二进制声明。库标签只读，支持继续跳转、后退和前进。
- 未导入的目录保留本机 `lib/`、`libs/` 及原有 Maven 和 Gradle 缓存查找。浏览器版无法运行本机 Maven、JDK 或反编译器。

## Maven 工程

Feather 按整个项目判断是否显示 Maven。项目根目录或子目录中有 `pom.xml` 时，切换到 TypeScript 等文件会保留 Maven 入口，切换标签不会触发构建。打开没有 `pom.xml` 的项目或删除最后一个 `pom.xml` 后，Maven 侧栏和底部提示会自动隐藏。

桌面版的 Nimbus 示例自带 [maven-lombok 工程](../examples/nimbus/maven-lombok/MAVEN.md)。从右侧 **Maven** 导入后，在「Lombok 示例」中打开 `LombokDemo.java`，按住 ⌘ 或 Ctrl 点击 `getCelsius()` 可跳到 `@Getter`。点击「运行示例测试」可运行 3 个 JUnit 测试并[查看构建结果](maven-lombok.png)。

1. 在桌面端打开目录或向已打开的目录添加第一个 `pom.xml`。识别到工程后，右侧出现 **Maven**，点击可查看 POM 路径和 Maven 检测结果。选择「信任并导入 Maven 工程」，在系统对话框核对目录。Wrapper、扩展和 Lombok 都可以执行项目提供的代码，只信任自己认可的目录。下次打开同一可信目录时会自动导入。工具窗口上方可以撤销信任。
2. 在「编辑器设置 → Java 语言设置 → Maven」查看本机 Maven 版本和路径。没有可用安装时显示「未找到 Maven」，点击「重新检测」可再次扫描。导入优先用项目的 Wrapper。没有 Wrapper 时，依次查找指定的 Maven 主目录、本机安装和 Feather 私有缓存。macOS 也会查找 IntelliJ IDEA 自带的 Maven。找不到时自动下载并校验 Apache Maven 3.9.9。工具下载需要系统 `curl` 和 `tar`，Linux 的 ZIP 包还需要 `unzip`。
3. Maven 使用自己的全局配置、用户配置、`.mvn/maven.config`、镜像、认证和代理。可以在设置里指定 Maven 主目录、用户 `settings.xml`、本地仓库、Profile 和独立的运行 JDK。路径请用绝对路径。Profile 用逗号分隔，可用 `!profile` 停用。设置保存在 Feather 中，不改全局环境。凭据放入 Maven 的 `servers`，避免写入目标输入框。
4. 展开工程查看生命周期、实际插件和目标、依赖的版本与作用域、子模块和生效配置。点击文件图标进入 POM。保存 POM 后会合并短时间内的修改，定期检查外部改动。解析错误在 XML 上标出，可悬停查看。工具栏提供「重新加载 Maven 工程」和「下载依赖源码」。
5. 双击阶段或插件目标，也可右键执行。通过列表选择整个工程或模块后，使用快捷操作或输入 `clean install -DskipTests` 等组合命令。Build 执行 `package`。下方显示最近 2,000 行输出，顶部方块可停止运行。导入不执行构建。请仅在确实打算发布时显式运行 `deploy` 或 `site-deploy`。

### Lombok

在已信任且已导入的 Maven 模块中，Feather 读取实际依赖的 Lombok 版本。点击生成的访问器或 Builder 调用会先到生成它的注解。对有对应字段或形参的调用，可再点面包屑旁的「定位到 …」。点击注解名才进入 Lombok 库源码。手写方法直接定位到真实声明。请使用与项目 JDK 兼容的 Lombok 版本。

实现细节和测试场景见[专项验收报告](java-acceptance.md)。
