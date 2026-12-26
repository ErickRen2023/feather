# 工程阅读开发与复测

[配置](setup.md) · [基线和选型](baseline.md) · [结果和限制](matrix.md) · [性能](performance.md)

## 接入一个插件

1. 在 [plugins.ts](../../src/language/plugins.ts) 注册名称、扩展名、特殊文件名和语法的动态导入。在 [capabilities.ts](../../src/language/capabilities.ts) 声明标志文件、工具、分组及可用操作。一个组可共享工程模型。能力声明用于描述提供者的上限，实际状态取决于插件开关、授权和服务响应。
2. 在 [ProjectRegistry](../../src/workspace/projects.ts) 选择模块边界。最近的工程为默认所有者，Cargo 工作区、Gradle 根和 .NET 解决方案可以提供更高层的服务根。每条依赖用语言、工程、模块、类型、名称、实际版本和目录联合标识。源码、声明、直接性与失败原因只在有证据时填写。已有 Maven、Go 和 Python 会话通过适配器提供实时数据，库树复用其专有的分页或归档读取机制。
3. 编辑器通过 [LanguageServices](../../src/language/services.ts) 请求 definition、references、implementation、hover、documentSymbols、workspaceSymbols、documentHighlight、signatureHelp、completion 和 diagnostics。编辑器不维护服务器连接。输入是在统一换行后的快照上计算的 UTF-16 偏移。返回路径、开始和结束位置，可附带目标文本、上下文和预览。结果回到 [Workbench](../../src/workspace/workbench.ts) 后先检查活动缓冲区和请求序号，再处理候选、历史和分屏。用户显式查引用时保留列表，即使只有一次调用。
4. 纯本地能力放在 [语言 Worker](../../src/language/worker.ts)。[链接索引](../../src/language/links/) 按文件维护声明、用法、导入和限定信息。引用需要反查到唯一同一目标。仅有同名文本时不报语义引用。解析器按需准备。文件变化使对应缓存和跨文件声明结果失效。
5. 需要独立服务器时复用 [stdio 协议](../../src-tauri/src/lsp.rs) 和 [会话管理](../../src-tauri/src/reading/mod.rs)。在新语言模型中限定可执行文件、参数、源文件类型、工程根和可浏览的库根。RPC 只开放固定操作。在 [前端会话](../../src/workspace/native.ts) 配置语言名和工具控件。只探测路径不启动项目，信任由桌面原生对话框确认。启动选项和读取边界由后端决定。安装必须是独立确认的固定方案，禁止把前端提交的文本交给 shell 执行。
6. 虚拟路径只在已登记的根和批准的上下文中使用。JDK 和源码 JAR 由选中的 Java 进程读取。Swift 接口、.NET 元数据和 Kotlin 服务返回的内容使用本次会话的虚拟文件表。刷新、撤销或切换工程时销毁旧内容。新增状态消息需要同时更新 [中英文词条](../../src/i18n.json)。
7. 为语言添加一个可重复的入口、目标、调用和干扰文件。使用 [阅读样例](../../tests/reading-fixtures.ts) 和 [桌面测试辅助函数](../../tests/reading-ui.ts)。跳转断言包括目标路径、声明内容、选区、行和列，另测反向引用和历史。另有 [插件样例](../../tests/plugin-samples.test.ts) 检查识别、语法和停用。

## 选择依据

