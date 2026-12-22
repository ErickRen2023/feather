# Go 语言特化验收

分支 `enhance#3` 从 `main` 的 `5b9ad7f` 建立。目标是让桌面端按真实 Go 工具链打开、阅读、检查、构建和运行工程。工作区内可同时使用 Java、Go 和其他语言。

## 现状与实施顺序

- 编辑器使用 React、CodeMirror 和语言 Worker。原有 Go 插件负责高亮、基础符号和引用，单文件格式化调用 WebAssembly gofmt。没有 Go SDK 管理、gopls 客户端、模块索引或独立运行配置。
- 工作区已有受限文件访问、异步保存与冲突保护、导航历史、只读库标签和 Problems。Java 已实现外部库、项目授权、设置、下载校验、工具窗口和进程组取消。仓库未提供独立终端。沿用现有组件和存储边界，提取共享进程及工具栏能力。
- 第一阶段接入 SDK、项目环境、信任、后台模块解析和文件变化检测。第二阶段用常驻 gopls 对接编辑缓冲区、诊断和导航，同一模型驱动左侧库树和右侧操作。第三阶段集成格式化、运行、生成和设置，再验证实际界面及其他语言。
- 参考 [Go 工具链选择](https://go.dev/doc/toolchain)、[模块与工作区](https://go.dev/ref/mod)、[Go 命令](https://pkg.go.dev/cmd/go)、[gopls 导航](https://go.dev/gopls/features/navigation)、[诊断](https://go.dev/gopls/features/diagnostics) 和 [goimports](https://pkg.go.dev/golang.org/x/tools/cmd/goimports)。
- 默认开启格式化、整理导入、可信工程自动获取依赖。Vet、Tidy、Vendor、Work Sync、Generate 仅手动执行，不修改全局 Go 设置。保留既有能力。排除 F06、F07、M08、N06、A01、调试、分析器、测试管理、框架专项和独立索引重写。

## 验收清单

| ID | 验收项目 | 验收标准 | 状态 | 实测依据 |
|---|---|---|---|---|
| F01 | 手动格式化 | 文件、Package、Module 均可执行格式化 | PASS | go-tools 测试对比包、模块、只读和嵌套路径。go-editor 在两种引擎验证当前文件和模块格式化及撤销。 |
| F02 | 保存自动格式化 | 保存时自动格式化，支持关闭且无递归触发 | PASS | go-editor 验证主动保存、自动保存、全部保存、关闭开关、语法失败原样保存。统计真实 IPC 调用，未变化时不重复格式化。 |
| F03 | Goimports | 自动补充、删除及整理 Import | PASS | go-tools 和 go-editor 用 goimports 增补 fmt、os 并移除 log，未信任时只调用 gofmt。 |
| F04 | 实时错误检查 | 错误可定位、实时更新并自动清除 | PASS | go-language 通过 9 类错误及 UTF-16 定位和修复。go-editor 验证悬停、清除和未写回磁盘。 |
| F05 | 手动 Go Vet | 正确执行包级及模块级检查并支持错误导航 | PASS | go-tools 从单文件检查整个包并验证模块 Vet 错误行列及重跑清除。go-ui 点击跳到 bad/printf.go。 |
| M01 | Go SDK 管理 | 自动发现、下载、选择并正确使用 Go 工具链 | PASS | go-model 的联网测试实装并校验 go1.26.5，与 go1.26.2 共存。验证重复使用、go.mod、go.work 及 GOTOOLCHAIN=path/local。 |
| M02 | Module 识别 | 正确识别单模块、多模块和嵌套模块 | PASS | go-model 真实单模块、多模块、嵌套及裸文件。go-ui 验证外部新增和删除时的界面联动。 |
| M03 | 自动获取依赖 | 缺失依赖可自动获取，错误可定位，缓存可复用 | PASS | go-model 在隔离 file 代理测试缺失依赖、禁用下载、自动下载和缓存复用。go-language 验证移除依赖后旧链接失效。 |
| M04 | 代理与私有模块 | GOPROXY 及私有模块设置实际生效 | PASS | go-model 验证私有模块、多个代理及回退、脱敏和隔离缓存。go-ui 保存项目环境并读取生效值。 |
| M05 | Workspace | go.work、use、replace 和 GOWORK 正确生效 | PASS | go-model 验证工作区 use、replace、独立模块和 GOWORK=off。go-tools 显式执行 go work sync。 |
| M06 | Replace 与 Vendor | 导航至实际使用的本地或 Vendor 源码 | PASS | go-language 和 go-model 验证本地替换、工作区替换、Vendor 实际路径与 modules.txt 变化。 |
| M07 | Go Mod Tidy | 可手动执行并刷新工程依赖 | PASS | go-ui 和 go-tools 验证导入、Fmt、Vet 均保留未使用条目，手动 Tidy 后 go.mod 清理并重新解析依赖。 |
| N01 | 标准库源码导航 | 可进入实际工具链对应的标准库源码 | PASS | go-language 真实跳转 fmt、Println、Fprintln、http.Client、Do、Timeout。go-editor 验证只读、后退。 |
| N02 | External Libraries | 左侧统一展示 Go 依赖及实际源码 | PASS | go-language 隔离第三方模块下载和源码访问，验证失效与越界防护。go-ui 验证左树同时显示 Java 和 Go 并打开真实源码。 |
| N03 | Interface 导航 | 隐式实现与接口之间可双向跳转 | PASS | go-language 验证跨包 T 与 *T 双向匹配。go-editor 在候选列表选取实现并后退。 |
| N04 | Struct 嵌入导航 | 正确定位嵌入字段及方法的真实声明 | PASS | go-language 验证多层指针嵌入、提升字段与方法、遮蔽、歧义不误跳。 |
| N05 | Build Constraints | 平台、架构、CGO 和 Tags 正确影响导航 | PASS | go-language 用三种系统、两种架构、CGO、标签验证定位与诊断。go-editor 验证未参与构建文件视觉弱化。 |
| T01 | Go Build 与 Run | 支持多入口构建运行、参数、日志及停止 | PASS | go-tools 验证双 main、同包引用、工作目录、参数、输出、错误、并发及取消。go-ui 和 go-editor 验证运行配置、重跑、行旁入口。 |
| T02 | Go Generate | 正确执行代码生成并自动刷新生成文件 | PASS | go-tools 验证分级生成、生成器缺失及重新解析。go-editor 验证显式行旁执行和生成文件自动出现。 |
| T03 | Go 右侧工具栏 | 工具栏动态识别工程，所有可用操作真实执行 | PASS | go-ui 在 Chromium 和 WebKit 共运行 14 项测试。覆盖显隐、Maven 共存、模块选择、双击及右键操作、历史、日志、取消与重跑。 |

## 验证范围

覆盖单模块、多模块、嵌套、工作区、本地替换、Vendor、第三方库、缺失依赖、语法及 Vet 错误、隐式接口、多层嵌入、三种操作系统约束、Java 混合、多入口、代码生成和非 Go 项目。只在隔离目录运行测试程序和生成器。

## 回归结果

20 项功能验收通过。另有 [Go 桌面流程测试集](go-ui-test-cases.md) 记录了已完成的界面操作、回归断言和 macOS 前台操作限制。使用生产构建执行 `FEATHER_GO_IT=1 FEATHER_GO_INSTALL_IT=1 FEATHER_MAVEN_IT=1 npm run test:e2e`。测试进程使用隔离的 Go 缓存、临时 Maven 仓库和本地 Maven 3.9.9。

| 检查 | 最终结果 |
|---|---|
| 前端单元测试 | 7 个测试文件，共 125 项通过 |
| Rust 单元测试 | 20 项通过 |
| Playwright | 完整回归 204 项通过，补测结构体嵌入导航后合计 206 项通过，0 项失败。18 项原生用例按配置只在 Chromium 组执行并通过，WebKit 组跳过相同用例 |
| 专项分布 | Go 45 项，Java 10 项，Maven 15 项，其余编辑器、文件、Git、设置、多语言和工作区 136 项 |
| 构建与静态检查 | TypeScript、Vite 生产构建、Prettier、Rustfmt、Clippy 全目标零警告、Git 空白检查均通过 |

验收中发现并修复了多包格式化混包、工作区外独立模块、缺失源码校验和、旧版 gopls 诊断、刷新时误报项目关闭等问题。旧版 gopls 0.16.2 和新版 0.23.0 都用真实安装的工具验证错误出现与修复。Java 二进制 JAR 测试首次获取 CFR 时超过了原有 6.5 秒等待时间，已延长该用例的网络等待上限，保留跳转、只读状态和类方法内容断言。

## 实现与复用

- [桌面入口](../src-tauri/src/go/mod.rs)以当前工程 ID 和规范路径关联授权、配置、模型及任务。未授权的目录可以探测工程文件。信任操作由原生对话框确认。编辑器、文件树、设置和工具窗口共用 [GoSession](../src/workspace/go.ts)。
- [SDK](../src-tauri/src/go/sdk.rs)从用户环境和应用目录发现工具，校验 Go 官方发行包。项目环境只传递给子进程。工具始终为宿主平台安装，项目的 GOOS 和 GOARCH 只影响对应构建。凭据不会写入任务日志。
- [工程模型](../src-tauri/src/go/model.rs)由 Go 的环境查询、模块及工作区 JSON 和 `go list` 构造。根据文件所属的最深模块确定执行范围。忽略模块缓存和 Vendor 源码遍历，监测清单、目录和 `vendor/modules.txt`。下载前先检查工作区、本地替换和可用缓存。
- [语言服务](../src-tauri/src/go/lsp.rs)通过标准输入输出连接 gopls，按文件版本同步未保存内容。支持主动拉取诊断和旧版本的发布诊断。相同环境下跨模块复用进程。库节点[按需加载](../src-tauri/src/go/library.rs)，外部位置限制在该工程已解析的源码根之内。
- [工具执行](../src-tauri/src/go/tools.rs)复用从 Maven 提取的[进程管理](../src-tauri/src/job.rs)、脱敏日志、取消和退出状态。程序工作目录与包目录不同时，在包目录构建临时可执行文件，再从指定目录启动。所有参数按 argv 传递。
- 文件格式化走内存。批量格式化在临时目录分包保留文件名及测试后缀，用 `go fmt` 处理副本，再检查原文并以编辑器事务或已有的磁盘冲突保护写回。对未打开的文件保留本轮原文，首次打开时磁盘内容仍相符才建立撤销记录。语法错误保留原始内容。
- 界面沿用编辑器菜单、行号区域、设置、Problems、导航候选与历史。Java 与 Go 共享左侧[外部库](../src/components/ExternalLibraries.tsx)。右侧复用工具窗口、任务列表和日志组件。项目已有的浏览器格式化、Java、Maven、Git 与其他语言支持保留。

## 验收依据

| 证据 | 真实输入和验证结果 |
|---|---|
| [工程和 SDK](../tests/go-model.spec.ts) | 在 macOS arm64 使用 Go 1.26.2，独立下载并校验 1.26.5。另以 1.22.12 复测安装和诊断。验证空缓存、私有模块、代理回退、凭据清理、离线和重新加载。 |
| [语义和源码](../tests/go-language.spec.ts) | 6 项原生测试。包括跨包、跨独立模块、同一工作区、嵌套模块、SDK 源码、软链缓存、依赖变更、连续导航和 UTF-16 位置。针对 Linux、Windows、Darwin 切换目标并核对实际声明。 |
| [工具任务](../tests/go-tools.spec.ts) | 3 项原生测试。实际格式化多个不同包及外部测试包，检查控制台行列、构建产物、完整包执行、进程取消、手动生成、缺少生成器和 Tidy。 |
| [编辑器](../tests/go-editor.spec.ts) | Chromium 和 WebKit 各 9 项。核对嵌入字段、方法提升与遮蔽、构建诊断的连续显示和清除、生成失败后重试及导航、切换平台、重开后授权状态、保存调用次数、开关、语法错误、撤销、嵌套隔离、真实悬停诊断、跳转、关闭文件的首次撤销、运行及生成入口。内置示例通过 `go test ./...`、`go vet ./...`。运行 `go run . -c 25` 得到 77.00 °F 与 298.15 K。 |
| [工具窗口](../tests/go-ui.spec.ts) | 两种引擎各 7 项。实测确认取消和重复点击、go.work 新增修改和删除、混合工程操作、识别首个模块及删除最后一个 Go 文件，检查右侧显隐、Java 混合工作区、左侧只读源码、工作区选项、右键和双击、命令历史、运行参数、停止及重跑。 |
| 进程与失效 | 原生桥连续切换 48 次同环境文件及模块，只有 1 个 gopls 进程。撤销信任能中断正在等待的查询，重新授权可恢复，关闭后进程退出。 |
| 原生构建 | 生产前端、Tauri Apple Silicon 应用打包、临时签名与 `codesign --verify --deep --strict` 通过。用隔离 Nimbus 副本启动应用，系统可见 1352 × 742 窗口。 |

### 后续流程复测

新增 8 个界面测试和 1 个 Rust 测试。双击授权按钮、切换项目时的旧确认、启动阶段检测时机，以及定位编译错误时的问题列表闪空均有对应修复。UI 测试按两个浏览器分别执行，工具链测试按主机执行。具体操作和复现命令见 [流程测试集](go-ui-test-cases.md)。

### 实际界面

下图来自生产前端和真实 Rust 桌面桥。Playwright 仅接管桌面传输、窗口外壳及授权对话框。测试实际读写临时工程、执行工具并检查结果。截图显示同一棵外部库树中的 JDK 和 Go SDK、右侧 Maven 与 Go、行旁运行标记，以及为隐式接口返回的两个实现。

![Nimbus 的 Go 工程与右侧操作](go-panel.png)

![从 Scale 接口选择 Fahrenheit 或 Kelvin](go-implementation.png)

### 范围与限制

- 验证宿主是 Apple Silicon macOS。其他平台通过 Go 的目标构建条件验证，未在 Windows 或 Linux 桌面实际启动 Feather。不同操作系统的 SDK 下载、签名和进程终止仍需相应宿主验证。
- 工程树沿用既有 30,000 项上限。单文件模式与浏览器保留原有功能，完整工程服务需在桌面端打开目录。用户的 SDK、系统 PATH 与全局 Go 配置保持原样。
- 第三方和私有依赖测试使用[独立本地模块代理](../tests/go-proxy.ts)、真实模块压缩包与临时缓存。未连接企业私有代码库。联网测试仅用于获取公开工具和依赖。
- 复现方法见[构建与测试](development.md#go-集成测试)。有关 SDK、设置、导航和保存选项的使用说明见[语言支持](languages.md#go-工程)。
