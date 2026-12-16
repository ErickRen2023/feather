export function toCelsius(kelvin: number): number {
  return Math.round(kelvin - 273.15)
}

export function formatDate(time: number): string {
  return new Date(time).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  })
}
