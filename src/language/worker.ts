import { pythonConfig } from './pythonConfig'
import { validate } from './validation'
import { prepareParser } from './parsers'
import { ProjectIndex } from './indexer'
import {
  family,
  isScript,
  type PythonEnvironment,
  type Change,
  type Request,
  type RequestMap,
} from './model'
import type { ScriptService } from './typescript'

import { relatedLocations, type RelatedScope } from './related'
import { declaredSymbol } from './references'
const index = new ProjectIndex()
let python: Promise<import('./python').PythonService> | undefined
let environment: PythonEnvironment | undefined
function resetPython() {
  void python?.then(
    (s) => s.dispose(),
    () => {},
  )
  python = undefined
}
function service() {
  return (python ??= import('./python').then((m) => new m.PythonService(index, environment)))
}
async function checkPython(path: string) {
  const diagnostics = await Promise.allSettled([service().then((s) => s.issues(path)), import('./ruff')])
  const [py, ruff] = diagnostics
  const issues = py.status === 'fulfilled' ? py.value : []
  let lint = false
  if (ruff.status === 'fulfilled') {
    try {
      issues.push(
        ...(await ruff.value.lint(path, index.contents.get(path) ?? '', py.status === 'rejected')),
      )
      lint = true
    } catch {
      /* Type diagnostics remain available even if WebAssembly is disabled. */
    }
  }
  const check = py.status === 'rejected' ? 'failed' : !lint || environment?.partial ? 'partial' : 'ready'
  return { issues, check } as const
}
let scripts: ScriptService | undefined
let loading: Promise<ScriptService> | undefined
async function answer({ action, path, pos, query }: Request): Promise<RequestMap[keyof RequestMap]> {
  if (action === 'anchor') return index.links.anchor(path, query ?? '')[0]
  if (action === 'symbols') {
    const external = (p: string) => p.includes(':/') || p.split('/').includes('node_modules')
    const paths = [...index.contents.keys()]
      .filter((p) => query || !external(p))
      .sort((a, b) => Number(external(a)) - Number(external(b)))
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
  if (!isScript(path) || action === 'inspect' || action === 'outline' || action === 'resolve')
    await prepareParser(family(path))
  const isPython = family(path) === 'py'
  if (isPython) {
    if (action === 'format' || action === 'organize') {
      const text = index.contents.get(path)
      if (text === undefined) throw Error('Missing document')
      return (await import('./ruff')).format(
        path,
        text,
        Number(query) || 4,
        action === 'organize',
        pythonConfig(index.contents, environment?.module).ruff,
      )
    }
    if (action === 'inspect')
      return {
        symbols: index.get(path).symbols.filter((s) => s.kind !== 'parameter'),
        ...(await checkPython(path)),
      }
    if (action === 'source') return (await service()).source(path)
    if (action === 'rename') return (await service()).rename(path, pos, query ?? '')
    if (action !== 'outline') {
      try {
        const py = await service()
        if (action === 'signature') return await py.signature(path, pos)
        if (action === 'highlight') return await py.highlight(path, pos)
        if (action === 'complete') return await py.complete(path, pos)
        if (action === 'hover') return await py.hover(path, pos)
        if (action === 'definition' || action === 'references' || action === 'implementation')
          return await py.locations(action, path, pos)
        if (action === 'resolve') {
          const defs = await py.locations('definition', path, pos)
          if (defs.length === 1)
            return index.get(defs[0].path).symbols.find((s) => s.from === defs[0].from)
        }
        if (action === 'related' && query !== 'files') {
          const [defs, refs, impl] = await Promise.all(
            (['definition', 'references', 'implementation'] as const).map((op) =>
              py.locations(op, path, pos),
            ),
          )
          const hits = [
            ...defs.map((h) => ({ ...h, relation: 'related.definition' as const })),
            ...impl.map((h) => ({ ...h, relation: 'related.implementation' as const })),
            ...refs.map((h) => ({ ...h, relation: 'nav.references' as const })),
            ...(query === 'symbols' ? [] : relatedLocations(index, path, pos, 'files')),
          ]
          return hits.filter(
            (h, i) =>
              !(h.path === path && h.from <= pos && pos <= h.to) &&
              hits.findIndex((t) => t.path === h.path && t.from === h.from) === i,
          )
        }
      } catch {
        /* Retain local editing when the optional language server cannot start. */
      }
    }
  }
  const ts = isScript(path)
    ? await (loading ??= import('./typescript').then(
        (m) => (scripts = new m.ScriptService(index.contents)),
      ))
    : undefined
  if (ts) await ts.prepare()
  switch (action) {
    case 'dependencies':
      return ts!.plan(path, query, !!pos)
    case 'signature':
      return ts?.signature(path, pos)
    case 'source':
      return ts?.source(path) ?? index.contents.get(path)
    case 'highlight':
      return ts?.highlight(path, pos) ?? index.highlight(path, pos)
    case 'rename':
      return []
    case 'format':
    case 'organize':
      throw Error('Unsupported language')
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
      const diagnostics = ts?.issues(path) ?? (await validate(path, index.contents.get(path) ?? ''))
      return {
        symbols,
        issues: diagnostics ?? file.issues ?? [],
        check: diagnostics ? 'ready' : ['cpp', 'rs', 'java'].includes(family(path)) ? 'partial' : 'off',
      }
    }
    case 'implementation':
      return ts?.implementations(path, pos) ?? index.links.implementations(path, pos)
    case 'definition':
    case 'references': {
      if (ts) return ts.locations(path, pos, action === 'references')
      return action === 'references' ? index.references(path, pos) : index.definitions(path, pos)
    }
    case 'hover': {
      if (ts) return ts.hover(path, pos)
      const defs = index.definitions(path, pos)
      const info = defs.length === 1 ? defs[0] : undefined
      if (!info) return ''
      const source = index.contents.get(info.path) ?? ''
      const start = source.lastIndexOf('\n', info.from - 1) + 1
      const line = source
        .slice(
          start,
          source.indexOf('\n', info.from) === -1 ? undefined : source.indexOf('\n', info.from),
        )
        .trim()
        .slice(0, 300)
      const preceding = source
        .slice(Math.max(0, start - 1000), start)
        .match(/(?:[ \t]*(?:\/\/\/?|#|---)\s?[^\n]*\n)+$/)?.[0]
        ?.trim()
      return [line || info.name, preceding, info.path].filter(Boolean).join('\n')
    }
  }
}

self.onmessage = ({
  data,
}: {
  data: Request | Change | { environment: PythonEnvironment } | { forget: string[] }
}) => {
  if ('forget' in data) {
    if (data.forget.some((p) => family(p) === 'py' || /(pyproject\.toml|pyrightconfig\.json)$/.test(p)))
      resetPython()
    for (const path of data.forget) {
      index.contents.delete(path)
      index.files.delete(path)
      index.links.clear(path)
    }
    // A package manifest can be evicted together with its declarations.
    scripts?.forget(data.forget.filter((path) => isScript(path) || family(path) === 'json'))
  } else if ('environment' in data) {
    environment = data.environment
    resetPython()
  } else if ('text' in data) {
    if (/(^|\/)(pyproject\.toml|pyrightconfig\.json)$/.test(data.path)) resetPython()
    index.update(data.path, data.text)
    scripts?.update(data.path, data.text)
  } else {
    answer(data)
      .then((result) => self.postMessage({ id: data.id, result }))
      .catch((error) => self.postMessage({ id: data.id, error: String(error) }))
  }
}

self.postMessage({ ready: true })
