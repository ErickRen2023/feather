import { fetchWeather } from './client'
import { formatDate, toCelsius } from '../utils/format'
import type { Forecast, WeatherPoint } from '../types'

const CACHE_TTL = 5 * 60 * 1000
const cache = new Map<string, Forecast>()

/**
 * Load the latest forecast for a city.
 * Reuse recent results to keep the dashboard fast.
 */
export async function getForecast(city: string): Promise<Forecast> {
  const key = city.trim().toLowerCase()
  const cached = cache.get(key)

  if (cached && Date.now() - cached.updatedAt < CACHE_TTL) {
    return cached
  }

  const data = await fetchWeather(key)
  const forecast: Forecast = {
    city: data.name,
    days: data.daily.map(formatDay),
    updatedAt: Date.now(),
  }

  cache.set(key, forecast)
  return forecast
}

function formatDay(point: WeatherPoint) {
  return {
    date: formatDate(point.time),
    high: toCelsius(point.max),
    low: toCelsius(point.min),
    condition: point.condition,
  }
}

export function clearCache() {
  cache.clear()
}
