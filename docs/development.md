# 构建与测试

[← Feather](../README.md)

桌面端采用 Tauri 2、Rust 和系统 WebView。界面使用 React、TypeScript 和 CodeMirror 6，项目索引在本机 Web Worker 中运行。字体、语法和 TypeScript 标准库随应用提供，Java 编译器由本机 JDK 提供。

## 扩展语言支持

[工程阅读开发与复测](reading/development.md)说明如何注册语言、复用桌面协议、隔离外部文件、添加真实样例及按需启用集成测试。对照[改造前矩阵](reading/baseline.md)、[当前矩阵](reading/matrix.md)及[性能记录](reading/performance.md)评估行为变化。

[全文搜索与磁盘同步](reading/search-sync.md)记录独立扫描、结果分页、文件监听、冲突处理、语言服务失效规则和基准测试的复现步骤。改动文件访问或保存逻辑时，请同时运行 `tests/disk.test.ts` 和 `tests/reliability.spec.ts`。

## 从源码构建

准备 Node.js 22.12 或更高版本、npm、稳定版 Rust 和相应平台的 Tauri 2 系统依赖。在仓库根目录运行以下命令。

```sh
npm ci
npm run desktop
```

单独运行 Web 开发服务用 `npm run dev`，默认端口为 1420。桌面开发模式会自行启动该服务。构建当前平台的包用 `npm run package`。macOS 只需要应用包时运行 `npm run package -- --bundles app`，输出到 `src-tauri/target/release/bundle/macos/`。

## 自测

