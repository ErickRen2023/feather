package main

import (
	"flag"
	"fmt"
)

func main() {
	degrees := flag.Float64("c", 20, "temperature in degrees Celsius")
	station := flag.String("station", "Nimbus", "weather station")
	flag.Parse()

	report := Reading{
		Station: Station{Name: *station},
		Celsius: *degrees,
	}
	fmt.Println(report.Name)
	for _, scale := range []Scale{Fahrenheit{}, Kelvin{}} {
		fmt.Println(report.In(scale))
	}
}
