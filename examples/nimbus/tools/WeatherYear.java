package tools;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.Month;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Nimbus field notebook. The observations below are synthetic, with two
 * readings per day. Each quarter has a class and each month has a method,
 * so you can follow the current season and month in the sticky headers.
 *
 * From the project root, run:
 *   javac tools/WeatherYear.java
 *   java tools.WeatherYear
 */
public final class WeatherYear {
    private static final int YEAR = 2025;
    private final List<Reading> readings = new ArrayList<>();

    private static final class Reading {
        final LocalDateTime time;
        final double celsius;
        final int humidity;
        final double rainMm;

        Reading(LocalDateTime time, double celsius, int humidity, double rainMm) {
            this.time = time;
            this.celsius = celsius;
            this.humidity = humidity;
            this.rainMm = rainMm;
        }

        boolean isFreezing() {
            return celsius <= 0;
        }

        boolean isMuggy() {
            return celsius >= 25 && humidity >= 80;
        }

        @Override
        public String toString() {
            return String.format(Locale.ROOT, "%s   %5.1f C   %3d%%   %4.1f mm",
                    time, celsius, humidity, rainMm);
        }
    }

    private void observe(int month, int day, int hour, double celsius, int humidity, double rainMm) {
        LocalDateTime time = LocalDateTime.of(YEAR, month, day, hour, 0);
        if (humidity < 0 || humidity > 100 || rainMm < 0) {
            throw new IllegalArgumentException("Invalid observation at " + time);
        }
        if (!readings.isEmpty()) {
            Reading last = readings.get(readings.size() - 1);
            if (!time.equals(last.time.plusHours(12))) {
                throw new IllegalStateException("Unexpected interval after " + last.time);
            }
        }
        readings.add(new Reading(time, celsius, humidity, rainMm));
    }

    private static final class Summary {
        private int count;
        private int freezing;
        private int muggy;
        private double totalCelsius;
        private double rainMm;
        private int totalHumidity;
        private Reading coldest;
        private Reading warmest;
        private Reading wettest;

        void include(Reading reading) {
            count++;
            totalCelsius += reading.celsius;
            totalHumidity += reading.humidity;
            rainMm += reading.rainMm;
            if (reading.isFreezing()) {
                freezing++;
            }
            if (reading.isMuggy()) {
                muggy++;
            }
            if (coldest == null || reading.celsius < coldest.celsius) {
                coldest = reading;
            }
            if (warmest == null || reading.celsius > warmest.celsius) {
                warmest = reading;
            }
            if (wettest == null || reading.rainMm > wettest.rainMm) {
                wettest = reading;
            }
        }

        void printRow(String label) {
            if (count == 0) {
                return;
            }
            System.out.printf(Locale.ROOT,
                    "%-10s %6d %7.1f %7.1f %7.1f %6.1f%% %7.1f %6d %6d%n",
                    label, count, totalCelsius / count, coldest.celsius, warmest.celsius,
                    (double) totalHumidity / count, rainMm, freezing, muggy);
        }

        void printExtremes() {
            System.out.println("Coldest reading   " + coldest);
            System.out.println("Warmest reading   " + warmest);
            System.out.println("Most rain in 12h  " + wettest);
        }
    }

    private void printReport() {
        Summary annual = new Summary();
        Summary[] monthly = new Summary[12];
        for (int i = 0; i < monthly.length; i++) {
            monthly[i] = new Summary();
        }
        for (Reading reading : readings) {
            annual.include(reading);
            monthly[reading.time.getMonthValue() - 1].include(reading);
        }

        System.out.println("Nimbus / " + YEAR + " / half-day observations");
        System.out.println("Month       Count    Mean     Min     Max     RH    Rain   Cold  Muggy");
        for (Month month : Month.values()) {
            monthly[month.ordinal()].printRow(month.name());
        }
        annual.printRow("Full year");
        System.out.println();
        annual.printExtremes();
    }

    private void load() {
        new FirstQuarter().collect();
        new SecondQuarter().collect();
        new ThirdQuarter().collect();
        new FourthQuarter().collect();
        int days = LocalDate.of(YEAR, 1, 1).lengthOfYear();
        if (readings.size() != days * 2) {
            throw new IllegalStateException("Missing observations");
        }
    }

    public static void main(String[] args) {
        WeatherYear year = new WeatherYear();
        year.load();
        year.printReport();
    }

    private final class FirstQuarter {
        void collect() {
            january();
            february();
            march();
        }

        // Month, day, local hour, temperature (C), relative humidity (%), rainfall (mm).
        private void january() {
            observe(1, 1, 6, -4.3, 80, 0.0);
            observe(1, 1, 18, 3.6, 57, 0.0);
            observe(1, 2, 6, 2.3, 88, 0.0);
            observe(1, 2, 18, 6.6, 83, 17.0);
            observe(1, 3, 6, 1.9, 83, 0.0);
            observe(1, 3, 18, 8.9, 60, 0.0);
            observe(1, 4, 6, 1.3, 80, 0.2);
            observe(1, 4, 18, 10.6, 75, 5.9);
            observe(1, 5, 6, 2.4, 79, 0.0);
            observe(1, 5, 18, 7.5, 62, 0.0);
            observe(1, 6, 6, -2.8, 67, 0.0);
            observe(1, 6, 18, 3.7, 48, 0.0);
            observe(1, 7, 6, -1.7, 92, 4.3);
            observe(1, 7, 18, 8.1, 53, 0.0);
            observe(1, 8, 6, -0.9, 77, 0.0);
            observe(1, 8, 18, 5.8, 72, 0.0);
            observe(1, 9, 6, -0.7, 84, 0.0);
            observe(1, 9, 18, 5.4, 51, 0.0);
            observe(1, 10, 6, -2.4, 76, 0.0);
            observe(1, 10, 18, 4.4, 74, 0.0);
            observe(1, 11, 6, -0.8, 83, 0.0);
            observe(1, 11, 18, 6.2, 57, 0.0);
            observe(1, 12, 6, -0.7, 82, 0.0);
            observe(1, 12, 18, 6.1, 50, 0.0);
            observe(1, 13, 6, -2.1, 88, 0.0);
            observe(1, 13, 18, 3.6, 59, 0.0);
            observe(1, 14, 6, -2.2, 84, 0.0);
            observe(1, 14, 18, 4.9, 54, 0.0);
            observe(1, 15, 6, -3.9, 72, 0.0);
            observe(1, 15, 18, 4.5, 68, 0.0);
            observe(1, 16, 6, -1.9, 70, 0.0);
            observe(1, 16, 18, 5.4, 58, 0.0);
            observe(1, 17, 6, -3.4, 75, 0.0);
            observe(1, 17, 18, 4.8, 57, 0.0);
            observe(1, 18, 6, 1.0, 85, 0.0);
            observe(1, 18, 18, 5.5, 65, 0.0);
            observe(1, 19, 6, -1.3, 96, 4.4);
            observe(1, 19, 18, 4.1, 63, 0.0);
            observe(1, 20, 6, -2.5, 84, 0.0);
            observe(1, 20, 18, 5.1, 67, 0.0);
            observe(1, 21, 6, -0.3, 76, 0.0);
            observe(1, 21, 18, 4.0, 70, 0.0);
            observe(1, 22, 6, -1.1, 63, 0.0);
            observe(1, 22, 18, 5.0, 71, 0.0);
            observe(1, 23, 6, -1.2, 69, 0.0);
            observe(1, 23, 18, 6.3, 57, 0.0);
            observe(1, 24, 6, 2.6, 78, 0.0);
            observe(1, 24, 18, 8.9, 74, 4.1);
            observe(1, 25, 6, -2.0, 72, 0.0);
            observe(1, 25, 18, 3.9, 66, 6.3);
            observe(1, 26, 6, 0.2, 79, 0.0);
            observe(1, 26, 18, 6.9, 55, 0.0);
            observe(1, 27, 6, -3.0, 64, 0.0);
            observe(1, 27, 18, 3.7, 55, 0.0);
            observe(1, 28, 6, -3.7, 83, 0.0);
            observe(1, 28, 18, 5.4, 78, 0.1);
            observe(1, 29, 6, -0.2, 86, 0.0);
            observe(1, 29, 18, 5.3, 56, 0.0);
            observe(1, 30, 6, -4.6, 74, 0.0);
            observe(1, 30, 18, 3.6, 67, 0.7);
            observe(1, 31, 6, -4.3, 81, 0.0);
            observe(1, 31, 18, 3.3, 52, 0.0);
        }

