import type { WeatherReport } from '../types'

const API_URL = '/api/weather'

export async function fetchWeather(city: string): Promise<WeatherReport> {
  const query = new URLSearchParams({ city, units: 'kelvin' })
  const response = await fetch(`${API_URL}?${query}`)

  if (!response.ok) {
    throw new Error(`Weather unavailable for ${city}`)
  }

  return response.json()
}
