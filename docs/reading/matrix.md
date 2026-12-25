# 29 个插件的工程阅读验收

2026-12-25，macOS arm64。对照[改造前矩阵](baseline.md)、[使用和授权](setup.md)、[开发与复测](development.md)、[性能记录](performance.md)。

## 读一条完整调用链

[实际操作测试](../../tests/source-journey.spec.ts)从空白设置和一个带中文、空格、井号的临时目录开始。入口旁边还有一个未被引用的同名函数。依赖直接取自当前锁文件中的 CodeMirror view 6.44.3 和 state 6.7.6。没有提前打开目标。Chromium 和 WebKit 均通过以下路径。

| 操作 | 实际落点 |
| --- | --- |
| 在 `src/main.ts` 第 2 行点击 `openEditor()` | `src/ui.ts` 第 2 行同名导出函数，排除 `other/ui.ts` |
| 点击 `new EditorView()` | 两个候选显示声明片段。选中类后到 `@codemirror/view/dist/index.d.ts` 第 738 行 |
| 在 state getter 点击 `EditorState` | `@codemirror/state/dist/index.d.ts` 第 1092 行 |
| 在 doc 字段点击 `Text` | 同文件第 31 行的抽象类 |
| 点击 `Iterable` | `tslib:/lib.es2015.iterable.d.ts` 第 48 行的接口 |
| 连续后退 5 次，再前进 1 次 | 经过原来的 Text、doc、getter、构造调用回到入口调用行，前进回到 `src/ui.ts` |

每个正向跳转均核对活动路径、当前声明、选区和行列。后退核对每一步的活动路径和调用行。库文件显示只读。这条路径走的是 npm 发布的类型声明和 TS 标准库声明。要验证包内的实际实现，可复测 [PHP 入口 → Monolog Logger 第 35 行 → psr/log LoggerInterface 第 20 行](../../tests/linked-reading.spec.ts)、[Python httpx → httpcore](../../tests/python-reading.spec.ts) 和 [Rust 工程 → itoa、rust-src](../../tests/native-reading.spec.ts)。

## 结果矩阵

F 表示表后列明的样例和范围内完整通过，P 表示有条件、部分支持或静态近似，– 表示尚未实现，? 表示当前没有足够的独立验证，· 表示不适用。工程列考察工程标志和模块归属。SDK 列考察本机工具发现，内置 TS 引擎无需 Node 运行时。跨模块要求实际模块边界。引用要求能够回到特定声明，纯文本搜索不计入。增量列包括未保存编辑，依赖和清单变更仍可能需要刷新。表中按桌面功能可用且对应服务已授权时的能力评估，最后一列单独说明降级。

|插件|识别|高亮|工程|SDK|依赖|项目内|跨模块|标准库|第三方|引用|实现|悬停|结构|全局符号|增量|降级|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|JavaScript|F|F|P|–|P|F|P|P|P|F|?|P|F|P|P|P|
|JSX|F|F|P|–|P|F|P|?|P|F|?|?|F|P|P|P|
|TypeScript|F|F|F|–|P|F|F|F|F|F|P|F|F|F|P|F|
|TSX|F|F|P|–|P|F|P|?|P|F|?|P|F|P|P|P|
|Rust|F|F|F|F|F|F|F|F|F|P|F|P|F|P|P|P|
|C|F|F|P|F|P|F|P|?|?|P|P|P|F|P|P|P|
|C++|F|F|P|F|P|F|P|F|P|F|P|P|F|P|P|P|
|Vue|F|F|P|–|P|F|P|?|P|P|?|P|P|P|P|P|
|Java|F|F|F|F|F|F|F|F|F|F|F|F|P|P|P|P|
|Python|F|F|P|F|P|F|F|P|F|F|P|F|P|P|P|F|
|Go|F|F|F|F|F|F|F|F|F|F|F|F|F|P|P|P|
|Kotlin|F|F|P|P|P|F|P|F|P|P|P|P|P|P|P|P|
|C#|F|F|F|F|P|F|F|P|P|P|P|P|P|P|P|P|
|Swift|F|F|P|F|P|F|P|P|?|P|P|F|P|P|P|P|
|PHP|F|F|F|F|F|F|P|?|F|P|P|P|P|P|P|P|
|Ruby|F|F|P|F|P|F|P|?|P|P|?|P|P|P|P|P|
|Lua|F|F|P|P|P|F|P|P|P|P|·|P|P|P|P|P|
|Shell|F|F|P|F|P|F|P|·|·|P|·|P|P|P|P|P|
|HTML|F|F|–|·|P|P|·|·|–|P|·|P|P|P|P|·|
|CSS|F|F|–|·|P|P|·|·|–|P|·|P|P|P|P|·|
|SCSS|F|F|–|·|P|P|P|·|–|P|·|P|P|P|P|·|
|JSON|F|F|P|·|P|P|P|·|–|P|·|P|P|P|P|·|
|YAML|F|F|P|·|P|P|·|·|–|P|·|P|P|P|P|·|
|XML|F|F|P|·|P|P|P|·|–|P|·|P|P|P|P|·|
|TOML|F|F|P|·|P|P|P|·|–|P|·|P|P|P|P|·|
|SQL|F|F|–|·|·|P|·|·|·|P|·|P|P|P|P|·|
|MySQL|F|F|–|·|·|P|·|·|·|P|·|P|P|P|P|·|
|Dockerfile|F|F|–|·|P|P|·|·|–|P|·|P|P|P|P|·|
|Markdown|F|F|–|·|P|F|·|·|·|P|·|P|F|P|P|·|