        // Month, day, local hour, temperature (C), relative humidity (%), rainfall (mm).
        private void february() {
            observe(2, 1, 6, -4.8, 82, 0.0);
            observe(2, 1, 18, 4.5, 73, 0.0);
            observe(2, 2, 6, -4.4, 63, 0.0);
            observe(2, 2, 18, 3.1, 67, 0.0);
            observe(2, 3, 6, -2.7, 69, 0.0);
            observe(2, 3, 18, 3.6, 59, 0.0);
            observe(2, 4, 6, -1.7, 85, 0.0);
            observe(2, 4, 18, 3.4, 51, 0.0);
            observe(2, 5, 6, -3.2, 76, 0.0);
            observe(2, 5, 18, 2.5, 54, 0.0);
            observe(2, 6, 6, -1.0, 80, 0.0);
            observe(2, 6, 18, 4.8, 53, 0.0);
            observe(2, 7, 6, -1.6, 73, 0.0);
            observe(2, 7, 18, 5.6, 71, 0.0);
            observe(2, 8, 6, 1.8, 87, 0.0);
            observe(2, 8, 18, 9.2, 51, 0.0);
            observe(2, 9, 6, 1.6, 68, 0.0);
            observe(2, 9, 18, 7.4, 63, 0.0);
            observe(2, 10, 6, 1.9, 83, 4.6);
            observe(2, 10, 18, 7.6, 62, 0.0);
            observe(2, 11, 6, 3.7, 68, 0.0);
            observe(2, 11, 18, 9.7, 70, 11.0);
            observe(2, 12, 6, 2.4, 64, 0.0);
            observe(2, 12, 18, 7.0, 70, 0.0);
            observe(2, 13, 6, 2.2, 66, 0.0);
            observe(2, 13, 18, 8.4, 69, 0.0);
            observe(2, 14, 6, 1.7, 95, 9.8);
            observe(2, 14, 18, 7.8, 51, 0.0);
            observe(2, 15, 6, -1.6, 87, 0.0);
            observe(2, 15, 18, 4.7, 62, 10.4);
            observe(2, 16, 6, 0.5, 70, 0.0);
            observe(2, 16, 18, 7.9, 59, 0.0);
            observe(2, 17, 6, 1.5, 89, 0.0);
            observe(2, 17, 18, 6.9, 59, 0.0);
            observe(2, 18, 6, -3.1, 66, 0.0);
            observe(2, 18, 18, 4.8, 54, 0.0);
            observe(2, 19, 6, -2.8, 89, 0.5);
            observe(2, 19, 18, 3.6, 72, 16.0);
            observe(2, 20, 6, -2.5, 75, 0.0);
            observe(2, 20, 18, 3.5, 67, 0.0);
            observe(2, 21, 6, 0.4, 87, 0.0);
            observe(2, 21, 18, 4.9, 64, 0.0);
            observe(2, 22, 6, -2.7, 67, 0.0);
            observe(2, 22, 18, 5.3, 71, 0.0);
            observe(2, 23, 6, -0.2, 81, 0.0);
            observe(2, 23, 18, 8.3, 58, 0.0);
            observe(2, 24, 6, -3.7, 77, 0.6);
            observe(2, 24, 18, 5.4, 72, 0.0);
            observe(2, 25, 6, 1.3, 80, 7.2);
            observe(2, 25, 18, 8.4, 50, 0.0);
            observe(2, 26, 6, 3.4, 80, 0.0);
            observe(2, 26, 18, 8.7, 72, 9.5);
            observe(2, 27, 6, 1.6, 66, 0.0);
            observe(2, 27, 18, 8.8, 74, 0.0);
            observe(2, 28, 6, 2.0, 68, 0.0);
            observe(2, 28, 18, 10.1, 59, 0.0);
        }

