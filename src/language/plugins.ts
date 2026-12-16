import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { ext, fileName } from './model'
import { referenceProvider, type ReferenceProvider } from './references'

// A plugin owns its editor grammar. Related dialects can share an analysis
// engine, but enabling one never enables the other file types.
export type LanguagePlugin = {
  id: string
  extensions: readonly string[]
  engine: 'typescript' | 'index' | 'syntax'
  references: ReferenceProvider
  load: LanguageDescription['load']
}

const script = new Set(['TypeScript', 'JavaScript', 'TSX', 'JSX'])
const indexed = new Set(['Python', 'Java', 'Go', 'Rust', 'C', 'C++'])
const aliases: Record<string, string> = {
  pyi: 'Python',
  jsonc: 'JSON',
  kts: 'Kotlin',
  mysql: 'MySQL',
  pgsql: 'PostgreSQL',
  mssql: 'MS SQL',
  sqlite: 'SQLite',
  mariadb: 'MariaDB SQL',
  ebnf: 'EBNF',
  epl: 'Esper',
  fcl: 'FCL',
  http: 'HTTP',
  changes: 'RPM Changes',
  solr: 'Solr',
  formula: 'Spreadsheet',
  stex: 'sTeX',
  tiddlywiki: 'TiddlyWiki',
  tiki: 'Tiki wiki',
  nghtml: 'Angular Template',
  objc: 'Objective-C',
  octave: 'Octave',
  v: 'Verilog',
}
const registry = new Map<string, LanguagePlugin>()
for (const language of languages) {
  const id = language.name
  registry.set(id, {
    id,
    extensions: [
      ...new Set([
        ...language.extensions.filter((e) => !Object.hasOwn(aliases, e)),
        ...Object.keys(aliases).filter((key) => aliases[key] === id),
      ]),
    ],
    engine: script.has(id) ? 'typescript' : indexed.has(id) ? 'index' : 'syntax',
    references: referenceProvider(id),
    load: () => language.load(),
  })
}
export const plugins = [...registry.values()].sort((a, b) => {
  const rank = { typescript: 0, index: 1, syntax: 2 }
  return rank[a.engine] - rank[b.engine] || a.id.localeCompare(b.id)
})
const cache = new Map<string, LanguagePlugin | null>()
export function pluginFor(path: string) {
  const name = fileName(path)
  if (!cache.has(name)) {
    const suffix = ext(name)
    const id = Object.hasOwn(aliases, suffix)
      ? aliases[suffix]
      : LanguageDescription.matchFilename(languages, name)?.name
    cache.set(name, (id && registry.get(id)) || null)
  }
  return cache.get(name) ?? undefined
}
export function hasAnalysis(path: string) {
  const plugin = pluginFor(path)
  return !!plugin && plugin.engine !== 'syntax'
}
export function enabledPlugin(path: string, disabled: readonly string[]) {
  const plugin = pluginFor(path)
  return plugin && !disabled.includes(plugin.id) ? plugin : undefined
}
