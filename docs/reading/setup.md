# 从入口读到依赖

先用「打开项目」选择包含清单的目录。保留原来的工具链和依赖即可。打开单个文件时，Feather 只拥有这个文件的权限。语言插件可在编辑器设置里逐个开关。

1. 在项目树选入口文件。底栏会显示索引、依赖或工具状态。打开「编辑器设置 → 语言服务」可以查看识别到的工程、相对目录和清单。多语言目录按当前文件选择对应服务。
2. 在调用处按 F12，或按住 ⌘ 点击。Windows 和 Linux 用 Ctrl。多个候选会显示文件、行列和声明片段。Shift+F12 查找项目内引用，右键「转到实现」查看服务能够确认的实现。悬停可看签名、文档或目标行。
3. 从「项目 → 外部库」展开工具链和依赖。只读标签支持继续导航。使用 ⌥← 和 ⌥→ 后退、前进，在其他系统上使用 Alt。按 ⌘7 或 Ctrl+7 看结构。按 ⌘P 或 Ctrl+P 搜文件，输入 @ 加符号名搜声明。搜索覆盖已索引和已加载的库，部分服务还能返回额外工作区符号。
4. 发现「部分索引」时可以先在目标导入或文件名处执行 F12。依赖安装、版本切换、文件移动后点击「刷新项目」。跨分支切换会按原有文件保护规则重新读取干净的标签。刷新后若显示信任提示，需要重新启用相应的本机服务。

## 工具和信任

未授权的陌生工程可先用本地语法和文件关系阅读。打开设置的「语言服务」页，核对 SDK 和语言服务的可执行文件绝对路径。留空时通过进程 PATH 和常用安装位置检测。macOS 从访达启动时，PATH 可能与终端不同。路径框只填可执行文件，不填附加命令或参数。

「检测工具」只检查文件位置和权限，不保证版本兼容。选择「信任并启动」后核对原生对话框中的目录、工具和附加头文件路径。信任按工程和模块授予。停止并撤销信任、关闭工程或停用对应插件可停止服务。新增的本机服务空闲约三分钟后释放进程，下次查询再启动。重启后会重新发送当前内容和同模块的未保存缓冲区。

- 服务可能执行项目代码、调用构建工具、加载扩展、写入缓存或访问网络。Feather 的阅读查询发往本机进程，无法替第三方进程保证完全离线。离线参数也无法限制任意工程脚本。无法确认仓库安全性时保留本地模式。
- 「安装到 Feather 缓存」与工程信任分开确认。现有 rustup 可在应用私有目录安装独立 stable 工具链、rust-analyzer 和 rust-src。已有 .NET SDK 可安装 csharp-ls 0.24.0。macOS 和 Linux 上可用 npm 安装 bash-language-server 5.8.1，安装时禁止生命周期脚本。工具位于应用配置目录下的 `tools/reading`，不会更改系统默认 SDK。已有 JDK、Go 的下载按钮继续使用各自的设置页。
- 其余服务由用户提供兼容版本。优先选择团队已经使用的 SDK。需要接受许可的工具请自行检查发行条款。工具未安装、版本不兼容或启动失败时核对绝对路径，停止旧服务后重新授权。项目依赖仍需按照所属工程的可信安装流程准备。

## JavaScript、TypeScript 和 Vue

无需启动 Node 即可查看已安装的包。工作区可包含多份 `package.json`、tsconfig、jsconfig、npm、Yarn 或 pnpm 的锁文件。以实际安装位置决定版本。优先按编译器的模块入口、exports、types、typesVersions、路径别名和嵌套安装解析。支持工作区内的 pnpm 链接。纯 Yarn PnP 和指向工作区外的链接不在自动读取范围内。

类型声明可继续跳到其他声明。可从包的 source、main 或声明映射找到实现时，只对匹配的导出跳到源码。Node 内置模块优先使用工程的 @types/node，缺少时按需加载随应用提供的声明。声明无法展示运行时内部实现。Vue 的模板标签、属性、事件和表达式映射到脚本或被导入组件。Vite 支持常用的字面量别名，不执行配置代码。

## Rust、C 和 C++

| 工程 | 选择工具 | 建议先检查 |
| --- | --- | --- |
| Cargo | cargo、rust-analyzer、与工具链匹配的 rust-src | 从工作区根目录打开。用逗号分隔特性。确认锁文件、注册表、Git 缓存和 path crate 均可用。按离线模式读取 cargo metadata，禁用过程宏、构建脚本和保存时检查。依赖动态生成的源码可能不可见。 |
| C / C++ | clangd、clang 或 clang++，也可指定可信编译器 | 优先使用工程根或常见构建目录的 compile_commands.json，或 compile_flags.txt。可把额外 include 目录每行写一个。没有编译数据库时，使用常见 CMake、Makefile、Conan 和 vcpkg 路径及编译器系统头。复杂宏和生成文件需要真实编译参数。 |

