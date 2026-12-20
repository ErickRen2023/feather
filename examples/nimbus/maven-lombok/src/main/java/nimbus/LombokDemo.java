package nimbus;

// 导入 Maven 后，按住 ⌘ 或 Ctrl 点击方法名，查看生成它的注解。
public class LombokDemo {
    public static void main(String[] args) {
        WeatherReading reading = WeatherReading.builder()
                .city(" Shanghai ")
                .celsius(21.5)
                .raining(true)
                .build();

        // 显式访问器分别定位到 @Setter 和 @Getter。
        reading.setCelsius(22.0);
        double degrees = reading.getCelsius();

        // 布尔访问器来自 @Data，getCity 则是手写方法。
        String sky = reading.isRaining() ? "Rain" : "Clear";
        System.out.println(reading.getCity() + " · " + degrees + " °C · " + sky);
    }
}