        // Month, day, local hour, temperature (C), relative humidity (%), rainfall (mm).
        private void march() {
            observe(3, 1, 6, 2.8, 76, 0.0);
            observe(3, 1, 18, 11.4, 58, 0.0);
            observe(3, 2, 6, 1.4, 82, 0.0);
            observe(3, 2, 18, 8.0, 67, 0.0);
            observe(3, 3, 6, 3.6, 64, 0.0);
            observe(3, 3, 18, 13.4, 65, 0.0);
            observe(3, 4, 6, 7.1, 79, 0.0);
            observe(3, 4, 18, 11.9, 63, 0.9);
            observe(3, 5, 6, 3.2, 77, 0.0);
            observe(3, 5, 18, 10.8, 62, 0.0);
            observe(3, 6, 6, 2.8, 68, 0.0);
            observe(3, 6, 18, 9.0, 70, 0.0);
            observe(3, 7, 6, 0.1, 80, 0.0);
            observe(3, 7, 18, 8.7, 74, 0.3);
            observe(3, 8, 6, 4.5, 80, 0.0);
            observe(3, 8, 18, 10.5, 58, 0.0);
            observe(3, 9, 6, 5.1, 81, 0.0);
            observe(3, 9, 18, 11.7, 73, 0.0);
            observe(3, 10, 6, 0.3, 70, 0.0);
            observe(3, 10, 18, 7.6, 62, 0.0);
            observe(3, 11, 6, -0.4, 74, 0.0);
            observe(3, 11, 18, 5.6, 71, 0.0);
            observe(3, 12, 6, 1.7, 74, 0.0);
            observe(3, 12, 18, 9.4, 63, 0.0);
            observe(3, 13, 6, 2.6, 76, 0.0);
            observe(3, 13, 18, 8.9, 53, 0.0);
            observe(3, 14, 6, 2.6, 84, 0.0);
            observe(3, 14, 18, 11.6, 73, 0.0);
            observe(3, 15, 6, 3.7, 75, 0.0);
            observe(3, 15, 18, 11.7, 64, 0.0);
            observe(3, 16, 6, 3.1, 74, 0.0);
            observe(3, 16, 18, 8.3, 51, 0.0);
            observe(3, 17, 6, 2.7, 97, 3.0);
            observe(3, 17, 18, 10.1, 54, 0.0);
            observe(3, 18, 6, 3.6, 66, 0.0);
            observe(3, 18, 18, 11.3, 60, 0.0);
            observe(3, 19, 6, 4.4, 81, 0.0);
            observe(3, 19, 18, 14.2, 73, 12.7);
            observe(3, 20, 6, 3.6, 85, 0.0);
            observe(3, 20, 18, 10.3, 48, 0.0);
            observe(3, 21, 6, 8.3, 84, 0.0);
            observe(3, 21, 18, 14.4, 74, 11.5);
            observe(3, 22, 6, 10.6, 86, 12.2);
            observe(3, 22, 18, 17.0, 71, 0.0);
            observe(3, 23, 6, 9.4, 66, 0.0);
            observe(3, 23, 18, 16.1, 48, 0.0);
            observe(3, 24, 6, 6.1, 84, 0.0);
            observe(3, 24, 18, 13.9, 68, 2.4);
            observe(3, 25, 6, 7.1, 75, 15.4);
            observe(3, 25, 18, 16.0, 70, 0.0);
            observe(3, 26, 6, 5.1, 64, 0.0);
            observe(3, 26, 18, 12.3, 72, 0.0);
            observe(3, 27, 6, 8.4, 84, 0.0);
            observe(3, 27, 18, 14.3, 73, 0.0);
            observe(3, 28, 6, 3.5, 83, 0.4);
            observe(3, 28, 18, 9.2, 56, 0.0);
            observe(3, 29, 6, 2.5, 92, 2.7);
            observe(3, 29, 18, 9.9, 72, 0.0);
            observe(3, 30, 6, 2.7, 70, 0.0);
            observe(3, 30, 18, 11.0, 54, 0.0);
            observe(3, 31, 6, 7.2, 86, 0.0);
            observe(3, 31, 18, 13.3, 70, 0.0);
        }
    }

    private final class SecondQuarter {
        void collect() {
            april();
            may();
            june();
        }

        // Month, day, local hour, temperature (C), relative humidity (%), rainfall (mm).
        private void april() {
            observe(4, 1, 6, 6.8, 87, 0.0);
            observe(4, 1, 18, 14.0, 62, 0.4);
            observe(4, 2, 6, 6.8, 78, 0.6);
            observe(4, 2, 18, 14.0, 57, 0.0);
            observe(4, 3, 6, 9.3, 71, 0.0);
            observe(4, 3, 18, 15.6, 65, 0.0);
            observe(4, 4, 6, 8.1, 85, 6.3);
            observe(4, 4, 18, 16.1, 70, 0.0);
            observe(4, 5, 6, 9.5, 64, 0.0);
            observe(4, 5, 18, 16.3, 80, 2.4);
            observe(4, 6, 6, 10.3, 82, 0.0);
            observe(4, 6, 18, 17.4, 67, 0.0);
            observe(4, 7, 6, 7.6, 80, 0.0);
            observe(4, 7, 18, 14.0, 64, 0.0);
            observe(4, 8, 6, 10.2, 96, 9.3);
            observe(4, 8, 18, 15.9, 65, 0.0);
            observe(4, 9, 6, 9.6, 86, 0.0);
            observe(4, 9, 18, 18.0, 65, 0.1);
            observe(4, 10, 6, 11.6, 70, 0.0);
            observe(4, 10, 18, 18.0, 61, 0.0);
            observe(4, 11, 6, 12.1, 71, 0.0);
            observe(4, 11, 18, 18.7, 63, 0.0);
            observe(4, 12, 6, 9.2, 72, 0.0);
            observe(4, 12, 18, 18.3, 48, 0.0);
            observe(4, 13, 6, 12.9, 77, 0.0);
            observe(4, 13, 18, 19.3, 62, 0.0);
            observe(4, 14, 6, 9.8, 79, 0.0);
            observe(4, 14, 18, 17.2, 52, 0.0);
            observe(4, 15, 6, 11.5, 73, 0.0);
            observe(4, 15, 18, 19.4, 70, 14.8);
            observe(4, 16, 6, 9.8, 83, 0.0);
            observe(4, 16, 18, 15.8, 68, 0.0);
            observe(4, 17, 6, 11.7, 64, 0.0);
            observe(4, 17, 18, 18.1, 64, 0.0);
            observe(4, 18, 6, 10.7, 80, 0.0);
            observe(4, 18, 18, 17.5, 49, 0.0);
            observe(4, 19, 6, 6.4, 73, 0.0);
            observe(4, 19, 18, 15.4, 74, 0.0);
            observe(4, 20, 6, 8.4, 82, 0.0);
            observe(4, 20, 18, 16.2, 60, 0.0);
            observe(4, 21, 6, 14.2, 63, 0.0);
            observe(4, 21, 18, 19.4, 65, 7.6);
            observe(4, 22, 6, 9.7, 72, 0.0);
            observe(4, 22, 18, 17.8, 68, 0.0);
            observe(4, 23, 6, 14.5, 81, 10.1);
            observe(4, 23, 18, 21.6, 54, 0.0);
            observe(4, 24, 6, 10.9, 77, 0.0);
            observe(4, 24, 18, 18.2, 59, 0.0);
            observe(4, 25, 6, 17.3, 67, 0.0);
            observe(4, 25, 18, 23.6, 79, 1.0);
            observe(4, 26, 6, 14.8, 65, 0.0);
            observe(4, 26, 18, 23.0, 52, 0.0);
            observe(4, 27, 6, 15.2, 83, 0.0);
            observe(4, 27, 18, 21.1, 72, 0.0);
            observe(4, 28, 6, 18.4, 67, 0.0);
            observe(4, 28, 18, 26.2, 57, 0.0);
            observe(4, 29, 6, 18.2, 77, 0.0);
            observe(4, 29, 18, 23.3, 57, 0.0);
            observe(4, 30, 6, 16.7, 85, 0.0);
            observe(4, 30, 18, 24.2, 54, 0.0);
        }

