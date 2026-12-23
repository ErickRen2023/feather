import { languagePreference, type Language } from '../i18n'
import { plugins } from '../language/plugins'
import { preserveCustomBindings, type Keymap } from '../input/keymap'
export const themes = [
  { id: 'midnight', name: 'Midnight', colors: ['#1c1e28', '#bf9bff', '#8fc9ff', '#92d2af'] },
  { id: 'darcula', name: 'Darcula', colors: ['#2b2b2b', '#cc7832', '#ffc66d', '#a5c261'] },
  { id: 'nord', name: 'Nord', colors: ['#2e3440', '#81a1c1', '#88c0d0', '#a3be8c'] },
  { id: 'dawn', name: 'Daylight', colors: ['#f8f9fc', '#8a41bd', '#1b59bd', '#168450'] },
] as const
export type Scheme = { id: string; name: string; base: string }
export type Palette = Record<string, string>
export type Settings = {
  language: Language
  theme: string
  customThemes: Scheme[]
  palettes: Record<string, Palette>
  font: number
  zoomFont?: number
  wheelZoom: boolean
  sticky: boolean
  trackCaret: boolean
  navigationButtons: boolean
  relatedScope: import('../language/related').RelatedScope
  previewRelated: boolean
  fontFamily: string
  fontWeight: number
  lineHeight: number
  ligatures: boolean
  indent: number
  languageIndents: Record<string, number>
  wrap: boolean
  minimap: boolean
  suggest: boolean
  autoSave: boolean
  disabledPlugins: string[]
  keymap: Keymap
}
export const defaultSettings: Settings = {
  language: 'system',
  theme: 'midnight',
  customThemes: [],
  palettes: {},
  font: 14,
  wheelZoom: true,
  sticky: true,
  trackCaret: true,
  navigationButtons: false,
  relatedScope: 'all',
  previewRelated: false,
  fontFamily: 'JetBrains Mono',
  fontWeight: 400,
  lineHeight: 1.64,
  ligatures: false,
  indent: 2,
  languageIndents: {},
  wrap: false,
  minimap: true,
  suggest: true,
  autoSave: true,
  disabledPlugins: [],
  keymap: {},
}
export const fontSize = (value: number) => Math.max(8, Math.min(48, Math.round(value)))
export const lineHeightRange = { min: 1.2, max: 2.4, step: 0.01 }
export function lineHeightValue(value: number) {
  if (!Number.isFinite(value)) return defaultSettings.lineHeight
  return Math.max(lineHeightRange.min, Math.min(lineHeightRange.max, Math.round(value * 100) / 100))
}
export function baseTheme(s: Settings) {
  return s.customThemes.find((t) => t.id === s.theme)?.base ?? s.theme
}
export function appearance(s: Settings) {
  const palette = s.palettes[s.theme] ?? {}
  const family = s.fontFamily.replace(/["\\\n\r]/g, '').trim() || defaultSettings.fontFamily
  return {
    ...Object.fromEntries(Object.entries(palette).map(([name, v]) => ['--' + name, v])),
    '--code-font': '"' + family + '", var(--mono)',
    '--font': s.font + 'px',
    '--zoom-font': (s.zoomFont ?? s.font) + 'px',
    '--font-weight': s.fontWeight,
    '--line-height': s.lineHeight,
    '--ligatures': s.ligatures ? 'normal' : 'none',
  }
}
export function readSettings(): Settings {
  try {
    const s = { ...defaultSettings, ...JSON.parse(localStorage.getItem('feather.prefs') || '{}') }
    if (!Array.isArray(s.disabledPlugins) || !Array.isArray(s.customThemes) || !s.palettes || !s.keymap)
      return defaultSettings
    const disabledPlugins = plugins.filter((p) => s.disabledPlugins.includes(p.id)).map((p) => p.id)
    return {
      ...s,
      language: languagePreference(s.language),
      lineHeight: lineHeightValue(s.lineHeight),
      disabledPlugins,
      languageIndents: Object.fromEntries(
        plugins.flatMap(({ id }) => {
          const value = s.languageIndents?.[id]
          return id !== 'Python' && [2, 4, 8].includes(value) ? [[id, value]] : []
        }),
      ),
      keymap: preserveCustomBindings(s.keymap),
    }
  } catch {
    return defaultSettings
  }
}
