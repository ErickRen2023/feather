# 从入口到依赖的阅读能力核查

基线为 `547eb64`，开发分支为 `enhance#5`。本表记录改造前的状态，供后续回归比较。F 表示对应样例的完整操作通过，P 表示只能完成部分操作，– 表示没有该能力或复现失败，? 表示尚未验证，· 表示不适用。跨模块指工程模块边界，普通同目录跨文件只计作项目内定义。引用必须能区分声明、注释、字符串和同名符号。单纯分词结果不计入。

|插件|识别|高亮|工程|SDK|依赖|项目内|跨模块|标准库|第三方|引用|实现|悬停|结构|全局符号|增量|降级|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|JavaScript|F|F|P|–|P|F|P|–|P|F|?|P|F|P|P|P|
|JSX|F|F|P|–|P|F|P|–|?|F|?|?|F|P|P|P|
|TypeScript|F|F|P|–|P|F|P|–|P|F|P|F|F|F|P|P|
|TSX|F|F|P|–|P|F|P|–|?|F|?|P|F|P|P|P|
|Rust|F|F|–|–|–|P|–|–|–|P|–|P|F|P|P|P|
|C|F|F|–|–|–|P|–|–|–|P|–|P|F|P|P|P|
|C++|F|F|–|–|–|P|–|–|–|P|–|P|F|P|P|P|
|Vue|F|F|–|–|–|–|–|–|–|–|–|–|–|–|–|–|
|Java|F|F|P|F|P|F|P|F|F|P|–|F|P|P|P|P|
|Python|F|F|P|F|P|F|P|P|P|F|P|F|P|P|P|F|
|Go|F|F|F|F|F|F|F|F|F|F|F|F|F|P|P|P|
|Kotlin|F|F|–|–|–|–|–|–|–|–|–|–|–|–|–|–|
|C#|F|F|–|–|–|–|–|–|–|–|–|–|–|–|–|–|
|Swift|F|F|–|–|–|–|–|–|–|–|–|–|–|–|–|–|
|PHP|F|F|–|–|–|–|–|–|–|–|–|–|–|–|–|–|
|Ruby|F|F|–|–|–|–|–|–|–|–|–|–|–|–|–|–|
|Lua|F|F|–|–|–|–|–|–|–|–|–|–|–|–|–|–|
|Shell|F|F|–|–|–|–|–|–|–|–|–|–|–|–|–|–|
|HTML|F|F|–|·|–|–|–|·|–|–|·|–|–|–|–|·|
|CSS|F|F|–|·|–|–|–|·|–|–|·|–|–|–|–|·|
|SCSS|F|F|–|·|–|–|–|·|–|–|·|–|–|–|–|·|
|JSON|F|F|–|·|–|–|–|·|–|–|·|–|–|–|–|·|
|YAML|F|F|–|·|–|–|–|·|–|–|·|–|–|–|–|·|
|XML|F|F|–|·|–|–|–|·|–|–|·|–|–|–|–|·|
|TOML|F|F|–|·|–|–|–|·|–|–|·|–|–|–|–|·|
|SQL|F|F|–|·|·|–|–|·|·|–|·|–|–|–|–|·|
|MySQL|F|F|–|·|·|–|–|·|·|–|·|–|–|–|–|·|
|Dockerfile|F|F|–|·|–|–|–|·|–|–|·|–|–|–|–|·|
|Markdown|F|F|–|·|·|P|–|·|·|–|·|–|F|P|P|·|

## 证据与故障定位