- 脚本沿用 TypeScript 编译器的预处理、模块解析和 Language Service。宿主只按实际查找请求读文件，避免另写一套 exports 和 typesVersions 规则。Vue 使用仓库已有的语法树，按原位置生成脚本和模板表达式视图，复用同一依赖图。未嵌入完整 Vue Language Tools，因此只覆盖可映射的常见模板。
- Java 继续使用 javac 的元素身份和覆盖关系。Gradle 通过只在授权导入时加载的 [init 脚本](../../src-tauri/src/maven/feather.init.gradle) 提供真实依赖模型。无需再常驻 JDT。Kotlin 借用同一模块的归档查询，额外使用可选的本机服务器。
- Rust 和 C 系优先交给 rust-analyzer 和 clangd。Go 继续保留模块同步、平台和运行模型，与新增语言共用 LSP 消息、诊断和进程清理。Python 保留 BasedPyright 和 Ruff，在解释器快照上扩展传递导入。未随安装包分发新的语言服务器。新增 Node 离线声明的 [MIT 许可](../../public/licenses/types-node.txt) 随静态资源提供。
- 外部程序的安装许可和运行信任分开。Kotlin 兼容 JetBrains 命令行入口和 [fwcd 的独立服务](https://github.com/fwcd/kotlin-language-server)。本次执行了后者，未接受 JetBrains 的发行许可。其他工具的官方项目链接见[选型记录](baseline.md#技术选型与执行顺序)。

## 重放

在仓库根使用已安装的 npm 依赖、Rust 和 Playwright 浏览器。桌面桥运行本机 Rust 命令，浏览器渲染生产构建。它能测到选择、候选和滚动行为，测试用的确认回调不能验证真实系统对话框外观。

~~~sh
npm test
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --offline --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --offline --manifest-path src-tauri/Cargo.toml
npm run build
cargo build --offline --manifest-path src-tauri/Cargo.toml --example desktop_bridge
npm run test:e2e
node scripts/reading-benchmark.mjs
~~~

基础测试使用临时目录，部分真实工具用例按下表显式启用。不要在测试时使用含有私密凭据的依赖缓存。按需联网的集成测试使用测试项目和隔离工具目录。不同 Playwright 命令共享预览端口，应在上一个命令退出后再启动下一个。

| 环境变量 | 准备内容和测试范围 |
| --- | --- |
| FEATHER_RUST_IT=1 | 安装 cargo、rust-analyzer、rust-src，离线缓存 itoa 1，提供 git 和 rustup。测试本地 Git 仓库、path、注册表、重导出、特性、trait 和标准库。 |
| FEATHER_CLANG_IT=1 | clang、clang++、clangd 和系统头文件。C 走真实编译数据库，C++ 走备用参数、重载、未保存编辑和只读头文件。 |
| FEATHER_GRADLE_ZIP | 指向 Gradle 8.14.3 完整发行 ZIP，PATH 中有 gradle 和 JDK。实际生成 Wrapper 并在临时仓库解析 catalog、BOM 和传递源码。 |
| FEATHER_MAVEN_IT=1 | 见 [Maven 测试说明](../development.md#java-和-maven-集成测试)。FEATHER_TEST_MAVEN_HOME 可指向本机 Maven，FEATHER_TEST_SEED 可指向供复制的 Maven 依赖目录。 |
| FEATHER_PYTEST、FEATHER_HTTPX_IT=1 | 前者为已有 pytest、httpx 0.28.1 和 httpcore 1.0.9 的解释器路径。其他样例通过本地 Python 创建两个隔离环境。 |
| FEATHER_GO_IT=1 | 需要 go、gopls、goimports。FEATHER_GO_INSTALL_IT=1 另测下载和切换私有 SDK，使用独立的 GOPATH、GOMODCACHE 和 GOCACHE。 |
| FEATHER_ECOSYSTEMS_IT=1 | PATH 中提供 kotlin-language-server、java、dotnet 10、csharp-ls、swift、sourcekit-lsp、php、composer、phpactor、ruby、ruby-lsp、lua-language-server、bash-language-server。仅在自己控制的测试环境启用。测试脚本会在临时项目构建 Swift、准备 .NET 和生成无脚本的 Composer 自动加载文件。 |
| FEATHER_RUBY_BUNDLE | 指向已在隔离目录安装的 Ruby LSP 测试工程，包含 Gemfile 和锁定 ruby-lsp 0.26.11、logger 1.7.0 的 Gemfile.lock。让 PATH、GEM_HOME 和 GEM_PATH 指向同一 Ruby 及该依赖集。测试仅读取两个清单并在临时副本中打开 logger 源码。 |
| FEATHER_NUGET_IT=1 | 运行 dotnet restore，测试多项目解决方案及真实 Newtonsoft.Json 13.0.3 的元数据。 |
| FEATHER_KOTLIN_LIB | 放入 kotlin-stdlib-2.1.0.jar 和对应的 kotlin-stdlib-2.1.0-sources.jar，选择带源码的 JDK。 |
| FEATHER_COMPOSER_HOME | 指向已包含 composer.json、composer.lock 和 vendor 的测试目录。使用 monolog/monolog 3.9.0 和 psr/log 3.0.2。 |
| FEATHER_INSTALL_READING_IT=1 | 在新建的应用缓存中调用 npm 安装 Bash Language Server，验证版本、重用和独立授权。 |

[端到端阅读路径](../../tests/source-journey.spec.ts)直接复制 package-lock 对应的真实 CodeMirror 包。无需下载额外样例。升级锁文件后应复核声明行号。性能脚本支持通过 FILES 和 RUNS 设置文件数和采样次数。
