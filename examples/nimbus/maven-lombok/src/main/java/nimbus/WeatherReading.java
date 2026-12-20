package nimbus;

import lombok.Builder;
import lombok.Data;
import lombok.Getter;
import lombok.Setter;

@Data
@Builder
public class WeatherReading {
    private final String city;
    private boolean raining;

    @Getter
    @Setter
    private double celsius;

    public String getCity() {
        return city.trim();
    }
}
