import catalog from './i18n.json'

export const locales = catalog.locales
export type Locale = keyof typeof locales
export type Language = Locale | 'system'
export type Message = keyof typeof catalog.messages

export function languagePreference(value: unknown): Language {
  return typeof value === 'string' && Object.hasOwn(locales, value) ? (value as Locale) : 'system'
}

export function resolveLocale(
  language: Language,
  preferred: readonly string[] = navigator.languages?.length
    ? navigator.languages
    : [navigator.language],
): Locale {
  if (language !== 'system') return language
  const supported = Object.keys(locales) as Locale[]
  for (const tag of preferred) {
    const normalized = tag.toLowerCase().replaceAll('_', '-')
    const match =
      supported.find((id) => id.toLowerCase() === normalized) ??
      supported.find((id) => id.split('-')[0] === normalized.split('-')[0])
    if (match) return match
  }
  return 'en'
}

let active: Locale = 'en'
export function locale() {
  return active
}

export function setLocale(next: Locale) {
  active = next
  if (typeof document !== 'undefined') document.documentElement.lang = active
}

export function tr(id: Message, values?: Record<string, string | number>) {
  const entry = catalog.messages[id]
  const text = entry[active] ?? entry.en
  return values ? text.replace(/\{(\w+)\}/g, (match, name) => String(values[name] ?? match)) : text
}
