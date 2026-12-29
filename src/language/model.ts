export const fileName = (path: string) => path.split('/').pop()!
export const parent = (path: string) => path.split('/').slice(0, -1).join('/')
// Virtual sources have opaque root IDs. Keep them in storage and history only.
export function sourceLabel(path: string) {
  if (path.startsWith('go:/')) {
    const [, kind, , ...tail] = path.split('/')
    return [kind === 'sdk' ? 'Go SDK' : 'Go Modules', ...tail].join('/')
  }
  if (path.startsWith('external:/'))
    return path
      .split('/')
      .filter((_, i) => i !== 0 && i !== 2)
      .join('/')
  if (path.startsWith('py:/')) return 'Python/' + path.slice(4)
  return path
}
export const ext = (path: string) => fileName(path).split('.').pop()!.toLowerCase()

const families: Record<string, string> = {}
for (const [family, suffixes] of Object.entries({
  md: 'md markdown mkd',
  js: 'ts tsx js jsx mjs cjs mts cts',
  cpp: 'c cc cpp c++ cxx ino h hpp hxx hh',
  py: 'py pyw pyi',
  java: 'java',
  go: 'go',
  rs: 'rs',
}))
  for (const suffix of suffixes.split(' ')) families[suffix] = family
export const family = (path: string) => families[ext(path)] ?? ext(path)

// Keep Java library snapshots available inside their own editor. Cross-file
// attachment lookups must go through javac with the caller's classpath.
export function localCandidate(origin: string, candidate: string) {
  return origin === candidate || !candidate.includes(':/') || family(origin) !== 'java'
}

export const isScript = (path: string) => ['js', 'vue'].includes(family(path))
export type Location = { path: string; from: number; to: number }
export type SymbolInfo = Location & {
  name: string
  kind: string
  detail?: string
  scope?: [number, number]
  /** End of the declaration body, distinct from the name's visibility scope. */
  bodyEnd?: number
  typeRef?: Location & { name: string }
  owner?: string
  qualifiers?: string[]
}
export type Edit = { from: number; to: number; insert: string }
export type Signature = { label: string; active?: [number, number]; documentation?: string }
export type Suggestion = {
  label: string
  type: string
  detail?: string
  boost?: number
  info?: string
  insert?: string
  extra?: Edit[]
}
export const pythonPath = (path: string) => path.replace(/^py:\/env\/[^/]+\//, 'py:/')
export const pythonScope = (path: string) =>
  path.startsWith('py:/env/') ? decodeURIComponent(path.split('/')[2]) : ''
export type PythonEnvironment = {
  module?: string
  exclude?: string[]
  version?: string
  files: Record<string, string>
  modules: string[]
  partial?: boolean
}
export type CheckState = 'off' | 'checking' | 'ready' | 'failed' | 'partial'
export type Issue = {
  from: number
  to: number
  message: string
  severity: 'error' | 'warning'
  fix?: { label: string; edits: Edit[] }
}
// Cache language-neutral data in the worker and translate when presenting diagnostics.
export type LocalProblem = Omit<Issue, 'message'> &
  (
    | { code: 'java.syntax' | 'syntax.invalid' }
    | { code: 'java.incompatible'; actual: string; expected: string }
  )
export type RequestMap = {
  anchor: Location | undefined
  related: import('./related').RelatedHit[]
  resolve: SymbolInfo | undefined
  definition: Location[]
  references: Location[]
  implementation: Location[]
  complete: Suggestion[]
  signature: Signature | undefined
  highlight: Location[]
  rename: { path: string; before: string; edits: Edit[] }[]
  source: string | undefined
  dependencies: import('./scriptGraph').ScriptPlan
  format: string
  organize: string
  inspect: { check?: CheckState; symbols: SymbolInfo[]; issues: (Issue | LocalProblem)[] }
  outline: SymbolInfo[]
  hover: string
  symbols: SymbolInfo[]
}
export type Action = keyof RequestMap
export type Request = { id: number; action: Action; path: string; pos: number; query?: string }
export type Change = { path: string; text: string }
