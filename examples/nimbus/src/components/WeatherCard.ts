import type { Forecast } from '../types'

export function renderCard(forecast: Forecast) {
  const card = document.createElement('article')
  const heading = document.createElement('h2')
  heading.textContent = forecast.city
  card.append(heading)

  for (const day of forecast.days) {
    const row = document.createElement('p')
    row.textContent = `${day.date} · ${day.low}° – ${day.high}°`
    card.append(row)
  }

  return card
}