- 本次重跑 `npm test`，14 个文件 194 项通过。包含 29 个插件的真实文件、着色区间和开关往返，见 [plugin-samples](../../tests/plugin-samples.test.ts)。[语言测试](../../tests/languages.test.ts)检查未保存文本、作用域、继承配置和接收者。[索引测试](../../tests/index-limits.test.ts)覆盖 4 组边界。Go、Java、Python 的 F 项还参考桌面桥与既有 [Go](../go-acceptance.md)、[Java](../java-acceptance.md) 验收及 [Python 工程测试](../../tests/python.spec.ts)。本机核查记录包含两个浏览器的 F12 结果，此处将失败用例写入可重放测试，不依赖临时目录。
- `plugins.ts` 按名称和扩展名提供语法。Workbench 又手写了一套扩展名，漏了 hh、hxx 等。Worker 的 `ProjectIndex` 延迟解析，打开和编辑会更新单文件缓存，刷新则销毁整个 Worker。无解析器时 `references` 把字符串、声明也算作调用。Rust 限定名因无接收者约束，能把 std::fs::read_to_string 指向 local.rs。
- `scriptTypes.ts` 和 `project.rs` 只找根目录的直接声明，5000 项和 8 MB 共享额度。先引入 lucide-react 会使 @codemirror/autocomplete 消失。60 个依赖再加 60 个 @types 刚好用完 120 个名额。350001 字节的 lib.ts 需手动打开。TS 服务过滤 /lib.*.d.ts 和缺包诊断，Workbench 又跳过库内请求、结构分析和刷新。四种脚本简单的调用到定义和反查均通过。
- Java 使用常驻 javac 和 Maven 模型，类路径由模块选择，引用仍走客户端索引，两个 render 重载无法区分。Python 使用浏览器 BasedPyright、Ruff 与解释器快照，只有显式导入第二个包才能继续追踪。Go 的 GOROOT 和模块根目录授权、进程重启、UTF-16、未保存文件同步是可复用的实现。导航历史和分屏缓冲区已共用 `Workbench.open`。
- Vue 组件、脚本、七种 P2 语言的双文件样例都未命中定义。HTML 引用、SCSS 变量、CSS 自定义属性、SQL/MySQL 表、JSON 引用、XSD、TOML 路径、YAML 锚点、Docker COPY 失败。Markdown 预览能打开本地相对链接。

## 技术选型与执行顺序

1. 保留此基线与 [基准脚本](../../scripts/reading-benchmark.mjs)，以相同构建方式复测。启动到编辑器、扫描结束、首个检查完成、页面 JS 堆、实际选择声明分别计量。
2. 扩展插件声明和现有 Worker 请求，以 [LSP 3.17](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/) 的操作对齐本机进程。按工程、模块、来源和版本隔离依赖。只读来源不进入保存、Git 或重命名路径。普通工程路径继续拒绝符号链接。为信任、旧请求、预算、定位和插件关闭写测试。
3. 复用现有 [TypeScript 模块解析](https://www.typescriptlang.org/docs/handbook/modules/reference.html) 和 [工程引用](https://www.typescriptlang.org/docs/handbook/project-references.html)，让实际请求驱动只读文件加载。Rust 使用 [rust-analyzer](https://rust-analyzer.github.io/book/configuration.html) 与 [cargo metadata](https://doc.rust-lang.org/cargo/commands/cargo-metadata.html)。C 系使用 [clangd 编译命令](https://clangd.llvm.org/design/compile-commands) 和后备参数。三者均测试同名、多模块和依赖续跳。
4. Vue 评估 [Vue Language Tools](https://github.com/vuejs/language-tools) 的虚拟文档和 TypeScript 协作。Java 保留 javac、Lombok 和 Maven，使用 [Gradle 模型](https://docs.gradle.org/current/userguide/tooling_api.html) 获取解析后的依赖，避免重复安装 [JDT LS](https://github.com/eclipse-jdtls/eclipse.jdt.ls) 和启动第二个 JVM。根据 [BasedPyright 导入规则](https://docs.basedpyright.com/latest/usage/import-resolution/) 补足虚拟文件。按 [gopls 工作区](https://go.dev/gopls/workspace) 复测已有工程和降级。
5. 按需连接 [Kotlin LSP](https://github.com/Kotlin/kotlin-lsp)、[Roslyn csharp-ls](https://github.com/razzmatazz/csharp-language-server)、[SourceKit-LSP](https://github.com/swiftlang/sourcekit-lsp)、[Phpactor](https://phpactor.readthedocs.io/en/master/usage/language-server.html)、[Ruby LSP](https://github.com/Shopify/ruby-lsp)、[LuaLS](https://github.com/LuaLS/lua-language-server)、[Bash LS](https://github.com/bash-lsp/bash-language-server)。使用本机独立进程，不随 Feather 分发这些工具，尤其不假定 Kotlin 二进制可再分发。配置、标记和 SQL 使用本地结构和静态关系，禁止执行文件、访问远程 schema 或连接数据库。
6. 运行 Vitest、Rust、Clippy、生产构建、真实服务和双浏览器测试。按文件路径、声明区间和历史落点验收。记录性能、适用范围、失败和未验证项。
