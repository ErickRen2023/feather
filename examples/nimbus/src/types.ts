export type Condition = 'sunny' | 'cloudy' | 'rain' | 'snow'

export interface WeatherPoint {
  time: number
  min: number
  max: number
  condition: Condition
}

export interface WeatherReport {
  name: string
  daily: WeatherPoint[]
}

export interface Forecast {
  city: string
  days: {
    date: string
    high: number
    low: number
    condition: Condition
  }[]
  updatedAt: number
}
