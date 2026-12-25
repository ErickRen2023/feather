import type { Parser } from '@lezer/common'
import { ext, family } from './model'

type Parsers = { default: Parser; [suffix: string]: Parser }
const loaders: Record<string, () => Promise<Parsers>> = {
  vue: async () => ({ default: (await import('@codemirror/lang-vue')).vueLanguage.parser }),
  md: async () => ({ default: (await import('@lezer/markdown')).parser }),
  py: async () => ({ default: (await import('@lezer/python')).parser }),
  java: async () => ({ default: (await import('@lezer/java')).parser }),
  cpp: async () => ({ default: (await import('@lezer/cpp')).parser }),
  rs: async () => ({ default: (await import('@lezer/rust')).parser }),
  go: async () => ({ default: (await import('@lezer/go')).parser }),
  js: async () => {
    const { parser } = await import('@lezer/javascript')
    const ts = parser.configure({ dialect: 'ts' })
    return {
      default: parser,
      ts,
      mts: ts,
      cts: ts,
      tsx: parser.configure({ dialect: 'ts jsx' }),
      jsx: parser.configure({ dialect: 'jsx' }),
    }
  },
}
const loaded = new Map<string, Parsers>()
const pending = new Map<string, Promise<void>>()

// Called in the analysis worker only, and only for enabled, requested languages.
export function prepareParser(language: string) {
  if (!Object.hasOwn(loaders, language)) return
  if (!pending.has(language))
    pending.set(
      language,
      loaders[language]().then((parsers) => {
        loaded.set(language, parsers)
      }),
    )
  return pending.get(language)
}
export function parserFor(path: string) {
  const parsers = loaded.get(family(path))
  return parsers?.[ext(path)] ?? parsers?.default
}