        // Month, day, local hour, temperature (C), relative humidity (%), rainfall (mm).
        private void may() {
            observe(5, 1, 6, 16.6, 64, 0.0);
            observe(5, 1, 18, 22.9, 67, 3.5);
            observe(5, 2, 6, 14.8, 79, 0.0);
            observe(5, 2, 18, 22.2, 56, 0.0);
            observe(5, 3, 6, 17.3, 78, 0.0);
            observe(5, 3, 18, 22.6, 64, 0.0);
            observe(5, 4, 6, 13.8, 81, 0.0);
            observe(5, 4, 18, 19.1, 65, 0.0);
            observe(5, 5, 6, 13.0, 84, 0.0);
            observe(5, 5, 18, 22.1, 61, 0.0);
            observe(5, 6, 6, 15.4, 82, 0.0);
            observe(5, 6, 18, 22.5, 81, 12.3);
            observe(5, 7, 6, 12.6, 72, 0.0);
            observe(5, 7, 18, 20.2, 65, 0.0);
            observe(5, 8, 6, 14.2, 84, 11.3);
            observe(5, 8, 18, 21.1, 62, 0.0);
            observe(5, 9, 6, 15.7, 83, 0.0);
            observe(5, 9, 18, 21.8, 83, 3.2);
            observe(5, 10, 6, 15.5, 85, 12.0);
            observe(5, 10, 18, 25.0, 66, 0.0);
            observe(5, 11, 6, 14.0, 79, 0.0);
            observe(5, 11, 18, 19.9, 67, 0.0);
            observe(5, 12, 6, 18.7, 99, 0.2);
            observe(5, 12, 18, 25.1, 63, 15.4);
            observe(5, 13, 6, 18.9, 68, 0.0);
            observe(5, 13, 18, 28.0, 77, 14.3);
            observe(5, 14, 6, 19.5, 92, 0.7);
            observe(5, 14, 18, 26.4, 78, 8.9);
            observe(5, 15, 6, 18.4, 85, 6.2);
            observe(5, 15, 18, 24.7, 56, 0.0);
            observe(5, 16, 6, 21.0, 64, 0.0);
            observe(5, 16, 18, 28.7, 55, 0.0);
            observe(5, 17, 6, 18.0, 72, 0.0);
            observe(5, 17, 18, 25.1, 66, 6.7);
            observe(5, 18, 6, 17.9, 67, 0.0);
            observe(5, 18, 18, 25.3, 50, 0.0);
            observe(5, 19, 6, 23.4, 63, 0.0);
            observe(5, 19, 18, 30.2, 64, 0.3);
            observe(5, 20, 6, 21.6, 71, 0.0);
            observe(5, 20, 18, 29.3, 82, 11.5);
            observe(5, 21, 6, 20.7, 81, 0.0);
            observe(5, 21, 18, 28.7, 79, 16.7);
            observe(5, 22, 6, 20.1, 84, 0.1);
            observe(5, 22, 18, 26.2, 67, 15.7);
            observe(5, 23, 6, 18.6, 67, 0.0);
            observe(5, 23, 18, 25.3, 59, 0.0);
            observe(5, 24, 6, 20.3, 77, 0.0);
            observe(5, 24, 18, 26.2, 72, 0.0);
            observe(5, 25, 6, 15.6, 64, 0.0);
            observe(5, 25, 18, 23.0, 78, 9.0);
            observe(5, 26, 6, 19.2, 79, 0.8);
            observe(5, 26, 18, 28.2, 60, 0.0);
            observe(5, 27, 6, 20.6, 72, 0.0);
            observe(5, 27, 18, 27.5, 57, 0.0);
            observe(5, 28, 6, 15.2, 86, 0.0);
            observe(5, 28, 18, 24.6, 81, 3.4);
            observe(5, 29, 6, 17.2, 75, 0.0);
            observe(5, 29, 18, 24.1, 65, 0.0);
            observe(5, 30, 6, 17.6, 95, 15.9);
            observe(5, 30, 18, 25.5, 57, 0.0);
            observe(5, 31, 6, 18.4, 63, 0.0);
            observe(5, 31, 18, 27.4, 78, 3.5);
        }

        // Month, day, local hour, temperature (C), relative humidity (%), rainfall (mm).
        private void june() {
            observe(6, 1, 6, 25.6, 72, 0.0);
            observe(6, 1, 18, 32.2, 63, 0.0);
            observe(6, 2, 6, 26.0, 81, 0.0);
            observe(6, 2, 18, 31.9, 69, 0.7);
            observe(6, 3, 6, 24.5, 77, 0.0);
            observe(6, 3, 18, 33.3, 71, 0.0);
            observe(6, 4, 6, 22.0, 80, 0.0);
            observe(6, 4, 18, 29.2, 63, 8.0);
            observe(6, 5, 6, 25.3, 69, 0.0);
            observe(6, 5, 18, 33.6, 56, 0.0);
            observe(6, 6, 6, 24.4, 72, 0.0);
            observe(6, 6, 18, 32.3, 73, 0.0);
            observe(6, 7, 6, 25.2, 76, 3.5);
            observe(6, 7, 18, 32.6, 53, 0.0);
            observe(6, 8, 6, 22.2, 84, 0.0);
            observe(6, 8, 18, 31.1, 71, 7.5);
            observe(6, 9, 6, 21.3, 76, 0.0);
            observe(6, 9, 18, 26.9, 62, 0.5);
            observe(6, 10, 6, 23.5, 78, 2.3);
            observe(6, 10, 18, 31.7, 52, 0.0);
            observe(6, 11, 6, 19.2, 67, 0.0);
            observe(6, 11, 18, 26.9, 63, 1.3);
            observe(6, 12, 6, 20.3, 76, 0.0);
            observe(6, 12, 18, 26.1, 53, 0.0);
            observe(6, 13, 6, 22.4, 68, 0.0);
            observe(6, 13, 18, 28.1, 64, 2.1);
            observe(6, 14, 6, 20.8, 75, 3.6);
            observe(6, 14, 18, 27.2, 59, 0.0);
            observe(6, 15, 6, 21.5, 67, 0.0);
            observe(6, 15, 18, 27.6, 79, 7.4);
            observe(6, 16, 6, 22.6, 70, 0.0);
            observe(6, 16, 18, 31.3, 68, 0.0);
            observe(6, 17, 6, 24.3, 86, 0.0);
            observe(6, 17, 18, 31.1, 53, 0.0);
            observe(6, 18, 6, 25.7, 72, 0.0);
            observe(6, 18, 18, 33.9, 72, 0.0);
            observe(6, 19, 6, 25.3, 91, 5.8);
            observe(6, 19, 18, 32.2, 62, 7.2);
            observe(6, 20, 6, 24.1, 88, 0.0);
            observe(6, 20, 18, 32.9, 66, 4.9);
            observe(6, 21, 6, 25.0, 83, 1.1);
            observe(6, 21, 18, 30.1, 69, 3.5);
            observe(6, 22, 6, 26.1, 86, 13.9);
            observe(6, 22, 18, 35.4, 48, 0.0);
            observe(6, 23, 6, 23.4, 83, 0.0);
            observe(6, 23, 18, 31.4, 71, 0.0);
            observe(6, 24, 6, 27.0, 77, 0.0);
            observe(6, 24, 18, 35.5, 60, 0.0);
            observe(6, 25, 6, 28.5, 98, 7.7);
            observe(6, 25, 18, 36.4, 63, 0.0);
            observe(6, 26, 6, 27.6, 84, 1.5);
            observe(6, 26, 18, 35.2, 74, 9.6);
            observe(6, 27, 6, 28.3, 67, 0.0);
            observe(6, 27, 18, 33.4, 77, 0.2);
            observe(6, 28, 6, 27.1, 81, 0.9);
            observe(6, 28, 18, 33.2, 82, 3.2);
            observe(6, 29, 6, 26.3, 76, 0.0);
            observe(6, 29, 18, 32.6, 63, 0.0);
            observe(6, 30, 6, 20.8, 69, 0.0);
            observe(6, 30, 18, 28.7, 68, 0.0);
        }
    }

