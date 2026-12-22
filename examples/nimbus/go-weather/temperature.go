package main

import "fmt"

type Station struct {
	Name string
}

type Reading struct {
	Station
	Celsius float64
}

type Scale interface {
	Convert(celsius float64) (float64, string)
}

func (r Reading) In(scale Scale) string {
	value, unit := scale.Convert(r.Celsius)
	return fmt.Sprintf("%.2f %s", value, unit)
}

type Fahrenheit struct{}

func (Fahrenheit) Convert(celsius float64) (float64, string) {
	return celsius*9/5 + 32, "°F"
}

type Kelvin struct{}

func (Kelvin) Convert(celsius float64) (float64, string) {
	return celsius + 273.15, "K"
}