## 验证依据

- 所有插件都在[插件测试](../../tests/plugin-samples.test.ts)中检查真实文件识别、着色和开关。[工程登记测试](../../tests/reading.test.ts)核对多工程、多版本、禁用插件及缺少服务时的误跳防护。普通跨文件没有自动算为跨模块。部分配置文件的工程归属由使用它们的插件提供。
- [JS、JSX、TS、TSX 和 Vue](../../tests/script-reading.spec.ts)在真实编辑区交替使用修饰键点击和 F12，验证未打开文件、同名干扰、Shift+F12、pnpm 链接和依赖新增、修改、移除后的刷新。[编译器测试](../../tests/script-reading.test.ts)覆盖嵌套依赖、多版本、exports、typesVersions、无声明的 JS、Node、workspace references、声明与源码关联、Vue 2 和 Vue 3 的 props、事件与别名。Vue 还从模板进入组件、API、npm 声明，再后退。
- [Rust 和 C 系](../../tests/native-reading.spec.ts)使用 rust-analyzer 1.100.1、rust-src、离线 Cargo 缓存和本机 clangd。Rust 验证 path、Git、itoa、重导出、特性、关联类型、trait 实现，以及同名干扰下进入标准库 fs.rs。C 验证 compile_commands.json 的宏和 include、声明与实现互跳。C++ 验证备用编译参数、重载、未保存修改、vector、空闲恢复和撤销。另测 CMake 本地第三方头中的模板和继承。
- [Java 和 Gradle](../../tests/jvm-reading.spec.ts)检查 javac 的重载身份、覆盖、Wrapper 8.14.3、版本目录、BOM、模块独立类路径、传递依赖和源码。[Maven](../../tests/maven.spec.ts)复测本地私服、Lombok、离线、JDK 切换、源码及无源码 JAR。Kotlin 与 Java 双向调用另有纯本地样例，同时测试 fwcd 1.3.13、JDK 21、Kotlin 2.1.0 源码包的 emptyList 和 JDK ArrayList。
- [Python](../../tests/python-reading.spec.ts)在两个 venv 下验证同名包隔离、editable、namespace、存根到实现及未在入口导入的 httpcore 1.0.9。使用 httpx 0.28.1 和现有 BasedPyright。[Go](../../tests/go-language.spec.ts)使用 Go 1.26.2 和 gopls 0.23.0，复测 go.work、replace、vendor、外部模块、构建条件、接口、未保存快照和异常退出重建。[工具切换](../../tests/go-model.spec.ts)还实际安装并切换了独立 Go 1.26.5。
- [其余本机服务](../../tests/native-reading.spec.ts)使用实际进程和项目。C# 以 .NET 10.0.405、csharp-ls 0.24 验证双项目解决方案、NuGet Newtonsoft.Json 13.0.3 和 Console 元数据。Swift 6.3.3 验证 SourceKit-LSP 和 Array 接口。LuaLS 3.19.4 验证 require 和 string.upper。Bash Language Server 5.8.1 验证脚本间函数。另有拒绝授权、安装不自动信任、项目内假工具和服务失败后重新配置的反例。
- [跨模块和包](../../tests/package-reading.spec.ts)另测 SwiftPM 的两个 target、Ruby LSP 0.26.11 与锁定的 logger 1.7.0、Phpactor 2026.11.22 经 PSR-4 和继承进入 trait、clangd 经 CMake include 进入第三方 hxx。Swift 和 Ruby 额外检查悬停。Swift 的包索引可能晚于服务就绪，测试等待实际定义出现。
- [十九组本地样例](../../tests/reading-fixtures.ts)覆盖七种 P2 语言、混合工程中的 Java 和其余十一种文件类型。[单元测试](../../tests/links.test.ts)核对定义、反查、引用偏移、清空目标后的缓存失效、动态路径拒绝及 SQL 别名。[双浏览器测试](../../tests/linked-reading.spec.ts)对每组检查实际声明、行列、后退、前进和选择引用。额外验证了 SQL 同名候选、迁移刷新后的结构与符号搜索、Docker 构建阶段、Markdown 编码路径和跨文件标题。
- [Git](../../tests/git.spec.ts)、[文件恢复](../../tests/recovery.spec.ts)、[编辑器](../../tests/editor.spec.ts)、[界面语言](../../tests/i18n.spec.ts)覆盖切换分支、外部修改、冲突保护、自动保存、分屏、历史及中英文切换。工程变化和异常按相关后端验证，没有对每种语言重复全部故障组合。

