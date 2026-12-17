import type { SymbolInfo } from './model'

export type SourceRange = { path: string; line: number; endLine: number }
export type SymbolContext = { symbol: SymbolInfo; text: string; withSignature?: boolean }
export interface ReferenceProvider {
  lineLocation(range: SourceRange): string
  reference(context: SymbolContext): string
}

export const plainReferences: ReferenceProvider = {
  lineLocation: ({ path, line, endLine }) => path + ':' + line + (endLine > line ? '-' + endLine : ''),
  reference: ({ symbol: s }) => s.path + '#' + qualified(s),
}
const provider = (reference: ReferenceProvider['reference']): ReferenceProvider => ({
  ...plainReferences,
  reference,
})
const join = (separator: string, ...parts: (string | undefined)[]) =>
  parts.filter(Boolean).join(separator)
const owner = (s: SymbolInfo, separator = '.') => s.qualifiers?.join(separator) ?? s.owner
const qualified = (s: SymbolInfo) => join('.', owner(s), s.name)
const jvmPackage = (text: string) => text.match(/^\s*package\s+([\w.]+)/m)?.[1]
const python = provider(({ symbol: s }) =>
  join(
    '.',
    s.path
      .replace(/\.[^.]+$/, '')
      .replace(/\/?__init__$/, '')
      .replaceAll('/', '.'),
    qualified(s),
  ),
)
function signature(detail?: string) {
  if (!detail) return ''
  const args = detail.slice(1, -1).replace(/@\w+(\([^)]*\))?\s*|\bfinal\s+/g, '')
  const params: string[] = []
  let depth = 0,
    start = 0
  for (let i = 0; i <= args.length; i++) {
    if (args[i] === '<') depth++
    if (args[i] === '>') depth--
    if ((!depth && args[i] === ',') || i === args.length) {
      const part = args.slice(start, i).trim()
      if (part) params.push(part.replace(/\s+[\w$]+$/, '').replace(/\s+/g, ''))
      start = i + 1
    }
  }
  return '(' + params.join(', ') + ')'
}
const java = provider(({ symbol: s, text, withSignature }) => {
  const type = s.kind === 'class' ? qualified(s) : owner(s)
  const name = join('.', jvmPackage(text), type)
  return s.kind === 'class'
    ? name
    : join('#', name, s.name + (withSignature && s.kind === 'function' ? signature(s.detail) : ''))
})
const kotlin = provider(({ symbol: s, text }) => join('.', jvmPackage(text), qualified(s)))
const cpp = provider(({ symbol: s }) => join('::', owner(s, '::'), s.name))
const rust = provider(({ symbol: s }) => {
  const mod = s.path
    .replace(/^src\//, '')
    .replace(/\.rs$/, '')
    .replace(/(^|\/)(lib|main|mod)$/, '')
    .replaceAll('/', '::')
  return join('::', 'crate', mod, owner(s, '::'), s.name)
})
const go = provider(({ symbol: s, text }) => {
  const receiver = text
    .slice(Math.max(0, s.from - 160), s.from)
    .match(/func\s*\(\s*(?:\w+\s+)?\*?(\w+)(?:\[[^\]]+\])?\s*\)\s*$/)?.[1]
  return join('.', text.match(/^\s*package\s+(\w+)/m)?.[1], receiver || s.owner, s.name)
})
const php = provider(({ symbol: s, text }) =>
  join('::', join('\\', text.match(/\bnamespace\s+([\w\\]+)/)?.[1], s.owner), s.name),
)
const script = plainReferences
const providers: Record<string, ReferenceProvider> = {
  Java: java,
  Kotlin: kotlin,
  Python: python,
  TypeScript: script,
  JavaScript: script,
  JSX: script,
  TSX: script,
  C: cpp,
  'C++': cpp,
  Rust: rust,
  Go: go,
  PHP: php,
}
export function referenceProvider(id: string) {
  return providers[id] ?? plainReferences
}

// Some plugins only provide a token stream. Only claim symbols on recognizable declarations.
export function declaredSymbol(path: string, text: string, position: number): SymbolInfo | undefined {
  const start = text.lastIndexOf('\n', position - 1) + 1
  const line = text.slice(start).split('\n', 1)[0]
  const match = line.match(
    /\b(class|struct|interface|trait|enum|fun|function|def|fn|type|const|let|var|val)\s+[$&]?([A-Za-z_]\w*)/,
  )
  if (!match) return
  const from = start + match.index! + match[0].lastIndexOf(match[2]),
    to = from + match[2].length
  if (position < from || position > to) return
  const kind = /class|struct|interface|trait|enum|type/.test(match[1])
    ? 'class'
    : /fun|fn|def/.test(match[1])
      ? 'function'
      : 'variable'
  let owner: string | undefined
  if (kind !== 'class') {
    const prefix = text.slice(0, start)
    const block = [...prefix.matchAll(/\b(?:class|interface|struct|trait)\s+(\w+)[^{]*\{/g)].at(-1)
    if (block) {
      const scope = prefix.slice(block.index)
      if (scope.split('{').length > scope.split('}').length) owner = block[1]
    }
  }
  return { path, from, to, name: match[2], kind, owner }
}
