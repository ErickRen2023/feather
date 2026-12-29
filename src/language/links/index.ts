import { type Location, type SymbolInfo, fileName, localCandidate } from '../model'
import { Document, type Item, markup, languages, normalize, typeOf, unescapePath } from './document'
import { readMarkup, slug } from './markup'
import { readCode } from './code'

const contains = (h: Location, pos: number) => h.from <= pos && pos <= h.to
const same = (a: Location, b: Location) => a.path === b.path && a.from === b.from
const matchTable = (actual: string, expected: string) =>
  actual === expected || (!expected.includes('.') && actual.endsWith('.' + expected))
const preferred = <T>(list: T[], test: (o: T) => boolean) => {
  const matches = list.filter(test)
  return matches.length ? matches : list
}
function variants(d: Document, target: string) {
  const names = [target]
  if (d.lang === 'scss' || d.lang === 'css') {
    const parts = target.split('/'),
      name = parts.pop()
    for (const file of [target, [...parts, '_' + name].join('/')])
      names.push(file, file + '.scss', file + '.css')
    names.push(target + '/_index.scss')
  }
  if (d.lang === 'rb') names.push(target + '.rb', 'lib/' + target + '.rb')
  if (d.lang === 'lua')
    names.push(
      ...d.paths.map((p) => p.replace('?', target)),
      target + '.lua',
      target + '/init.lua',
      'lua/' + target + '.lua',
      'src/' + target + '.lua',
    )
  if (d.lang === 'xml') names.push(target + '/pom.xml')
  return names
}
function localPaths(d: Document, target: string) {
  const files = new Set<string>()
  for (const variant of variants(d, target)) {
    const relative = normalize(d.dir, variant)
    if (relative) files.add(relative)
    if (['lua', 'rb', 'docker', 'sh'].includes(d.lang)) {
      const root = normalize('', variant)
      if (root) files.add(root)
    }
  }
  return [...files]
}
const supports = (lang: string) => markup.has(lang) || languages.has(lang) || lang === 'java'
export class LinkIndex {
  private cache = new Map<string, Document>()
  private declarations = new Map<string, Item[]>()
  constructor(private files: Map<string, string>) {}
  clear(path: string) {
    this.cache.delete(path)
    this.declarations.clear()
  }
  get(path: string) {
    const text = this.files.get(path) ?? ''
    const previous = this.cache.get(path)
    if (previous?.text === text) return previous
    const d = new Document(path, text)
    if (markup.has(d.lang)) readMarkup(d)
    if (languages.has(d.lang) || d.lang === 'java') readCode(d)
    this.cache.set(path, d)
    return d
  }
  private *related(d: Document) {
    for (const path of this.files.keys()) {
      const lang = typeOf(path)
      if (!supports(lang)) continue
      if (
        d.lang === lang ||
        (['java', 'kt'].includes(d.lang) && ['java', 'kt'].includes(lang)) ||
        (markup.has(lang) && markup.has(d.lang))
      )
        yield this.get(path)
    }
  }
  private filesFor(d: Document, target: string) {
    const paths = localPaths(d, target)
    const first = paths.find((p) => this.files.has(p))
    if (first) return [first]
    if (d.lang === 'rb' || d.lang === 'lua')
      return [...this.files.keys()].filter((p) => paths.some((q) => p.endsWith('/' + q)))
    return []
  }
  private links(d: Document, use: Item): SymbolInfo[] {
    const raw = use.target!
    if (d.lang === 'sh' && /[$\x60*?]/.test(raw)) return []
    const split = raw.indexOf('#')
    const name = unescapePath((split < 0 ? raw : raw.slice(0, split)).split('?')[0])
    const anchor = split < 0 ? '' : unescapePath(raw.slice(split + 1))
    const paths = name ? this.filesFor(d, name) : [d.path]
    return paths.flatMap((path) => this.anchor(path, anchor))
  }
  anchor(path: string, anchor: string): SymbolInfo[] {
    if (!anchor) return [{ path, from: 0, to: 0, name: fileName(path), kind: 'file' }]
    const doc = this.get(path)
    const heading = doc.lang === 'md' ? 'anchor:' + slug(anchor) : undefined
    return doc.symbols.filter(
      (s) => s.key === 'json:' + anchor || s.key === 'anchor:' + anchor || s.key === heading,
    )
  }
  private resolve(d: Document, use: Item): SymbolInfo[] {
    if (use.declaration) return [use]
    if (use.target !== undefined) return this.links(d, use)
    let found = this.declarations.get(use.key)
    if (!found) {
      found = []
      for (const doc of this.related(d))
        for (const decl of doc.symbols) if (decl.key === use.key) found.push(decl)
      if (this.declarations.size > 2000) this.declarations.clear()
      this.declarations.set(use.key, found)
    }
    if (!found.length) return []
    // The declaration cache is shared by Java and Kotlin. Apply visibility
    // at lookup time so the first caller cannot widen a later caller's scope.
    if (d.lang === 'java') found = found.filter((s) => localCandidate(d.path, s.path))
    if (use.kind === 'class' && !use.owner)
      found = preferred(found, (s) => !['function', 'variable'].includes(s.kind))
    if (d.lang === 'sql')
      return found.filter(
        (s) => !use.owner || use.owner.split('|').some((name) => matchTable(s.owner!, name)),
      )
    if (use.key.startsWith('env:') || use.key.startsWith('stage:') || use.key.startsWith('yaml:'))
      return found.filter((s) => s.path === d.path && s.from < use.from).slice(-1)
    if (use.key.startsWith('sh:')) {
      const local = found.filter((s) => s.path === d.path && s.from < use.from)
      if (local.length) return local.slice(-1)
      const linked = new Set<string>()
      const queue = [d]
      while (queue.length && linked.size < 100) {
        const doc = queue.shift()!
        for (const item of doc.uses)
          if (item.target)
            for (const path of this.filesFor(doc, item.target)) {
              if (!linked.has(path) && path !== d.path) {
                linked.add(path)
                queue.push(this.get(path))
              }
            }
      }
      return found.filter((s) => linked.has(s.path))
    }
    if (markup.has(d.lang)) {
      const imported = use.qualifier && d.imports.get(use.qualifier)
      if (use.qualifier && !imported) return []
      if (imported) {
        const sources = this.filesFor(d, imported)
        return found.filter((s) => sources.includes(s.path))
      }
      const local = found.filter((s) => s.path === d.path)
      if (local.length) return local
      const xsd = use.key.startsWith('xsd:')
      if (xsd || use.key.startsWith('css:') || use.key.startsWith('mixin:')) {
        const imports = d.uses.filter(
          (s) =>
            s.target &&
            (xsd
              ? /\.xsd$/i.test(s.target)
              : d.lang !== 'html' || /\.s?css(?:[?#].*)?$/i.test(s.target)),
        )
        if (imports.length) {
          const sources = imports.flatMap((s) => this.filesFor(d, s.target!.split(/[?#]/)[0]))
          return found.filter((s) => sources.includes(s.path))
        }
      }
      return found
    }
    if (d.lang === 'lua' && use.qualifier) {
      const path = d.imports.get(use.owner ?? '')
      if (path) return found.filter((s) => this.filesFor(d, path).includes(s.path))
    }
    const qualifier = use.qualifier
    const binding = (s: Item) =>
      [this.get(s.path).namespace, s.kind === 'function' ? s.owner : s.name].filter(Boolean).join('.')
    if (qualifier) {
      if (qualifier.includes('.')) {
        const exact = found.filter(
          (s) => binding(s) === qualifier || binding(s) + '.' + s.name === qualifier,
        )
        if (exact.length || d.lang !== 'php' || !use.owner) return exact
      }
      if (use.owner) {
        const matching = qualifier.includes('.') ? [] : found.filter((s) => s.owner === use.owner)
        if (!matching.length && d.lang === 'php') {
          // A class may use a trait or inherit a method.
          const owner = [...this.related(d)]
            .flatMap((doc) => doc.symbols)
            .filter(
              (s) =>
                s.name === use.owner &&
                s.kind === 'class' &&
                (!qualifier.includes('.') || binding(s) === qualifier),
            )
          return found.filter(
            (s) =>
              s.owner &&
              owner.some(
                (c) =>
                  c.inheritance?.split('|').includes(s.owner!) || this.get(c.path).imports.has(s.owner!),
              ),
          )
        }
        found = matching
      }
    }
    if (d.lang === 'lua' || d.lang === 'rb') {
      const linked = d.uses.flatMap((u) => (u.target ? this.filesFor(d, u.target) : []))
      found = found.filter((s) => linked.includes(s.path) || s.path === d.path)
    }
    if (d.lang === 'kt' || d.lang === 'java' || d.lang === 'cs' || d.lang === 'php') {
      const namespaces = new Set([d.namespace, ...d.imports.values()])
      if (d.lang === 'kt')
        for (const name of [
          'kotlin',
          'kotlin.collections',
          'kotlin.io',
          'kotlin.ranges',
          'kotlin.sequences',
          'kotlin.text',
          'kotlin.comparisons',
          'kotlin.annotation',
          'kotlin.jvm',
          'java.lang',
        ])
          namespaces.add(name)
      found = found.filter(
        (s) =>
          namespaces.has(this.get(s.path).namespace) || namespaces.has(binding(s)) || s.path === d.path,
      )
    }
    if (use.owner) found = preferred(found, (s) => s.owner === use.owner)
    if (use.kind === 'variable' && !use.owner)
      found = found.filter((s) => s.path === d.path && s.from < use.from).slice(-1)
    return preferred(found, (s) => s.path === d.path)
  }
  definitions(path: string, pos: number): SymbolInfo[] | undefined {
    const lang = typeOf(path)
    if (!supports(lang)) return
    const d = this.get(path)
    const use =
      d.uses.find((item) => contains(item, pos)) ?? d.symbols.find((item) => contains(item, pos))
    if (!use) return []
    return this.resolve(d, use)
  }
  references(path: string, pos: number, localOnly = false): Location[] {
    const origin = this.get(path)
    const defs = this.definitions(path, pos)
    if (defs?.length !== 1) return []
    const target = defs[0]
    const uses: Location[] = []
    for (const doc of this.related(this.get(target.path))) {
      if (!localCandidate(path, doc.path)) continue
      if (localOnly && doc.path !== origin.path) continue
      for (const use of doc.uses) {
        if ('key' in target && use.key !== target.key && !use.target) continue
        if (!('key' in target) && !use.target) continue
        const hits = this.resolve(doc, use)
        if (hits.length === 1 && same(hits[0], target))
          uses.push({ path: doc.path, from: use.from, to: use.to })
        if (uses.length >= 500) return uses
      }
    }
    return uses
  }
  implementations(path: string, pos: number) {
    const definitions = this.definitions(path, pos)
    if (definitions?.length !== 1) return []
    const s = definitions[0],
      method = s.kind === 'function',
      base = method ? s.owner : s.name
    if (!base) return []
    const hits: SymbolInfo[] = []
    for (const d of this.related(this.get(path))) {
      if (!localCandidate(path, d.path)) continue
      for (const candidate of d.symbols) {
        if (!candidate.inheritance?.split('|').includes(base)) continue
        const namespace = this.get(s.path).namespace
        if (
          namespace &&
          d.namespace !== namespace &&
          !d.imports.has(base) &&
          ![...d.imports.values()].includes(namespace)
        )
          continue
        if (!method) hits.push(candidate)
        else hits.push(...d.symbols.filter((t) => t.owner === candidate.name && t.name === s.name))
      }
    }
    return hits
  }
}
