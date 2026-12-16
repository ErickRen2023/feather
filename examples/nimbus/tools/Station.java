public class Station {
    private final String name;

    public Station(String name) {
        this.name = name;
    }

    public String describe(double temperature) {
        return name + ": " + temperature + " °C";
    }

    public static void main(String[] args) {
        Station station = new Station("Shanghai");
        System.out.println(station.describe(22.5));
    }
}
