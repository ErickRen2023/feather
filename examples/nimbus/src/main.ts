import { getForecast } from './services/forecast'
import { renderCard } from './components/WeatherCard'

async function showWeather(city: string) {
  const forecast = await getForecast(city)
  const panel = document.querySelector('#forecast')
  if (panel) {
    panel.replaceChildren(renderCard(forecast))
  }
}

showWeather('Shanghai').catch(console.error)
