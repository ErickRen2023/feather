# 语言支持与项目设置

[← Feather](../README.md)

打开新仓库可先看[从入口读到依赖](reading/setup.md)。[逐语言验证结果](reading/matrix.md)列出了桌面能力、降级情况和已知限制。

| 范围 | 当前能力 |
| --- | --- |
| TypeScript、TSX、JavaScript、JSX | TypeScript 语言服务提供类型推断、属性和方法补全、悬停信息、跨文件定义、引用与部分诊断。按最近的 `tsconfig.json` 或 `jsconfig.json` 读取 `extends`、`paths` 等选项，并按入口追踪工作区、嵌套安装和传递依赖。可连续阅读 JS、类型声明、Node 类型和 TypeScript 标准库。支持 Prettier 格式化。 |
| Java | Prettier Java 插件提供文件格式化。本机 JDK 提供类型诊断、成员补全、签名提示、悬停和源码导航。桌面端支持 Maven 和 Gradle 导入、外部库、重载引用与接口实现。支持 Maven 任务和 Lombok 生成成员定位。 |
| Go | 桌面端支持 SDK、Go Modules、工作区、外部库、gopls 补全、悬停、签名、诊断和导航，以及格式化、构建、运行与生成。在浏览器中保留基础符号索引和内置的单文件格式化。 |
| Python | BasedPyright 提供类型检查、补全、参数提示、文档、定义、引用和重命名。Ruff 提供格式化、导入清理和部分问题的快速修复。桌面端可以选择解释器，浏览依赖并运行文件和测试。 |
| C、C++、Rust | Lezer 提供语法检查、作用域和声明索引，按常见接收对象区分方法。Rust 还检查显式基础类型与简单字面量是否匹配。支持 clang-format 或 rustfmt 格式化。桌面端可授权 clangd 和 rust-analyzer，读取编译数据库或 Cargo 模型，进入系统头文件、crate 和标准库。 |
| JSON、YAML、XML、SQL、MySQL | 支持跨文件 Schema、锚点、XSD、表、视图和字段导航。提供文件内语法检查和格式化。支持 JSONC 及带注释的 TS 配置。SQL 按 PostgreSQL 语法解析，`.mysql` 按 MySQL 解析，其他方言可能出现误报。检查不会连接数据库或执行语句。 |
| Markdown | 语法高亮、层级标题导航、相对链接和跨文件锚点、实时预览和双向同步滚动。见[使用指南](guide.md#markdown-预览)。 |
| Vue | 复用 TypeScript 语言服务，连接单文件组件的模板、脚本、组件用法和导入。 |
| Kotlin、Swift、C#、PHP、Ruby、Lua、Shell | 识别常用声明、导入和文件关系。可在桌面端按工程启用本机语言服务。 |
| HTML、CSS、SCSS、TOML、Dockerfile | 支持本地文件、选择器、变量、mixin、配置依赖和构建阶段的结构导航。 |

- 在「编辑器设置 → 语言插件」可单独调整各语言的缩进宽度，默认沿用全局设置。Python 在项目设置中调整。gofmt 等外部工具按自身规则排版。
- 单文件模式只访问所选文件。跨文件分析请打开整个目录。大项目索引构建期间可能暂时查不到符号。
- 桌面端支持 5 MiB 以内的 UTF-8 文本，保留 UTF-8 BOM 和常见的 CRLF / LF 换行风格。超过 50 万个 UTF-16 码元的文件暂停后台分析。当前文件是 JSON、JSONC、YAML、XML、SQL 或 MySQL 时，状态栏会显示「分析已暂停」，按 F12 也会提示原因。仍可格式化、撤销、编辑和保存。
- 项目树最多列出 3 万项，超出时会显示「目录已截断」。后台索引默认跳过依赖、版本控制和常见构建目录，最多扫描约 800 个候选文件或约 600 万字符。全文搜索独立遍历项目文件。显式跳转会按路径和导入追加读取有限数量的候选。刷新会重建索引、关闭过期的外部标签并保留项目缓冲区。
- 清单之外的文件按纯文本打开，仍可编辑、搜索和保存。项目诊断仅供编辑参考。可信 Python、Maven 和 Go 工程可以运行相应任务，未集成调试器。
- 浏览器预览取得文件系统写入权限后也支持自动保存。只支持导入副本的浏览器需手动按 ⌘S 或 Ctrl+S 下载修改后的文件，避免每次停笔都触发下载。部分快捷键可能被浏览器或操作系统占用。

## 混合项目的外部库

打开工作区根目录后，Feather 会从项目树的各级子目录识别工程。例如 `server/go.mod` 和 `app/package.json` 会在「项目 → 外部库」下分别显示为 Go 和 JavaScript / TypeScript。同一种语言有多个工程时，展开语言后可按模块查看依赖。添加或移除子项目后，可点击「刷新项目」重新识别。

识别工程时会跳过隐藏子目录、`vendor`、`third_party` 等依赖目录和 `testdata`，避免把工具自带的示例当成项目源码。展开前端项目会按需读取入口文件的依赖。Go 工程需要先在 Go 面板信任并导入，Python 工程按各自激活的解释器显示标准库和第三方包。

## Python 工程

打开目录后，在 Python 文件的状态栏点击「Python 解释器」，或在「编辑器设置」打开「Python 语言设置」。可以从 [Nimbus 的 analyze.py](../examples/nimbus/tools/analyze.py) 开始。内置分析和格式化在浏览器和桌面端都可离线使用。无需安装语言服务器。默认每级缩进四个空格，可按项目设置为两个、四个或八个。

### 项目虚拟环境

1. 桌面版优先保留当前项目上次选择的解释器。首次打开时优先查找根目录的 `.venv`，还会查找 `venv`、`.conda`、`env`、包含 Python 配置文件的子目录中的 `.venv`、当前环境、常见 Conda 安装和系统路径。也可填入解释器或环境目录的绝对路径。扫描只读取路径和环境信息。信任前不会启动项目的 Python。
2. 已有 `.venv` 时，核对解释器后选择「信任并使用解释器」。没有时，选择用于创建环境的 Python 3.8+，点击「创建并使用 .venv」。确认后 Feather 通过标准库 `venv` 在项目根目录创建独立环境，尝试使用 `ensurepip` 离线启用 pip。不会覆盖已有目录或自动安装项目依赖。
3. 如需安装依赖，请先检查并保存根目录的 `requirements.txt`，在当前项目本地 `.venv` 下选择「将 requirements.txt 安装到 .venv」并在系统对话框中确认。pip 可能联网、运行构建脚本和更改依赖版本。没有 pip 时可先选择「在 .venv 中启用 pip」。如果 Python 未提供 `ensurepip`，或环境由外部工具管理，可自行安装后选择「刷新依赖」。刷新会更新已安装的包、外部库和编辑器分析。子项目环境、指向外部的目录链接和系统 Python 不提供内置安装操作。
4. 虚拟环境启用后，状态栏显示环境名称。脚本和测试会设置 `VIRTUAL_ENV`，将所选解释器目录置于 `PATH` 开头，并清除启动 Feather 时继承的 `PYTHONHOME` 和 `PYTHONPATH`。在运行设置里显式填写的环境变量优先。信任仅限本次会话，切换项目或停用插件会停止任务。
5. 在外部移动或重建环境后，切回 Feather 或点击「重新扫描」。已启用的解释器或 `pyvenv.cfg` 失效时，Feather 将断开环境并清除旧依赖信息。请核对路径并重新信任。若路径已不存在，可选择「忘记已保存的路径」。断开或忘记路径均保留磁盘上的文件。创建中断时请先检查遗留目录。

### 编辑、阅读和运行

1. 设置中可查看 `pyproject.toml` 和 `requirements*.txt` 声明的依赖。激活后可查看已安装的包及版本，在「外部库」展开标准库与第三方源码。分析器优先使用所选 Python 版本，支持项目根目录 `pyrightconfig.json` 或 `pyproject.toml` 中的 `[tool.basedpyright]`、`[tool.pyright]`，读取相对 `extraPaths`、`pythonVersion` 及 basic、standard、strict 检查级别。默认包含 `src`。
2. 输入函数调用可查看当前参数。悬停查看文档，按 F12 跳转定义、Shift+F12 查找引用。能匹配本机标准库声明时打开只读源码，其他情况可查看内置类型存根。第三方分析优先直接导入，再沿已加载的包追踪间接导入，读取 `.py` 和 `.pyi`，上限约 2,500 个文件或 12 MB。不同子项目可以分别选择解释器。动态导入、二进制扩展和超过预算的依赖可能缺少类型或源码。
3. 在右键菜单选择「重命名符号」可同时编辑多个文件，受影响的文件会在标签中打开。可在相应文件中撤销。可修复的诊断会提供操作。手动选择「整理并清理未使用的导入」会排序并移除未使用导入，保留包初始化文件和类型存根中的导出。请核对仅用于触发副作用的导入。
4. 「格式化代码」支持撤销。可以在 Python 设置中单独启用保存时格式化。支持 `[tool.ruff]` 的 `line-length` 和 `[tool.ruff.format]` 的 `quote-style`。存在语法错误时仍可保存原文。工具栏用不同状态表示检查中、未启用、失败、仅部分检查和完成，点击可查看问题。
5. 在 Python 文件右键菜单运行当前文件、pytest 或 unittest。先保存修改，或启用自动保存。工作目录相对于工程根目录，参数支持引号。测试默认从工作目录运行 `python -m pytest` 或 `python -m unittest discover`。需要在所选解释器中安装 pytest。可点击 Traceback 中的项目内文件行跳转。桌面项目分别记住解释器路径、缩进、格式化、参数和工作目录。环境变量每行一个 `NAME=value`，仅在本次会话中保留。

## Go 工程

桌面版打开包含 `go.mod`、`go.work` 或 Go 源码的目录。点击右侧 **Go**，核对路径并信任工程。内置的 [Nimbus 示例](../examples/nimbus/go-weather/main.go) 可以直接运行，无需外部依赖。

1. 打开「编辑器设置 → Go 语言设置」。可以指定 Go 可执行文件或 SDK 根目录，也可下载 SDK 并安装 gopls、goimports。当前模块实际使用的 Go 版本可能由 `go.work`、`go.mod` 和 `GOTOOLCHAIN` 决定。应用不会修改系统的 Go 设置。
2. 在「环境变量」中配置当前项目的代理、私有模块、缓存和工作区。保留空值会继承当前环境。切换 GOOS、GOARCH、CGO 或构建标签并应用设置后，文件树会随构建模型更新。不参与当前构建的文件会变淡，仍可打开。
3. 在[左侧外部库](go-panel.png)展开 Go SDK 或 Go Modules。外部缓存和标准库以只读方式打开。按住 ⌘ 或 Ctrl 点击声明引用，或按 F12。右键点击接口及方法并选择「转到实现」，可以[从候选列表选择类型或方法](go-implementation.png)。按 Alt + ← 返回。
4. 在右侧选择模块和包，双击操作或从右键菜单执行。在 `main` 旁点击运行标记可运行整个包。「构建与运行」的设置按钮可以填写参数、环境变量、工作目录和构建输出。相对路径从工作区根目录起算，程序参数和工具参数支持引号。日志、退出码和停止按钮位于同一窗口。
5. 默认在保存时整理导入和格式化。goimports 自带格式化，禁用自动排版时请同时关闭这两个开关。只想使用 gofmt 时关闭「整理导入」。格式化失败仍会保留并保存输入内容。可在「问题」中查看 gopls 诊断和手动 Vet 结果。
6. 自动下载只在可信工程中启用，可以在项目设置里关闭。Tidy、Vendor、Work Sync 和 Generate 可能写入文件，都需手动执行。Generate 还能执行工程内声明的外部命令。执行前核对目录、文件或包。手动重新加载不会触发 Tidy、Work Sync 或 Generate。

## Java 解析器

打开「编辑器设置 → 语言支持 → Java 语言设置」，也可以从[「语言插件」](plugins.png)里点击「前往 Java 语言设置」。停用 Java 插件后，两个入口都会置灰，重新启用会保留原来的配置。桌面版使用本机安装的 JDK 11 或更高版本，设置对这台电脑上的所有项目生效。

- 在[「本机 JDK」列表](java-settings.png)中扫描、添加、重命名或移除 JDK。选择包含 `bin/java` 和 `bin/javac` 的主目录，macOS 也支持 `.jdk` 包或其中的 `Contents/Home`。移除只影响列表，不会卸载 JDK。
- 「当前 JDK」可指定一个安装版本，也可自动使用列表中第一个可用的 JDK。每个 JDK 单独保存语言标准，默认跟随 JDK。自动模式下，已导入的 Maven 模块优先匹配其编译版本对应的已注册 JDK。手动选择优先。
- 缺少本机 JDK 时可以选择 Temurin 11、17、21 或 25，点击「下载 JDK」。桌面端从 Adoptium 下载，校验 SHA-256 后安装到 Feather 的私有目录。
- [「Java 语言标准」](java-standards.png)优先列出当前编译器支持的[长期支持版本](https://www.oracle.com/europe/java/technologies/java-se-support-roadmap.html)，并标注[主要特性](https://docs.oracle.com/en/java/javase/26/language/java-language-changes-release.html)。点击「显示全部版本」可以选用其他标准。用方向键浏览，回车确认，Esc 收起菜单。
- 例如，选用 JDK 21 和 Java 8 时，编辑器会用 [`javac --release`](https://docs.oracle.com/en/java/javase/21/docs/specs/man/javac.html#compiling-for-earlier-releases-of-the-platform) 按 Java 8 的语法和标准库 API 检查代码，标出 `"ab".repeat(2)` 等不兼容的调用。源码跳转仍使用所选 JDK 的源码，项目的 Maven 或 Gradle 配置保持不变。

## Java 代码检查和跳转

- 编辑时直接检查未保存的内容。例如在示例 `Station.java` 类中添加 `String a = 1;`，编辑器会标出 `1`，在[「问题」面板显示类型错误](java-diagnostics.png)。网页版和未检测到 JDK 时只检查基础语法和部分字面量类型错误。
- 按住 ⌘（Windows 和 Linux 使用 Ctrl）点击类型、方法或字段，也可按 F12。左侧「项目 → 外部库」可展开当前 JDK、依赖包和类。多模块工程按模块分组，书本图标指示源码是否已关联。Java 跳转按调用方模块的类路径解析依赖，打开或关闭其他模块的 JAR 源码不会改变可用依赖。
- 优先使用所选 JDK 的 `src.zip` 和依赖对应版本的 `-sources.jar`。没有源码时经确认按需获取并校验 CFR 0.152，使用实际字节码反编译。底栏会注明反编译状态。首次离线且没有缓存 CFR 时，会退回二进制声明。库标签只读，支持继续跳转、后退和前进。
- 未导入的目录保留本机 `lib/`、`libs/` 及原有 Maven 和 Gradle 缓存查找。浏览器版无法运行本机 Maven、JDK 或反编译器。

## Gradle 工程

打开目录后前往「编辑器设置 → 语言服务」，选择根设置文件或独立构建文件。核对本机 Gradle 路径或选用工程 Wrapper，点击「导入 Gradle 工程」并在系统对话框中确认。导入会执行工程配置，默认离线。只有需要从仓库解析缺少的依赖时才勾选联网。Wrapper 自身也可能下载 Gradle 发行包。详见[配置与边界](reading/setup.md#jvm)。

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
