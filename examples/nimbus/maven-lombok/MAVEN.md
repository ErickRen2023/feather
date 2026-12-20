# Maven 和 Lombok 体验

在 Feather 桌面版右侧点击 **Maven**。第一次打开时，先核对检测到的 `maven-lombok/pom.xml`，再选择「信任并导入 Maven 工程」。首次导入需要联网下载缺少的依赖和源码。

## 从调用跳到注解

在 Maven 窗口打开 [LombokDemo.java](src/main/java/nimbus/LombokDemo.java)。按住 ⌘ 或 Ctrl 点击下面的方法名，也可以把光标移到方法名上按 F12。

| 点击的方法 | 在 [WeatherReading.java](src/main/java/nimbus/WeatherReading.java) 中的目标 |
| --- | --- |
| `builder()`、`build()` | 类上的 `@Builder` |
| `celsius(21.5)` | 先定位到 `@Builder`，再点击「定位到 celsius」进入字段 |
| `setCelsius(22.0)`、`getCelsius()` | 字段上的 `@Setter`、`@Getter` |
| `isRaining()` | 类上的 `@Data` |
| `getCity()` | 手写的 `getCity` 方法 |

再次点击注解名可以阅读 Lombok 对应版本的源码。试试点击 `getCity()` 里的 `trim()`，查看 JDK 的 String 源码。

## 运行测试

导入成功后，点击 Maven 窗口中的「运行示例测试」，或在「生命周期」中双击 `test`。Maven 会运行 [WeatherReadingTest.java](src/test/java/nimbus/WeatherReadingTest.java) 中的 3 个 JUnit 测试。日志应包含 `Tests run: 3, Failures: 0, Errors: 0` 和 `BUILD SUCCESS`。

独立运行时，在本目录用 JDK 11 或更高版本执行 `mvn test`。