    private final class ThirdQuarter {
        void collect() {
            july();
            august();
            september();
        }

        // Month, day, local hour, temperature (C), relative humidity (%), rainfall (mm).
        private void july() {
            observe(7, 1, 6, 26.9, 89, 0.0);
            observe(7, 1, 18, 31.5, 62, 0.0);
            observe(7, 2, 6, 24.1, 81, 0.0);
            observe(7, 2, 18, 30.5, 52, 0.0);
            observe(7, 3, 6, 22.0, 66, 0.0);
            observe(7, 3, 18, 27.1, 54, 0.0);
            observe(7, 4, 6, 21.7, 76, 0.0);
            observe(7, 4, 18, 29.5, 67, 0.0);
            observe(7, 5, 6, 23.4, 83, 0.0);
            observe(7, 5, 18, 27.7, 62, 0.5);
            observe(7, 6, 6, 23.3, 66, 0.0);
            observe(7, 6, 18, 31.2, 73, 2.5);
            observe(7, 7, 6, 26.1, 86, 0.0);
            observe(7, 7, 18, 35.2, 72, 0.0);
            observe(7, 8, 6, 25.1, 64, 0.0);
            observe(7, 8, 18, 30.2, 61, 0.0);
            observe(7, 9, 6, 26.6, 84, 0.0);
            observe(7, 9, 18, 33.3, 52, 0.0);
            observe(7, 10, 6, 29.8, 76, 0.0);
            observe(7, 10, 18, 34.9, 55, 0.0);
            observe(7, 11, 6, 25.5, 64, 0.0);
            observe(7, 11, 18, 34.6, 68, 5.7);
            observe(7, 12, 6, 25.6, 88, 0.3);
            observe(7, 12, 18, 33.0, 68, 0.0);
            observe(7, 13, 6, 30.1, 85, 0.0);
            observe(7, 13, 18, 36.7, 69, 6.7);
            observe(7, 14, 6, 25.5, 82, 0.0);
            observe(7, 14, 18, 34.4, 60, 3.9);
            observe(7, 15, 6, 25.5, 72, 0.0);
            observe(7, 15, 18, 31.1, 69, 12.1);
            observe(7, 16, 6, 27.2, 88, 2.5);
            observe(7, 16, 18, 33.1, 79, 6.9);
            observe(7, 17, 6, 23.7, 79, 1.5);
            observe(7, 17, 18, 31.6, 56, 0.0);
            observe(7, 18, 6, 26.1, 68, 0.0);
            observe(7, 18, 18, 33.8, 70, 0.0);
            observe(7, 19, 6, 27.1, 84, 9.3);
            observe(7, 19, 18, 32.8, 83, 0.0);
            observe(7, 20, 6, 26.5, 80, 2.9);
            observe(7, 20, 18, 33.8, 57, 0.0);
            observe(7, 21, 6, 25.5, 78, 0.0);
            observe(7, 21, 18, 33.7, 64, 5.8);
            observe(7, 22, 6, 25.3, 96, 16.5);
            observe(7, 22, 18, 33.4, 61, 0.0);
            observe(7, 23, 6, 24.3, 91, 2.9);
            observe(7, 23, 18, 29.5, 72, 0.0);
            observe(7, 24, 6, 23.9, 75, 0.0);
            observe(7, 24, 18, 29.5, 65, 6.9);
            observe(7, 25, 6, 26.6, 81, 0.0);
            observe(7, 25, 18, 33.5, 59, 7.7);
            observe(7, 26, 6, 25.6, 73, 0.0);
            observe(7, 26, 18, 30.2, 62, 0.0);
            observe(7, 27, 6, 26.2, 69, 0.0);
            observe(7, 27, 18, 32.8, 62, 5.1);
            observe(7, 28, 6, 25.6, 99, 0.8);
            observe(7, 28, 18, 31.7, 49, 0.0);
            observe(7, 29, 6, 26.3, 84, 0.0);
            observe(7, 29, 18, 32.7, 83, 0.6);
            observe(7, 30, 6, 28.0, 82, 0.0);
            observe(7, 30, 18, 36.1, 61, 0.0);
            observe(7, 31, 6, 24.9, 67, 0.0);
            observe(7, 31, 18, 30.7, 56, 0.0);
        }