```sh
npm test
npm run build
npx playwright install chromium webkit
npm run test:e2e
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

端到端测试使用生产构建，在 Chromium 和 WebKit 中运行。桌面端集成测试通过 [Rust 测试适配器](../src-tauri/examples/desktop_bridge.rs) 访问临时项目。完整测试需要 Git、Cargo、本机 JDK 11+ 和 Python 3.8+。Python 需包含 `venv` 和 `ensurepip`。

- Java 用例覆盖未保存内容的类型检查、JDK 切换、语言标准、源码跳转和只读保护。
- Git 用例在临时仓库中验证暂存、自动提交、修订、历史、分支切换和冲突处理。
- 编辑器用例覆盖补全、导航、分屏、引用、插件、快捷键、书签、自动保存、搜索和小窗口布局。Chromium 验证浏览器文件系统的保存冲突，WebKit 验证文件导入和下载。

## Python 集成测试

先运行 `npm run build`，再运行 `npx playwright test tests/python.spec.ts`。测试通过桌面桥接在带空格的临时目录创建 `.venv`，离线安装现场生成的 wheel，验证补全、刷新依赖、运行、子进程路径和环境失效。另有用例复用 `python3 -m venv --without-pip` 创建的环境，验证手动启用 pip、子项目环境和父进程环境隔离。测试无需下载依赖。可用 `FEATHER_PYTHON` 指定其他 Python 3.8+ 可执行文件。将 `FEATHER_PYTEST` 设为已安装 pytest 和 packaging 的另一个解释器的绝对路径后，还会测试切换环境、真实第三方成员补全和 pytest 运行。解释器信任对话框由测试适配器处理，拒绝和过期授权通过 Rust 单测覆盖。

## Go 集成测试

先运行 `npm run build`。将 Go、gopls 和 goimports 加入测试进程的 PATH 后运行以下命令。

```sh
FEATHER_GO_IT=1 npx playwright test 'tests/go-.*spec.ts'
FEATHER_GO_IT=1 FEATHER_GO_INSTALL_IT=1 npx playwright test tests/go-model.spec.ts --project=chromium
```

第一条在临时目录使用真实工作区、进程和本地模块代理。第二条额外联网下载 SDK 并安装工具。可用 `FEATHER_GO_INSTALL_VERSION` 指定版本。详情见[验收记录](go-acceptance.md)。

要记录界面操作，可将 `FEATHER_GO_EVIDENCE` 设为临时目录的绝对路径。默认无头执行，按引擎保存各步骤的截图。详见 [Go 流程测试集](go-ui-test-cases.md)。

## Java 和 Maven 集成测试

使用 JDK 21、Git、Cargo、curl、tar 和 unzip。在构建前端后运行以下命令。

```sh
FEATHER_MAVEN_IT=1 npm run test:e2e -- tests/maven.spec.ts
```

测试会下载真实 Apache Maven、Wrapper、插件、Lombok 和 CFR。每个用例有独立的项目、配置和本地仓库。私服用例只在回环地址临时监听，测试凭据按次生成。可使用 `FEATHER_TEST_MAVEN_HOME` 指定现有 Maven，也可用 `FEATHER_TEST_SEED` 指向隔离的预热测试仓库副本减少下载。默认测试不需要 Maven。原生集成用例只运行一次，工具窗口和普通目录在两个浏览器上分别验证。详见[验收报告](java-acceptance.md)。

## 添加界面语言

前端和 Rust 共用 [src/i18n.json](../src/i18n.json)。在 `locales` 添加语言标签和该语言的自称，然后在 `messages` 的每条消息下补齐相同标签的译文。语言选择器会自动列出新语言。保留 `{line}` 等命名占位符，按目标语言的语序排列。

在渲染或执行操作时调用 `tr`。缓存、快捷键绑定、索引和磁盘设置使用稳定的标识符。前端通过 `set_language` 同步桌面菜单及后续的 Java 诊断。运行 `npm test` 检查译文、占位符和原生消息键，运行 `npm run build && npm run test:e2e -- tests/i18n.spec.ts` 检查界面切换与保存。

## PR 的 macOS 测试包

仓库的默认分支包含两个工作流和 `.github/scripts` 后，启用 GitHub Actions 即可使用。需要允许工作流使用 macOS 运行器、所列 Actions 和写入 PR 评论的权限。使用仓库自带的 `GITHUB_TOKEN`，无需配置个人令牌或 Apple 签名证书。

- [构建工作流](../.github/workflows/pr-macos.yml)在 PR 打开、重新打开和源分支推送新提交时运行，草稿 PR 也会构建。它检出 PR 源提交，运行单元测试，用 Tauri 构建兼容 Apple 芯片和 Intel 的通用应用。同一个 PR 连续推送时会取消过时的任务。修改标题、描述和评论不会触发编译。存在合并冲突时 GitHub 会暂停 `pull_request` 构建，外部贡献者的首次运行可能需要维护者批准。详见 [GitHub 的 PR 事件说明](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request)。
- [评论工作流](../.github/workflows/pr-macos-comment.yml)通过 [workflow_run](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run) 接收构建状态。它只运行默认分支上的脚本，根据 GitHub 元数据核对 PR、分支和提交。机器人会更新同一条评论，成功后显示下载链接、提交号和过期时间，失败时显示构建记录。构建任务仅有仓库读取权限，评论任务不会下载或执行 PR 的程序。
- 登录有仓库读取权限的 GitHub 账号，点击 PR 评论或构建摘要里的链接即可下载 ZIP。默认保留 14 天，实际期限以仓库设置和评论为准。过期后可在 Actions 重新运行该次构建。[制品上传步骤](https://github.com/actions/upload-artifact#usage)直接保存现有 ZIP，解压一次即可得到 `Feather.app`。测试版使用临时签名，未做 Apple 公证，仅运行可信来源的测试包。

在本机复现[通用版构建](https://v2.tauri.app/reference/cli/#build)可使用下面的命令。需要 macOS、Xcode 命令行工具、Node.js 24 和 Rust stable。打包脚本会解压并检查两种架构、主程序与终端启动脚本的可执行权限、`feather --help` 和签名，输出到 `release/Feather-macOS-universal.zip`。

```sh
rustup target add --toolchain stable aarch64-apple-darwin x86_64-apple-darwin
npm ci
npm test
node --test .github/scripts/pr-comment.test.cjs
npm run package:macos
```

[终端命令](guide.md#从终端打开文件或目录)由 `src-tauri/tauri.macos.conf.json` 将 `src-tauri/cli/feather` 打包到 `Contents/Resources/feather-cli/feather`。应用启动时不注册命令。只有用户选择「Feather → 注册或修复 feather 命令…」并确认后，才会更新链接及必要的 Shell 配置。开发二进制和 macOS 随机隔离路径不允许注册。运行 `cargo test --manifest-path src-tauri/Cargo.toml cli::tests` 可在临时用户目录中验证取消、重复注册、应用移动后的手动修复、同名保护、配置文件和参数传递。测试只替换启动脚本对 `/usr/bin/open` 的调用。
