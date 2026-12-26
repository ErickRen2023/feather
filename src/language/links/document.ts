import { ext, fileName, parent, type SymbolInfo } from '../model'

export type Item = SymbolInfo & {
  key: string
  target?: string
  declaration?: boolean
  qualifier?: string
  inheritance?: string
}
export function normalize(base: string, relative: string) {
  if (/^([a-z][\w+.-]*:|\/\/)|[\0\\]/i.test(relative)) return
  const path = relative.startsWith('/') ? [] : base.split('/').filter(Boolean)
  for (const p of relative.split('/')) {
    if (p === '..') {
      if (!path.length) return
      path.pop()
    } else if (p && p !== '.') path.push(p)
  }
  return path.join('/')
}
export function unescapePath(path: string) {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}
export function typeOf(path: string) {
  const name = fileName(path)
  if (/^Dockerfile(?:\.|$)/i.test(name)) return 'docker'
  if (/^(Gemfile|Rakefile)$/.test(name)) return 'rb'
  if (/^\.(?:bashrc|zshrc|profile)$/.test(name)) return 'sh'
  if (name === 'Pipfile') return 'toml'
  const suffix = ext(path)
  const groups: Record<string, string> = {
    markdown: 'md',
    mkd: 'md',
    htm: 'html',
    jsonc: 'json',
    map: 'json',
    yml: 'yaml',
    svg: 'xml',
    xsl: 'xml',
    xsd: 'xml',
    mysql: 'sql',
    bash: 'sh',
    ksh: 'sh',
    zsh: 'sh',
    kts: 'kt',
    phtml: 'php',
    swiftinterface: 'swift',
  }
  return groups[suffix] ?? suffix
}
export const languages = new Set(['kt', 'cs', 'swift', 'php', 'lua', 'rb', 'sh'])
export const markup = new Set([
  'html',
  'css',
  'scss',
  'xml',
  'json',
  'yaml',
  'toml',
  'docker',
  'md',
  'sql',
])
export class Document {
  lang: string
  dir: string
  symbols: Item[] = []
  uses: Item[] = []
  imports = new Map<string, string>()
  namespace = ''
  paths: string[] = []
  constructor(
    readonly path: string,
    readonly text: string,
  ) {
    this.lang = typeOf(path)
    this.dir = parent(path)
  }
  add(from: number, name: string, kind: string, key: string, decl = false, owner?: string) {
    const item: Item = {
      path: this.path,
      from,
      to: from + name.length,
      name,
      kind,
      key,
      owner,
      declaration: decl,
    }
    if (from >= 0 && name && this.symbols.length + this.uses.length < 30000)
      (decl ? this.symbols : this.uses).push(item)
    return item
  }
  link(from: number, name: string, target = name) {
    const last = this.uses.at(-1)
    if (last?.target === target && last.from === from) return last
    const item = this.add(from, name, 'file', 'file')
    item.target = target
    return item
  }
  // Match a capture at its exact location, even when another capture has the
  // same spelling. All offsets are JavaScript string offsets, never byte counts.
  each(
    re: RegExp,
    fn: (m: RegExpExecArray, start: (group: number) => number) => void,
    source = this.text,
    base = 0,
  ) {
    const regex = new RegExp(re.source, re.flags + 'd')
    for (const m of source.matchAll(regex)) {
      if (this.uses.length + this.symbols.length >= 30000) break
      fn(m, (i) => base + (m.indices?.[i]?.[0] ?? -1))
    }
  }
}
export const blank = (s: string) => s.replace(/[^\n]/g, ' ')
