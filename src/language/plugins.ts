import { profile, type Profile } from './capabilities'
import {
  LanguageDescription,
  LanguageSupport,
  StreamLanguage,
  type StreamParser,
} from '@codemirror/language'
import { ext, fileName } from './model'
import { referenceProvider, type ReferenceProvider } from './references'

export type LanguagePlugin = {
  id: string
  extensions: readonly string[]
  profile: Profile
  engine: 'typescript' | 'index' | 'syntax'
  references: ReferenceProvider
  load: LanguageDescription['load']
}

function legacy<T>(parser: StreamParser<T>) {
  return new LanguageSupport(StreamLanguage.define(parser))
}

function language(
  id: string,
  suffixes: string,
  engine: LanguagePlugin['engine'],
  load: LanguagePlugin['load'],
  filename?: RegExp,
) {
  const extensions = suffixes ? suffixes.split(' ') : []
  const description = LanguageDescription.of({ name: id, extensions, load, filename })
  return {
    id,
    profile: profile(id),
    extensions,
    engine,
    filename,
    references: referenceProvider(id),
    load: () => description.load(),
  }
}

// Explicit imports keep unused grammars out of the desktop bundle.
export const plugins = [
  language('JavaScript', 'js mjs cjs', 'typescript', () =>
    import('@codemirror/lang-javascript').then((m) => m.javascript()),
  ),
  language('JSX', 'jsx', 'typescript', () =>
    import('@codemirror/lang-javascript').then((m) => m.javascript({ jsx: true })),
  ),
  language('TypeScript', 'ts mts cts', 'typescript', () =>
    import('@codemirror/lang-javascript').then((m) => m.javascript({ typescript: true })),
  ),
  language('TSX', 'tsx', 'typescript', () =>
    import('@codemirror/lang-javascript').then((m) => m.javascript({ typescript: true, jsx: true })),
  ),
  language('C', 'c h ino', 'index', () => import('@codemirror/lang-cpp').then((m) => m.cpp())),
  language('C++', 'cpp c++ cc cxx hpp hxx hh', 'index', () =>
    import('@codemirror/lang-cpp').then((m) => m.cpp()),
  ),
  language('Go', 'go', 'index', () => import('@codemirror/lang-go').then((m) => m.go())),
  language('Java', 'java', 'index', () => import('@codemirror/lang-java').then((m) => m.java())),
  language('Python', 'py pyw pyi', 'index', () =>
    import('@codemirror/lang-python').then((m) => m.python()),
  ),
  language('Rust', 'rs', 'index', () => import('@codemirror/lang-rust').then((m) => m.rust())),
  language('C#', 'cs', 'syntax', () =>
    import('@codemirror/legacy-modes/mode/clike').then((m) => legacy(m.csharp)),
  ),
  language('CSS', 'css', 'syntax', () => import('@codemirror/lang-css').then((m) => m.css())),
  language(
    'Dockerfile',
    '',
    'syntax',
    () => import('@codemirror/legacy-modes/mode/dockerfile').then((m) => legacy(m.dockerFile)),
    /^Dockerfile(?:\..+)?$/i,
  ),
  language('HTML', 'html htm', 'syntax', () => import('@codemirror/lang-html').then((m) => m.html())),
  language('JSON', 'json jsonc map', 'syntax', () =>
    import('@codemirror/lang-json').then((m) => m.json()),
  ),
  language('Kotlin', 'kt kts', 'syntax', () =>
    import('@codemirror/legacy-modes/mode/clike').then((m) => legacy(m.kotlin)),
  ),
  language('Lua', 'lua', 'syntax', () =>
    import('@codemirror/legacy-modes/mode/lua').then((m) => legacy(m.lua)),
  ),
  language('Markdown', 'md markdown mkd', 'syntax', () =>
    import('@codemirror/lang-markdown').then((m) => m.markdown()),
  ),
  language('MySQL', 'mysql', 'syntax', () =>
    import('@codemirror/lang-sql').then((m) => m.sql({ dialect: m.MySQL })),
  ),
  language('PHP', 'php phtml', 'syntax', () => import('@codemirror/lang-php').then((m) => m.php())),
  language(
    'Ruby',
    'rb',
    'syntax',
    () => import('@codemirror/legacy-modes/mode/ruby').then((m) => legacy(m.ruby)),
    /^(Gemfile|Rakefile)$/,
  ),
  language('SCSS', 'scss', 'syntax', () => import('@codemirror/lang-sass').then((m) => m.sass())),
  language(
    'Shell',
    'sh bash ksh zsh',
    'syntax',
    () => import('@codemirror/legacy-modes/mode/shell').then((m) => legacy(m.shell)),
    /^\.(bashrc|zshrc|profile)$/,
  ),
  language('SQL', 'sql', 'syntax', () => import('@codemirror/lang-sql').then((m) => m.sql())),
  language('Swift', 'swift swiftinterface', 'syntax', () =>
    import('@codemirror/legacy-modes/mode/swift').then((m) => legacy(m.swift)),
  ),
  language('TOML', 'toml', 'syntax', () =>
    import('@codemirror/legacy-modes/mode/toml').then((m) => legacy(m.toml)),
  ),
  language('Vue', 'vue', 'typescript', () => import('@codemirror/lang-vue').then((m) => m.vue())),
  language('XML', 'xml xsl xsd svg', 'syntax', () =>
    import('@codemirror/lang-xml').then((m) => m.xml()),
  ),
  language('YAML', 'yml yaml', 'syntax', () => import('@codemirror/lang-yaml').then((m) => m.yaml())),
]
const byExtension = new Map(
  plugins.flatMap((p) => p.extensions.map((extension) => [extension, p] as const)),
)
const byName = plugins.filter((p) => p.filename)
export function pluginFor(path: string): LanguagePlugin | undefined {
  const name = fileName(path)
  if (!name.includes('.') && /^external:\/(cpp|c)\//.test(path)) return byExtension.get('cpp')
  return (
    byName.find((p) => p.filename!.test(name)) ??
    (name.includes('.') ? byExtension.get(ext(name)) : undefined)
  )
}
export function hasAnalysis(path: string) {
  const plugin = pluginFor(path)
  return !!plugin && plugin.engine !== 'syntax'
}
export function enabledPlugin(path: string, disabled: readonly string[]) {
  const plugin = pluginFor(path)
  return plugin && !disabled.includes(plugin.id) ? plugin : undefined
}
