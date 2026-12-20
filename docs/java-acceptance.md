# Java 专项验收报告

**22 项全部通过，0 项阻塞。** Maven 11 项、外部库 5 项、Lombok 6 项。使用方法见[Java 与 Maven 指南](languages.md#maven-工程)。

先将 `main` 快进到 `ceebe3c`，再创建 `enhance#2`。验收沿用原始编号和标准。

## 调查、复用与实施顺序

1. 原有桌面端通过 Tauri 约束工作区访问。沿用目录选择、路径校验和项目遍历规则，增加轻量 POM 探测、按目录记录的信任状态、进程管理和工具安装。原有 JDK 注册表已经支持发现、添加、切换、语言标准与 `src.zip` 检测，补齐下载、按模块匹配版本和独立的 Maven 运行 JDK。
2. 原有 Java 服务常驻所选 JDK，用 javac 分析内存文本。通用 Worker 提供项目索引，工程没有独立 Java LSP。原有 POM 查找只能利用默认缓存中的简单坐标。保留普通目录的本地解析，可信 Maven 工程改为使用真实的工程模型。
3. 复用 CodeMirror 诊断、侧栏和工具按钮、只读标签、导航历史、设置及中英双语资源。为 Maven 增加右侧工具窗口，为项目树增加通用外部库入口。
4. 在解析结果可用后接入依赖源码、反编译与 Lombok 生成成员定位。用真实 Maven 工程和桌面命令验证，再执行跨浏览器回归。

## 验收记录

只有行为验证通过的项目才记为 PASS。其余状态为 TODO（尚未开始）、IN_PROGRESS（实现或验证中）和 BLOCKED（外部阻塞）。

| ID | 验收项目 | 验收标准 | 状态 | 验证依据 |
| --- | --- | --- | --- | --- |
| M01 | Maven 自动获取 | 无全局 Maven 的机器能够正常导入项目 | PASS | 本机无全局 `mvn`。自动发现 IntelliJ IDEA 自带的 3.9.11，设置页显示版本和路径。另验证空缓存自动安装 3.9.9，使用官方 Wrapper 3.3.2 校验发行包并多次运行。只保留 Wrapper 配置时，也能按指定版本安装。 |
| M02 | Maven 配置管理 | 正确使用实际生效的 settings.xml 及本地仓库 | PASS | 核对 Maven 会话返回的用户和全局配置路径、本地仓库、运行 JDK 及 Profile。`.mvn/maven.config` 中的 `-Pextra` 和 `-o` 均生效。 |
| M03 | Mirror 与私服 | 能按照配置通过镜像及私服获取依赖 | PASS | 带认证的本地镜像按 `*,!central` 提供 BOM、JAR 和源码。验证普通仓库与插件仓库映射、模型不含账号密码、日志脱敏。 |
| M04 | 自动拉取依赖 | 正确解析多模块、父 POM、BOM 和传递依赖 | PASS | 空 `target` 下解析 parent、core、app，跨模块定位到 Core.java。移除直接声明后仍能通过 Tools 找到传递依赖 Text 2。测试专用依赖只在测试源目录可见。 |
| M06 | 自动同步 | 修改 POM 后依赖及源码关联自动更新 | PASS | 外部修改 POM 后，依赖数和独立工程的增删自动反映到工具窗口。验证设置变更检测、移除直接依赖后重新关联源码、在编辑器保存后重算诊断。 |
| M07 | XML 错误标记 | 不存在的依赖在 XML 中标红，修复后自动消失 | PASS | 两种浏览器均验证缺失依赖的标红文本、悬停提示和保存修复后清除。原生测试核对 parent、BOM、插件位置，错误期间其余依赖仍可阅读。 |
| M08 | Maven 侧栏 | Maven 项目自动出现，非 Maven 项目自动隐藏 | PASS | 两种浏览器均验证 Nimbus 切换到 TypeScript 标签时保留侧栏，同一窗口打开纯 TypeScript 项目后隐藏。普通 Java 目录无入口。添加首个 POM 后自动出现，删除最后一个后隐藏。忽略 `node_modules` 中的 POM。 |
| M09 | Maven 工程树 | 展示真实模块、插件、依赖及 Profile | PASS | 核对实际子模块树、依赖版本、插件目标和激活的 Profile。界面展开 `desktop`、编译插件及生命周期。 |
| M10 | Maven Lifecycle | 各生命周期阶段可真实执行及查看日志 | PASS | 在隔离文件仓库实际执行十个要求的阶段，核对主类、测试类、JAR、POM 和站点文件。验证双击、右键及仅运行 core 模块。 |
| M11 | Maven Plugins | 能发现并执行工程实际存在的插件 Goals | PASS | 从实际插件描述符发现 `compile` 和 `help`，双击运行编译插件的 `help`，输出包含 `compiler:compile`。 |
| M12 | Maven 快捷操作 | 支持常用操作、自定义命令和取消执行 | PASS | 界面执行 clean、自定义参数、下载源码和停止。命令测试覆盖 clean package、clean install、-DskipTests、非法阶段失败、实时日志及取消后重跑。 |
| E01 | JDK 管理 | 复用现有能力并补齐必要缺失项 | PASS | 实际下载并校验 Temurin 17.0.21.1，发现 src.zip 和语言标准。项目自动选择 JDK 17，Maven 使用 JDK 21，切换后 String 源码随之变化。 |
| E02 | External Libraries | 能浏览 JDK 及第三方依赖的包和类 | PASS | 从 JRT 展开 java.util 找到 HashMap.class，打开依赖中的 Tools.class 和 Getter.class。普通 Java 目录也能展开本地 JAR。 |
| E03 | JDK 源码跳转 | 能定位到匹配 JDK 版本的具体声明 | PASS | 定位 String、HashMap、ArrayList、ConcurrentHashMap、Optional、CompletableFuture，另核对 Integer.MAX_VALUE 和 String.valueOf 的四种参数签名。 |
| E04 | 第三方源码跳转 | 能自动获取并定位到实际依赖版本的源码 | PASS | core 和 app 分别读到 Text 1、2 的源文件。源码缓存时间戳保持不变，从 Getter 继续跳转到 AccessLevel。 |
| E05 | 反编译 | 缺少源码时仍然能够阅读实际 Class | PASS | 实测 CFR 还原 Binary.greet，后补的同版本源码 JAR 优先于反编译结果。两种浏览器均从本地 Class 打开标有反编译的只读页，再跳到 String.trim。 |
| L01 | Lombok 注解定义 | 点击注解进入 Lombok 依赖源码 | PASS | Lombok 1.18.30 的 Data、Getter、Setter、Builder 均定位到该依赖源码中的相应注解声明。 |
| L02 | 显式 Getter / Setter | 点击生成方法回到对应显式注解 | PASS | 字段级 name 和类级 contact 的访问器均回到对应注解，并返回准确的字段区间。 |
| L03 | 隐式 Getter / Setter | 点击生成方法回到 @Data | PASS | primitive boolean 的 isActive 和 setActive 均回到类上的 @Data。再次点击 Data 打开库源码。 |
| L04 | Builder 入口 | 点击 builder() 和 build() 回到 @Builder | PASS | 类、构造器、静态工厂方法三种声明上，builder 和 build 均导航到各自的 @Builder。 |
| L05 | Builder 属性 | 链式调用能够定位对应注解及字段 | PASS | name、age、value、amount 均返回真实字段或形参位置。两种浏览器通过「定位到 name」进入字段。 |
| L06 | 手写方法优先 | 手写方法和禁用生成规则正确生效 | PASS | 手写 getCustom 直接进入声明。Getter 和 Setter 的 NONE 以及 final 字段的非法调用均有诊断且无错误跳转。显式访问器覆盖 @Data。 |

## 核心实现

- [Maven 原生服务](../src-tauri/src/maven/mod.rs)根据可信目录选择 Wrapper、指定安装、本机安装或私有下载。导入时把[模型读取器](../src-tauri/src/maven/FeatherModel.java)编译到私有缓存，通过 Maven 的 `afterProjectsRead` 读取有效模型。仓库、镜像、认证、代理、依赖版本及源码由 Maven 和 Resolver 处理。读取完成后在生命周期调度前终止导入，另用无效阶段防止扩展未加载时触发默认目标。
- [工作区会话](../src/workspace/maven.ts)合并 600 毫秒内的保存。窗口可见时，普通目录每 5 秒检查是否新增 POM，识别到工程后每 3 秒检查一次。信任前只检测文件和工具，信任后自动同步。每个工作区同时只运行一个任务。同步后清理旧的库标签和导航缓存，重新分析当前文件。无效 XML 使用 Maven 报告的文件和坐标，其余诊断使用模型中的声明位置。
- [右侧工具窗口](../src/components/MavenPanel.tsx)使用真实工程树和插件描述符。自定义参数按引号拆分为独立参数。显式任务支持停止进程组，日志最多保留 2,000 行。导入原始输出留在原生端。任务输出过滤 URL、敏感字段与设置中可识别的认证值。没有将 settings 内容或任务日志接入 AI 上下文。
- [类路径适配](../src-tauri/src/libraries.rs)按所属模块、依赖作用域和生产或测试源码目录向 Java 服务提供输入。[外部库](../src-tauri/src/FeatherLibraries.java)从当前 JDK 的模块镜像和已解析的 JAR 读取包与类，优先关联真实源码。缺源码时对实际 Class 使用 CFR。模块、JDK 和库组合不同的只读文件互相隔离。
- [Java 服务](../src-tauri/src/FeatherJava.java)根据 javac 的类型、声明及参数擦除签名选择重载。[Lombok 适配](../src-tauri/src/FeatherLombok.java)在已信任且含相应依赖的模块中单独加载那个版本的 Lombok 处理器，从生成节点追溯注解，通过赋值或返回表达式关联字段或形参。UI 只消费位置、只读文本和诊断，其他本地客户端也可以复用原生查询。

## 验证方法

环境为 Apple 芯片的 macOS，Maven 3.9.9 和 3.9.11，Apache Maven Wrapper 3.3.2，OpenJDK 21.0.11、Corretto 17.0.19、Temurin 17.0.21.1，Lombok 1.18.30 和 1.18.42，CFR 0.152。Java 辅助程序也已用 `javac --release 11` 编译检查。

[内置 Nimbus 示例](../examples/nimbus/maven-lombok/MAVEN.md)使用 Lombok 1.18.42。通过右侧 Maven 窗口导入后，从 `getCelsius()` 跳到字段的 `@Getter`，再跳到只读的 `Getter.java`。点击「运行示例测试」后，[构建日志](maven-lombok.png)显示 3 个 JUnit 测试全部通过。

[集成用例](../tests/maven.spec.ts)通过[桌面测试适配器](../src-tauri/examples/desktop_bridge.rs)运行生产代码中的文件操作、JDK、Maven 和 Java 查询。Playwright 使用实际生产前端。窗口、选目录和系统确认框由适配器代接，信任拒绝、保存及撤销另有原生测试。下载和构建均使用真实工具。测试包括单模块、多模块、多个独立工程、Wrapper、父 POM 与 BOM、认证镜像、无法解析的依赖、Lombok 和无 Maven 的普通目录。

[隔离测试工程](../tests/mavenFixture.ts)每次都有独立目录、配置及本地仓库。只在回环地址启动带随机凭据的 HTTP 仓库，用 `javac` 和 `jar` 创建依赖。空缓存测试验证自动下载。全量复测使用从先前测试取得的 Maven 和预热的公共制品，私服依赖仍由用例重新编译并通过认证下载。

生命周期用例把默认目标设为 `deploy`，确认导入没有生成 `target` 或发布目录。随后显式执行以下阶段，发布地址由用例生成并断言协议为 `file:`，只写入临时目录。另行执行 `site` 和编译插件的 `help`。未向任何远程仓库发布。

```text
clean validate compile test-compile test package verify install deploy -DaltDeploymentRepository=local::file:///…/published
site
org.apache.maven.plugins:maven-compiler-plugin:3.13.0:help
```

按[构建说明](development.md#java-和-maven-集成测试)准备依赖、浏览器和 JDK 后，可从仓库根目录复测。默认端到端测试关闭需要下载的用例，以下命令显式开启。

```sh
npm test
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
cargo build --manifest-path src-tauri/Cargo.toml
FEATHER_MAVEN_IT=1 npm run test:e2e
```

## 验证结果与边界

- 全量 Playwright 回归共 166 条，161 条通过，0 条失败，耗时约 4 分钟。5 条纯原生用例仅在 Chromium 测试组运行一次，在 WebKit 测试组跳过重复执行。普通目录、内置示例、Maven 工具窗口及本地 JAR 反编译均在两种浏览器验证。
- Vitest 通过 125 条，Rust 通过 19 条，仓库原有的 PR 脚本测试通过 5 条。TypeScript、Vite 生产构建、Rust 桌面端开发构建、Clippy、rustfmt 与改动文件的 Prettier 检查均通过。Vite 仍提示现有 `web-tree-sitter` 依赖中使用了 `eval`。
- 在测试进程中限制读取 IntelliJ IDEA 自带的 Maven，使用空的 Feather 缓存。Chromium 和 WebKit 均验证设置页及工具窗口只显示「未找到 Maven」，未把备用下载版本显示为检测结果。
- 修复了桌面异步测试暴露的 Git 状态刷新问题。提交完成后，在新状态到达前禁用修订选项，避免带出旧提交说明。两个浏览器各连续复测 3 次通过。
- 一次全量运行中 Wrapper 没有返回 Maven 安装路径，未能稳定复现。使用新目录单独启动并重跑集成用例均通过。只对 Wrapper 明确报告的下载失败重试一次，校验失败或实际构建不自动重跑。

本次没有需要用户处理的外部阻塞。以下是适用条件和未验证范围。

- 在 macOS 上验证了 Maven 3.9.9 和 3.9.11。未验证 Maven 4、其他操作系统或每个 Lombok 与 JDK 的版本组合。模型读取器使用所选 Maven 的 API，Lombok 依赖其对应版本的 javac 支持。系统原生弹窗的点击流程未做整机自动化。
- 首次取得 Maven、JDK、CFR 或未缓存依赖需要相应下载源可达。CFR 不可用时仍可从二进制读取声明，无法还原方法体。项目扫描沿用最多 30,000 项的限制。
- 运行 Wrapper、Maven 扩展、插件和 Lombok 可能执行项目代码。仅对信任的目录启用。日志过滤覆盖测试验证的格式，无法保证任意插件自行输出、拆分或编码后的敏感数据都可识别。私服验证使用临时账号，没有使用企业真实凭据。