        // Month, day, local hour, temperature (C), relative humidity (%), rainfall (mm).
        private void august() {
            observe(8, 1, 6, 27.9, 92, 4.6);
            observe(8, 1, 18, 35.7, 75, 7.4);
            observe(8, 2, 6, 28.5, 82, 0.0);
            observe(8, 2, 18, 36.9, 61, 1.9);
            observe(8, 3, 6, 26.2, 94, 1.6);
            observe(8, 3, 18, 34.9, 78, 6.6);
            observe(8, 4, 6, 24.2, 88, 0.0);
            observe(8, 4, 18, 31.8, 59, 13.5);
            observe(8, 5, 6, 23.5, 69, 0.0);
            observe(8, 5, 18, 29.2, 74, 11.0);
            observe(8, 6, 6, 22.9, 82, 0.0);
            observe(8, 6, 18, 31.8, 60, 0.0);
            observe(8, 7, 6, 22.9, 78, 0.0);
            observe(8, 7, 18, 31.6, 59, 0.0);
            observe(8, 8, 6, 21.8, 67, 0.0);
            observe(8, 8, 18, 27.9, 68, 0.1);
            observe(8, 9, 6, 23.2, 66, 0.0);
            observe(8, 9, 18, 30.9, 57, 0.0);
            observe(8, 10, 6, 22.6, 67, 0.0);
            observe(8, 10, 18, 29.3, 66, 9.2);
            observe(8, 11, 6, 23.1, 67, 0.0);
            observe(8, 11, 18, 28.9, 82, 11.1);
            observe(8, 12, 6, 23.7, 72, 0.0);
            observe(8, 12, 18, 31.6, 61, 0.0);
            observe(8, 13, 6, 23.7, 87, 0.0);
            observe(8, 13, 18, 31.5, 60, 0.1);
            observe(8, 14, 6, 22.8, 88, 12.5);
            observe(8, 14, 18, 30.7, 48, 0.0);
            observe(8, 15, 6, 25.2, 78, 0.0);
            observe(8, 15, 18, 32.3, 83, 1.9);
            observe(8, 16, 6, 23.0, 73, 0.0);
            observe(8, 16, 18, 32.8, 53, 0.0);
            observe(8, 17, 6, 25.6, 77, 3.5);
            observe(8, 17, 18, 30.3, 72, 0.0);
            observe(8, 18, 6, 25.5, 87, 0.0);
            observe(8, 18, 18, 31.6, 77, 0.0);
            observe(8, 19, 6, 27.1, 89, 0.0);
            observe(8, 19, 18, 35.3, 71, 0.0);
            observe(8, 20, 6, 25.2, 76, 0.0);
            observe(8, 20, 18, 30.4, 74, 10.5);
            observe(8, 21, 6, 22.0, 67, 0.0);
            observe(8, 21, 18, 28.7, 60, 1.1);
            observe(8, 22, 6, 22.6, 84, 0.0);
            observe(8, 22, 18, 30.3, 67, 0.0);
            observe(8, 23, 6, 22.7, 91, 3.7);
            observe(8, 23, 18, 30.2, 74, 11.0);
            observe(8, 24, 6, 24.9, 83, 9.4);
            observe(8, 24, 18, 31.7, 50, 0.0);
            observe(8, 25, 6, 21.6, 87, 0.0);
            observe(8, 25, 18, 27.3, 64, 0.0);
            observe(8, 26, 6, 21.0, 78, 0.0);
            observe(8, 26, 18, 27.9, 50, 0.0);
            observe(8, 27, 6, 22.1, 67, 0.0);
            observe(8, 27, 18, 27.9, 84, 16.9);
            observe(8, 28, 6, 21.9, 75, 15.1);
            observe(8, 28, 18, 28.0, 54, 0.0);
            observe(8, 29, 6, 20.4, 84, 17.0);
            observe(8, 29, 18, 28.5, 60, 0.0);
            observe(8, 30, 6, 19.4, 98, 3.0);
            observe(8, 30, 18, 26.8, 50, 0.0);
            observe(8, 31, 6, 22.4, 82, 0.0);
            observe(8, 31, 18, 28.1, 67, 0.9);
        }

        // Month, day, local hour, temperature (C), relative humidity (%), rainfall (mm).
        private void september() {
            observe(9, 1, 6, 22.1, 98, 12.5);
            observe(9, 1, 18, 27.1, 71, 0.0);
            observe(9, 2, 6, 24.2, 74, 0.0);
            observe(9, 2, 18, 30.7, 52, 0.0);
            observe(9, 3, 6, 23.2, 74, 0.0);
            observe(9, 3, 18, 29.9, 62, 0.0);
            observe(9, 4, 6, 21.9, 95, 0.9);
            observe(9, 4, 18, 29.5, 70, 0.0);
            observe(9, 5, 6, 21.8, 71, 0.0);
            observe(9, 5, 18, 28.9, 83, 2.8);
            observe(9, 6, 6, 23.2, 92, 7.5);
            observe(9, 6, 18, 30.2, 51, 0.0);
            observe(9, 7, 6, 24.8, 74, 0.0);
            observe(9, 7, 18, 32.0, 80, 2.8);
            observe(9, 8, 6, 21.5, 88, 0.0);
            observe(9, 8, 18, 29.8, 72, 0.0);
            observe(9, 9, 6, 22.3, 68, 0.0);
            observe(9, 9, 18, 29.8, 65, 0.0);
            observe(9, 10, 6, 19.9, 71, 0.0);
            observe(9, 10, 18, 28.2, 65, 0.0);
            observe(9, 11, 6, 20.8, 75, 0.9);
            observe(9, 11, 18, 28.0, 49, 0.0);
            observe(9, 12, 6, 17.2, 86, 12.8);
            observe(9, 12, 18, 25.0, 56, 0.0);
            observe(9, 13, 6, 19.7, 82, 0.0);
            observe(9, 13, 18, 27.8, 83, 8.2);
            observe(9, 14, 6, 18.7, 72, 0.0);
            observe(9, 14, 18, 24.3, 67, 0.0);
            observe(9, 15, 6, 17.7, 84, 0.0);
            observe(9, 15, 18, 25.2, 72, 0.0);
            observe(9, 16, 6, 17.7, 84, 0.0);
            observe(9, 16, 18, 25.0, 62, 0.0);
            observe(9, 17, 6, 16.2, 72, 0.0);
            observe(9, 17, 18, 22.5, 85, 12.7);
            observe(9, 18, 6, 15.0, 74, 11.3);
            observe(9, 18, 18, 21.9, 71, 0.0);
            observe(9, 19, 6, 16.7, 68, 0.0);
            observe(9, 19, 18, 26.2, 49, 0.0);
            observe(9, 20, 6, 18.9, 79, 4.5);
            observe(9, 20, 18, 24.8, 63, 0.0);
            observe(9, 21, 6, 19.2, 81, 0.0);
            observe(9, 21, 18, 27.3, 70, 0.0);
            observe(9, 22, 6, 18.7, 87, 3.2);
            observe(9, 22, 18, 26.0, 72, 4.1);
            observe(9, 23, 6, 18.7, 83, 0.0);
            observe(9, 23, 18, 26.2, 56, 0.0);
            observe(9, 24, 6, 18.8, 70, 0.0);
            observe(9, 24, 18, 25.3, 52, 0.0);
            observe(9, 25, 6, 21.7, 95, 11.8);
            observe(9, 25, 18, 28.2, 69, 8.6);
            observe(9, 26, 6, 18.8, 81, 0.0);
            observe(9, 26, 18, 25.8, 64, 6.8);
            observe(9, 27, 6, 17.3, 83, 0.0);
            observe(9, 27, 18, 23.9, 71, 0.0);
            observe(9, 28, 6, 17.6, 64, 0.0);
            observe(9, 28, 18, 25.7, 66, 0.0);
            observe(9, 29, 6, 20.7, 71, 0.0);
            observe(9, 29, 18, 25.7, 62, 0.8);
            observe(9, 30, 6, 18.2, 66, 0.0);
            observe(9, 30, 18, 24.2, 73, 9.7);
        }
    }