## 分阶段检查

| 阶段 | 通过情况 |
| --- | --- |
| 改造前核查 | 194 项前端、41 项 Rust、生产构建。 |
| 统一接口和工程模型 | 197 项前端、41 项 Rust、15 项桌面交互。 |
| P0 | 206 项前端、42 项 Rust、46 项集成。 |
| P1 | 209 项前端、42 项 Rust、110 项集成，另有 16 项条件跳过。Maven 扩展集成另跑 11 项。 |
| P2 和文件导航 | 232 项前端、42 项 Rust。集成首次 102 项通过，2 项 npm 下载失败，在调整安装器的缓存和重试后两项重跑通过。 |
| 最终检查 | 232 项前端、45 项 Rust，TypeScript 检查、Prettier、cargo fmt、Clippy 严格检查、Vite 构建和桌面程序 debug 构建通过。 |

最终 Playwright 清单为 25 个文件、442 项。主回归 434 项中 411 项首次通过，20 项按配置跳过，3 项单独串行重跑通过。另补充 8 项跨模块和包用例，全部通过。合计 422 项通过，20 项跳过。跳过的是 WebKit 中仅安排在 Chromium 执行一次的 Go 和 Maven 原生用例，其 Chromium 对应项均通过。抽取[共用测试辅助函数](../../tests/native-fixture.ts)后复测 38 项本机服务和完整阅读路径，全部通过。分阶段记录和重复复测没有累加到最终数量。

主回归中 WebKit 的一次 Maven 导入先标记了 lombok，预期是特意缺失的 unavailable。另一次无源码 JAR 回退到类声明，没有得到 CFR 反编译内容。两项重跑通过，未锁定前两次的根因。第三项为 npm 下载时 TLS 连接重置。三项重跑都保留了原断言。私有缓存中另实测安装并探测 rust-analyzer、cargo 1.101.0 和 csharp-ls 0.24，系统默认工具链保持不变。

## 已知限制和后续顺序

1. **先补可靠性和平台验证。** 这次使用 macOS 上的 Chromium、WebKit、生产前端和 Rust 桌面桥。没有实测 Windows、Linux、签名安装包或原生授权对话框外观。需补 Maven 与 npm 在网络不稳定时的可重复测试、Swift 大包第一次可导航的状态提示，以及原生窗口的峰值内存与输入延迟。见[性能报告](performance.md)。
2. **再覆盖复杂工程。** 纯 Yarn PnP、工作区外的 pnpm 链接、生成的 Rust 源码与过程宏、复杂 CMake 生成参数、Android 变体和 Gradle 复合构建未覆盖。C/C++ 对 vcpkg、Conan 和 Makefile 使用常见目录与静态参数，优先提供编译数据库。Vue 的模板映射不能覆盖全部插槽、宏和自定义转换。Python 仍依赖正确的解释器及可读取的包路径。更换工程清单和工具后可能需要刷新或重新授权。
3. **按生态扩展源码。** fwcd 服务在带井号的目录启动失败，保留本地混合语言和源码 JAR 跳转。没有代为接受 JetBrains 发行许可。C# 二进制通常返回元数据，Swift 标准库显示生成的接口。Xcode 仅识别工程标志，未接入 Scheme。Ruby 动态元编程、Lua 动态搜索器、PHP 动态加载及第三方 SwiftPM 包需更多真实工程。未验证的格子保留问号。
4. **保持静态导航的边界。** 本地链接依赖可见声明和确定的路径，悬停主要显示目标行与相邻注释，不能推导任意运行时类型。无法唯一反查的调用不计作准确引用。动态 Shell 路径、远程 Schema、模板生成的 SQL 和运行时样式不执行求值。优先增强这些语法的范围和别名判断，避免扩大同名误跳。
