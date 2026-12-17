import { prepareParser } from './parsers'
import { ProjectIndex } from './indexer'
import { family, type Change, type Request, type RequestMap } from './model'
import type { ScriptService } from './typescript'

import { relatedLocations, type RelatedScope } from './related'
import { declaredSymbol } from './references'
const index = new ProjectIndex()
let scripts: ScriptService | undefined
let loading: Promise<ScriptService> | undefined
async function answer({ action, path, pos, query }: Request): Promise<RequestMap[keyof RequestMap]> {
  if (action === 'symbols') {
    const paths = [...index.contents.keys()]
    await Promise.all([...new Set(paths.map(family))].map(prepareParser))
    const matches = []
    for (const file of paths)
      for (const s of index.get(file).symbols) {
        if (s.kind !== 'parameter' && s.name.toLowerCase().includes(query?.toLowerCase() ?? ''))
          matches.push(s)
        if (matches.length >= 100) return matches
      }
    return matches
  }
  if (family(path) !== 'js' || action === 'inspect' || action === 'outline' || action === 'resolve')
    await prepareParser(family(path))
  const ts =
    family(path) === 'js'
      ? await (loading ??= import('./typescript').then(
          (m) => (scripts = new m.ScriptService(index.contents)),
        ))
      : undefined
  switch (action) {
    case 'related':
      return relatedLocations(index, path, pos, query as RelatedScope, ts)
    case 'resolve': {
      const declarations = ts ? undefined : index.definitions(path, pos)
      // Overloads have one copyable method name even when the exact signature is ambiguous.
      if (declarations && declarations.length > 1 && family(path) === 'java' && query !== 'signature') {
        const first = declarations[0]
        if (
          declarations.every(
            (s) =>
              s.kind === 'function' &&
              s.path === first.path &&
              s.owner === first.owner &&
              s.qualifiers?.join('.') === first.qualifiers?.join('.'),
          )
        )
          return first
      }
      const defs = declarations ?? ts!.locations(path, pos, false)
      const target = defs.length === 1 ? defs[0] : { path, from: pos }
      const text = index.contents.get(target.path) ?? ''
      return (
        index.get(target.path).symbols.find((s) => s.from <= target.from && target.from <= s.to) ??
        declaredSymbol(target.path, text, target.from)
      )
    }
    case 'complete':
      return ts ? ts.complete(path, pos) : index.complete(path, pos)
    case 'outline':
    case 'inspect': {
      const file = index.get(path)
      const declarations = file.symbols.filter((s) => s.kind !== 'parameter')
      const symbols = ts ? ts.outline(path, declarations) : declarations
      if (action === 'outline') return symbols
      return { symbols, issues: ts?.issues(path) ?? file.issues ?? [] }
    }
    case 'definition':
    case 'references': {
      if (ts) return ts.locations(path, pos, action === 'references')
      return action === 'references' ? index.references(path, pos) : index.definitions(path, pos)
    }
    case 'hover': {
      if (ts) return ts.hover(path, pos)
      const info = index.definitions(path, pos)[0]
      return info ? info.kind + ' ' + info.name + (info.detail ?? '') + ' · ' + info.path : ''
    }
  }
}

self.onmessage = ({ data }: { data: Request | Change }) => {
  if ('text' in data) {
    index.update(data.path, data.text)
    scripts?.update(data.path, data.text)
  } else {
    answer(data)
      .then((result) => self.postMessage({ id: data.id, result }))
      .catch((error) => self.postMessage({ id: data.id, error: String(error) }))
  }
}

self.postMessage({ ready: true })