## JVM

Java 使用选定的 JDK 和 javac。通过「Java 语言设置」选择 JDK 或语言标准。已有 Maven 信任、Wrapper、Lombok、依赖源码和运行设置见[Java 与 Maven](../languages.md#java-解析器)。只有二进制时先显示可读取的声明，首次获取 CFR 需要确认。

Gradle 导入使用已授权的本机程序或 Wrapper、临时 init 脚本及 Gradle 的解析结果。使用常规 JVM source sets，区分主代码和测试，保留各模块单独的依赖和源码。默认带 `--offline`、`--no-daemon`。离线未缓存的插件或源码可能无法解析。修改构建文件、版本目录、BOM 或 JDK 后重新导入。Android 变体、复合构建和自定义 source set 仍需逐项目验证。

Kotlin 可以指定 kotlin-lsp 或 kotlin-language-server，SDK 选择 java。没有可用服务时，常见包名、显式导入及方法接收者仍可跨 Java 和 Kotlin 导航。已有 JDK、工程 lib 或 libs 目录、Gradle 和 Maven 关联的源码 JAR 可补充类型与标准库函数。需要与二进制同版本的源码包。在本机验证的 fwcd 服务对含 # 的目录存在启动问题，遇到此问题可保留本地导航。未代用户接受其他发行版的许可。

## Python 和 Go

在 Python 文件下选择对应子工程的解释器，确认后读取标准库、site-packages、常见 editable 路径和命名空间包。优先匹配真实实现，无法对应时保留存根。pyproject.toml、requirements、Poetry、uv 及 Pipenv 的工程标志用于发现和配置。实际安装状态取决于所选解释器。详见[选择 Python 环境](../languages.md#python-工程)。

Go 仍通过单独的 Go 面板管理信任、SDK、gopls 和 goimports。核对 go.work 中的模块、replace 和 vendor。缺少 gopls 时，本地索引仅解析能确认模块路径的常用引用。[Go 工程指南](../languages.md#go-工程)说明模块下载和命令权限。

## 其他本机语言服务

| 语言 | 可执行文件 | 工程和依赖 |
| --- | --- | --- |
| C# | dotnet、csharp-ls | 打开包含 .sln、.slnx 或 .csproj 的目录。先准备工程的还原结果。读取 obj/project.assets.json、NuGet 缓存和项目引用。服务提供的元数据视图是只读反编译内容。 |
| Swift | swift、sourcekit-lsp | 优先打开含 Package.swift 的目录。支持 SwiftPM 的 Package.resolved、.build/checkouts 和本机生成的 Swift 接口。完整跨模块引用往往需要已有的构建索引。能识别 Xcode 工程标志，未接入 Scheme 选择或自动生成构建服务器。Apple SDK 相关能力依赖 macOS 环境。 |
| PHP | php、phpactor | 检查 composer.json、composer.lock、vendor 和 Composer 生成的自动加载映射。显式命名空间、use 和常见静态调用允许在本地查找。 |
| Ruby | ruby、ruby-lsp | 使用与 Gemfile.lock 匹配的 Ruby 和 Bundler 环境。授权后读取本机 RubyGems 与 vendor/bundle。动态元编程依赖服务支持。 |
| Lua | lua-language-server，可选 lua | 查看 .luarc.json、require 和 package.path。标准库来自服务配套的 meta 声明。 |
| Shell | bash、bash-language-server | 支持函数、赋值、source 和点命令。动态变量、命令替换与通配路径不会在本地执行以求值。 |

## 标记、配置与数据库脚本

- HTML 的本地 href、src、class 与 id 可以关联样式声明。CSS、SCSS 可沿变量、mixin、@use、@import 和常见下划线文件导航。
- JSON 支持本地 Schema、$ref、JSON Pointer 和 $anchor。YAML 的别名指向同文件前置锚点。XML 可读 include、schemaLocation 和常见 XSD 名称。TOML 可关联本地路径、工作区包名及字段结构。远端地址不会触发下载。
- SQL 和 MySQL 以工程中的 CREATE TABLE、CREATE VIEW 和常见 ALTER TABLE ADD 建立索引。可以用 schema、表别名区分字段。未限定的同名对象显示候选。不会打开数据库连接。
- Dockerfile 支持 COPY、ADD 的本地文件、构建阶段和 ARG、ENV。Markdown 支持相对文件、编码路径、跨文件标题和重复标题后缀。预览操作见[使用指南](../guide.md#markdown-预览)。
