package main

import "testing"

func TestFreezingPoint(t *testing.T) {
	water := Reading{Celsius: 0}
	if got := water.In(Fahrenheit{}); got != "32.00 °F" {
		t.Errorf("freezing point in Fahrenheit: %s", got)
	}
	if got := water.In(Kelvin{}); got != "273.15 K" {
		t.Errorf("freezing point in Kelvin: %s", got)
	}
}
