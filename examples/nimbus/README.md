# Nimbus

Feather 内置的多语言天气应用示例。桌面版将示例保存在应用数据目录的 `nimbus` 文件夹中。前端假定已有 `/api/weather` 接口，不包含后端服务。

## 浏览代码

- 在 [main.ts](src/main.ts) 中按住 ⌘ 或 Ctrl 点击 `getForecast`，跳到函数实现。
- 在 [forecast.ts](src/services/forecast.ts) 中输入 `data.` 查看天气报告的属性。
- 在 [analyze.py](tools/analyze.py) 中重按 `to_celsius`，查看另一个 Python 文件。
- 在 [format.ts](src/utils/format.ts) 的 `toCelsius` 定义处按 Shift + F12 查看调用。点选一行即可跳转，点击「在引用栏展示」可保留列表。

## Maven 和 Lombok

桌面版会自动识别 [maven-lombok](maven-lombok/MAVEN.md)。展开右侧 **Maven**，核对目录并信任导入。打开 `LombokDemo.java`，按住 ⌘ 或 Ctrl 点击 `builder()`、`getCelsius()` 和 `isRaining()`。点击「运行示例测试」即可执行 3 个 JUnit 测试。

## Go 温度换算

桌面版打开右侧 **Go**，确认目录后导入 `go-weather/go.mod`。在 [main.go](go-weather/main.go) 中点击 `main` 旁的运行按钮。默认将 20 °C 换算为 68 °F 和 293.15 K，在运行配置的程序参数里输入 `-c 25` 可以更换温度。

- 按住 ⌘ 或 Ctrl 点击 `report.Name`，查看嵌入字段的声明。
- 在 [temperature.go](go-weather/temperature.go) 中右键点击 `Scale`，选择「转到实现」查看两种温标。
- 在右侧 Go 命令输入框中执行 `test ./...`，运行 [冰点换算测试](go-weather/temperature_test.go)。示例只使用 Go 标准库。

## 一年的天气

打开 [WeatherYear.java](tools/WeatherYear.java)，滚动到文件中间。编辑器顶部会依次显示外层类、季度和月份。点击吸顶行可以回到对应声明。

### 观测数据

一年共 365 天，每天在 06:00 和 18:00 各记录一次。以下是示例使用的字段。

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `celsius` | °C | 测量时的气温 |
| `humidity` | % | 相对湿度 |
| `rainMm` | mm | 过去 12 小时的降水量 |

> 数据由程序模拟生成，仅用于演示。

### 运行示例

把文件保存到本地项目的 `tools` 目录，在项目根目录运行以下命令。

```sh
javac tools/WeatherYear.java
java tools.WeatherYear
```

程序会汇总每月的平均气温、最低和最高气温、湿度、总降雨量，并列出全年最冷、最热和降雨最多的时段。

## 试试 Markdown

1. 点击面包屑右侧的按钮，切换到仅编辑、编辑和预览或仅预览。
2. 修改上面的表格，右侧预览会随之更新。
3. 在预览区滚动，观察编辑区如何跟随。点击链条图标即可独立滚动两侧。

## 打开自己的项目

点击左上角的 **nimbus**，选择「打开项目」。在桌面版的示例或本地项目中，右键点击代码并选择「复制绝对位置」，即可将包含行号的文件路径粘贴到对话中。
