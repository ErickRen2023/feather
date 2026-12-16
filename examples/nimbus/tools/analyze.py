"""Summarize daily temperatures from the weather station."""

from statistics import mean
from temperatures import to_celsius


def summarize(readings: list[float]) -> dict[str, float]:
    values = [to_celsius(kelvin) for kelvin in readings]
    return {
        "low": min(values),
        "high": max(values),
        "average": round(mean(values), 1),
    }


if __name__ == "__main__":
    samples = [294.2, 292.6, 295.5, 298.4]
    report = summarize(samples)
    print(report)