    private final class FourthQuarter {
        void collect() {
            october();
            november();
            december();
        }

        // Month, day, local hour, temperature (C), relative humidity (%), rainfall (mm).
        private void october() {
            observe(10, 1, 6, 16.7, 92, 0.8);
            observe(10, 1, 18, 23.4, 49, 0.0);
            observe(10, 2, 6, 11.7, 66, 0.0);
            observe(10, 2, 18, 19.2, 78, 12.4);
            observe(10, 3, 6, 13.5, 86, 0.0);
            observe(10, 3, 18, 22.0, 72, 0.0);
            observe(10, 4, 6, 14.4, 80, 0.0);
            observe(10, 4, 18, 21.8, 73, 0.0);
            observe(10, 5, 6, 11.7, 69, 0.0);
            observe(10, 5, 18, 18.6, 71, 0.0);
            observe(10, 6, 6, 9.7, 77, 0.0);
            observe(10, 6, 18, 17.5, 71, 0.9);
            observe(10, 7, 6, 10.5, 83, 0.0);
            observe(10, 7, 18, 17.9, 56, 0.0);
            observe(10, 8, 6, 14.4, 80, 0.0);
            observe(10, 8, 18, 21.6, 48, 0.0);
            observe(10, 9, 6, 13.0, 64, 0.0);
            observe(10, 9, 18, 18.4, 73, 0.0);
            observe(10, 10, 6, 16.1, 84, 0.1);
            observe(10, 10, 18, 24.1, 57, 0.0);
            observe(10, 11, 6, 17.4, 69, 0.0);
            observe(10, 11, 18, 23.8, 65, 0.0);
            observe(10, 12, 6, 11.4, 95, 14.7);
            observe(10, 12, 18, 19.4, 64, 0.0);
            observe(10, 13, 6, 12.5, 83, 0.0);
            observe(10, 13, 18, 19.7, 70, 0.0);
            observe(10, 14, 6, 15.8, 63, 0.0);
            observe(10, 14, 18, 23.0, 50, 0.0);
            observe(10, 15, 6, 16.9, 75, 0.0);
            observe(10, 15, 18, 23.2, 49, 0.0);
            observe(10, 16, 6, 15.8, 84, 0.0);
            observe(10, 16, 18, 20.6, 57, 0.0);
            observe(10, 17, 6, 14.9, 86, 10.6);
            observe(10, 17, 18, 20.0, 49, 0.0);
            observe(10, 18, 6, 12.1, 85, 0.0);
            observe(10, 18, 18, 18.3, 56, 0.0);
            observe(10, 19, 6, 10.9, 70, 0.0);
            observe(10, 19, 18, 19.1, 56, 0.0);
            observe(10, 20, 6, 13.3, 82, 0.0);
            observe(10, 20, 18, 18.9, 50, 0.0);
            observe(10, 21, 6, 13.0, 86, 0.0);
            observe(10, 21, 18, 18.3, 61, 0.0);
            observe(10, 22, 6, 9.9, 79, 0.0);
            observe(10, 22, 18, 15.9, 56, 0.0);
            observe(10, 23, 6, 6.1, 66, 0.0);
            observe(10, 23, 18, 13.3, 70, 14.4);
            observe(10, 24, 6, 8.4, 71, 0.0);
            observe(10, 24, 18, 14.5, 73, 0.0);
            observe(10, 25, 6, 6.5, 65, 0.0);
            observe(10, 25, 18, 14.5, 73, 0.0);
            observe(10, 26, 6, 6.2, 82, 0.0);
            observe(10, 26, 18, 13.2, 74, 0.0);
            observe(10, 27, 6, 11.6, 77, 0.0);
            observe(10, 27, 18, 17.2, 49, 0.0);
            observe(10, 28, 6, 8.1, 65, 0.0);
            observe(10, 28, 18, 13.6, 49, 0.0);
            observe(10, 29, 6, 7.6, 79, 0.0);
            observe(10, 29, 18, 14.9, 64, 0.0);
            observe(10, 30, 6, 11.5, 86, 0.0);
            observe(10, 30, 18, 17.0, 69, 0.0);
            observe(10, 31, 6, 11.2, 76, 0.0);
            observe(10, 31, 18, 19.1, 59, 0.0);
        }

