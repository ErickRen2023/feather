import type { Message } from '../i18n'
import { ext, family, fileName, localCandidate, type Location } from './model'
import type { ProjectIndex } from './indexer'
import type { ScriptService } from './typescript'

export type RelatedScope = 'all' | 'symbols' | 'files'
export type RelatedHit = Location & {
  relation?: Message
  preview?: string
  line?: number
  column?: number
}
function stem(path: string) {
  return fileName(path)
    .replace(/\.[^.]+$/, '')
    .replace(/^test_/i, '')
    .replace(/([._-]?(?:test|tests|spec|impl|stories|component|module))$/i, '')
    .toLowerCase()
}
function testFile(path: string) {
  return /(^|\/)(__tests__|tests?|test_)|[._-](spec|test|tests)\.|Test\./i.test(path)
}
export function relatedLocations(
  index: ProjectIndex,
  path: string,
  pos: number,
  scope: RelatedScope,
  ts?: ScriptService,
) {
  const hits: RelatedHit[] = []
  const seen = new Set<string>()
  function add(hit: Location, relation: Message) {
    if (hit.path === path && hit.from <= pos && pos <= hit.to) return
    const key = hit.path + ':' + hit.from
    if (seen.has(key)) return
    seen.add(key)
    hits.push({ ...hit, relation })
  }
  if (scope !== 'files') {
    const defs = ts ? ts.locations(path, pos, false) : index.definitions(path, pos)
    for (const d of defs) add(d, 'related.definition')
    if (ts) {
      for (const d of ts.implementations(path, pos)) add(d, 'related.implementation')
    } else {
      const token = index.token(path, pos)
      if (token)
        for (const file of index.related(path)) {
          for (const s of file.symbols)
            if (s.name === token.name && (s.kind === 'function' || s.kind === 'class'))
              add(s, 'related.sameName')
        }
    }
    const refs = ts ? ts.locations(path, pos, true) : index.references(path, pos)
    for (const r of refs) add(r, testFile(r.path) ? 'related.test' : 'nav.references')
  }
  if (scope !== 'symbols') {
    const name = stem(path)
    for (const file of index.contents.keys()) {
      if (
        !name ||
        file === path ||
        !localCandidate(path, file) ||
        stem(file) !== name ||
        hits.some((h) => h.path === file)
      )
        continue
      const pair = family(file) === family(path)
      const component =
        /^(js|css|less|scss|html|vue|svelte)$/.test(family(path)) &&
        /^(js|css|less|scss|html|vue|svelte)$/.test(family(file))
      if (!pair && !component) continue
      const relation = testFile(file)
        ? 'related.test'
        : testFile(path)
          ? 'related.source'
          : /^(h|hpp|hh|hxx)$/.test(ext(file))
            ? 'related.header'
            : 'related.file'
      add({ path: file, from: 0, to: 0 }, relation)
    }
  }
  return hits.slice(0, 500)
}
