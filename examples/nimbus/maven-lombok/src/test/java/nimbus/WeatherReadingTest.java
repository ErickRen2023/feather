package nimbus;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class WeatherReadingTest {
    @Test
    void builderUsesTheHandwrittenCityGetter() {
        WeatherReading reading = WeatherReading.builder().city(" Shanghai ").build();
        assertEquals("Shanghai", reading.getCity());
    }

    @Test
    void explicitAccessorsUpdateTemperature() {
        WeatherReading reading = WeatherReading.builder().celsius(21.5).build();
        reading.setCelsius(22.0);
        assertEquals(22.0, reading.getCelsius());
    }

    @Test
    void dataGeneratesBooleanAccessors() {
        WeatherReading reading = WeatherReading.builder().raining(true).build();
        assertTrue(reading.isRaining());
        reading.setRaining(false);
        assertFalse(reading.isRaining());
    }
}