        // Month, day, local hour, temperature (C), relative humidity (%), rainfall (mm).
        private void november() {
            observe(11, 1, 6, 8.7, 81, 2.4);
            observe(11, 1, 18, 14.7, 64, 0.0);
            observe(11, 2, 6, 9.4, 76, 0.0);
            observe(11, 2, 18, 16.5, 57, 0.0);
            observe(11, 3, 6, 10.7, 92, 7.7);
            observe(11, 3, 18, 16.9, 66, 0.0);
            observe(11, 4, 6, 12.3, 76, 0.0);
            observe(11, 4, 18, 18.7, 64, 0.0);
            observe(11, 5, 6, 10.6, 88, 0.0);
            observe(11, 5, 18, 16.9, 63, 0.0);
            observe(11, 6, 6, 8.0, 65, 0.0);
            observe(11, 6, 18, 14.0, 56, 0.0);
            observe(11, 7, 6, 5.3, 78, 0.0);
            observe(11, 7, 18, 11.6, 64, 0.0);
            observe(11, 8, 6, 8.2, 69, 0.0);
            observe(11, 8, 18, 13.0, 58, 0.0);
            observe(11, 9, 6, 6.5, 69, 0.0);
            observe(11, 9, 18, 14.4, 58, 0.0);
            observe(11, 10, 6, 4.4, 83, 0.0);
            observe(11, 10, 18, 12.0, 70, 0.0);
            observe(11, 11, 6, 4.6, 74, 0.0);
            observe(11, 11, 18, 11.2, 62, 0.0);
            observe(11, 12, 6, 6.2, 66, 0.0);
            observe(11, 12, 18, 11.3, 54, 0.0);
            observe(11, 13, 6, 4.8, 76, 0.0);
            observe(11, 13, 18, 11.7, 74, 12.2);
            observe(11, 14, 6, 6.4, 83, 0.0);
            observe(11, 14, 18, 13.9, 54, 0.0);
            observe(11, 15, 6, 7.8, 82, 0.0);
            observe(11, 15, 18, 13.7, 59, 0.0);
            observe(11, 16, 6, 5.5, 98, 7.8);
            observe(11, 16, 18, 12.5, 52, 0.0);
            observe(11, 17, 6, 6.7, 77, 0.0);
            observe(11, 17, 18, 13.4, 60, 1.1);
            observe(11, 18, 6, 9.0, 84, 6.0);
            observe(11, 18, 18, 13.7, 60, 0.0);
            observe(11, 19, 6, 7.2, 78, 0.0);
            observe(11, 19, 18, 14.4, 71, 0.0);
            observe(11, 20, 6, 5.5, 79, 0.0);
            observe(11, 20, 18, 13.3, 67, 1.9);
            observe(11, 21, 6, 8.9, 78, 0.0);
            observe(11, 21, 18, 14.8, 55, 0.0);
            observe(11, 22, 6, 4.2, 92, 4.9);
            observe(11, 22, 18, 12.8, 73, 0.0);
            observe(11, 23, 6, 6.0, 79, 0.0);
            observe(11, 23, 18, 12.9, 49, 0.0);
            observe(11, 24, 6, 2.0, 81, 0.0);
            observe(11, 24, 18, 11.0, 51, 0.0);
            observe(11, 25, 6, 1.0, 80, 0.0);
            observe(11, 25, 18, 9.9, 65, 0.0);
            observe(11, 26, 6, 1.6, 66, 0.0);
            observe(11, 26, 18, 11.1, 59, 0.0);
            observe(11, 27, 6, 3.3, 77, 0.0);
            observe(11, 27, 18, 9.0, 70, 0.0);
            observe(11, 28, 6, -0.5, 87, 0.0);
            observe(11, 28, 18, 8.9, 67, 0.0);
            observe(11, 29, 6, -2.7, 65, 0.0);
            observe(11, 29, 18, 4.8, 67, 0.0);
            observe(11, 30, 6, 0.3, 83, 0.0);
            observe(11, 30, 18, 5.7, 55, 0.0);
        }

        // Month, day, local hour, temperature (C), relative humidity (%), rainfall (mm).
        private void december() {
            observe(12, 1, 6, 0.7, 86, 0.0);
            observe(12, 1, 18, 8.8, 52, 0.0);
            observe(12, 2, 6, 0.5, 81, 0.0);
            observe(12, 2, 18, 6.0, 52, 0.0);
            observe(12, 3, 6, 0.6, 72, 0.0);
            observe(12, 3, 18, 8.9, 56, 0.0);
            observe(12, 4, 6, 3.0, 83, 0.0);
            observe(12, 4, 18, 9.0, 66, 0.0);
            observe(12, 5, 6, 2.6, 64, 0.0);
            observe(12, 5, 18, 8.6, 65, 0.0);
            observe(12, 6, 6, 1.1, 95, 12.9);
            observe(12, 6, 18, 6.1, 68, 0.0);
            observe(12, 7, 6, 3.1, 82, 0.0);
            observe(12, 7, 18, 9.3, 71, 8.6);
            observe(12, 8, 6, 4.2, 74, 0.0);
            observe(12, 8, 18, 12.4, 55, 0.0);
            observe(12, 9, 6, 2.8, 89, 15.2);
            observe(12, 9, 18, 8.9, 68, 0.0);
            observe(12, 10, 6, 1.6, 80, 0.0);
            observe(12, 10, 18, 8.7, 69, 0.0);
            observe(12, 11, 6, 3.5, 71, 0.0);
            observe(12, 11, 18, 11.1, 63, 0.0);
            observe(12, 12, 6, 0.1, 81, 0.0);
            observe(12, 12, 18, 7.4, 70, 0.0);
            observe(12, 13, 6, 3.4, 80, 0.0);
            observe(12, 13, 18, 10.6, 51, 0.0);
            observe(12, 14, 6, -0.7, 83, 0.0);
            observe(12, 14, 18, 4.3, 51, 0.0);
            observe(12, 15, 6, -2.1, 71, 0.0);
            observe(12, 15, 18, 3.9, 70, 14.8);
            observe(12, 16, 6, 1.2, 71, 0.0);
            observe(12, 16, 18, 9.7, 59, 0.0);
            observe(12, 17, 6, -1.2, 67, 0.0);
            observe(12, 17, 18, 5.6, 60, 3.0);
            observe(12, 18, 6, -5.0, 72, 0.0);
            observe(12, 18, 18, 3.0, 66, 0.0);
            observe(12, 19, 6, -2.5, 71, 0.0);
            observe(12, 19, 18, 3.5, 67, 14.8);
            observe(12, 20, 6, -1.4, 67, 0.0);
            observe(12, 20, 18, 7.7, 68, 0.0);
            observe(12, 21, 6, 0.9, 81, 0.0);
            observe(12, 21, 18, 5.8, 73, 0.0);
            observe(12, 22, 6, -0.6, 66, 0.0);
            observe(12, 22, 18, 6.1, 85, 0.1);
            observe(12, 23, 6, -1.0, 82, 0.0);
            observe(12, 23, 18, 6.9, 62, 0.0);
            observe(12, 24, 6, 0.5, 70, 0.0);
            observe(12, 24, 18, 7.2, 55, 0.0);
            observe(12, 25, 6, -1.7, 87, 4.9);
            observe(12, 25, 18, 5.3, 60, 0.0);
            observe(12, 26, 6, -1.4, 98, 0.8);
            observe(12, 26, 18, 7.0, 55, 0.0);
            observe(12, 27, 6, 2.5, 81, 0.0);
            observe(12, 27, 18, 9.4, 50, 0.0);
            observe(12, 28, 6, 0.0, 75, 0.0);
            observe(12, 28, 18, 6.5, 68, 0.0);
            observe(12, 29, 6, 2.0, 84, 0.0);
            observe(12, 29, 18, 9.6, 49, 0.0);
            observe(12, 30, 6, -0.5, 75, 0.0);
            observe(12, 30, 18, 4.6, 60, 0.0);
            observe(12, 31, 6, 2.7, 73, 0.0);
            observe(12, 31, 18, 8.1, 65, 12.5);
        }
    }
}
