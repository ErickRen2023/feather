import { family, fileName, parent } from '../language/model'
import { normalize, unescapePath, typeOf } from '../language/links/document'
import type { Entry } from './storage'

// These paths are candidates for *reading*, never matches for navigation.
// The language provider still has to prove the binding on the resulting data.
export function dependencyPath(path: string) {
  return /(^|\/)(?:third_party|vcpkg_installed|lua_modules|\.build\/checkouts|vendor)\//.test(path)
}
// Tool caches and dependencies remain browsable, but their bundled samples
// must not create projects. Match directory components, not dotfiles.
export function projectFile(path: string) {
  return (
    !dependencyPath(path) && !/(^|\/)(?:\.[^/]+|node_modules|target|dist|build|testdata)\//.test(path)
  )
}
export function candidates(
  path: string,
  text: string,
  pos: number,
  entries: Entry[],
  documents: Map<string, string>,
) {
  const dir = parent(path),
    lang = typeOf(path)
  const exact = new Set<string>(),
    names = new Set<string>(),
    prefixes = new Set<string>()
  const line = text.slice(
    text.lastIndexOf('\n', pos - 1) + 1,
    text.indexOf('\n', pos) === -1 ? undefined : text.indexOf('\n', pos),
  )
  const hints = line + '\n' + text.slice(0, 64000)
  const focus =
    (text.slice(Math.max(0, pos - 80), pos).match(/\w*$/)?.[0] ?? '') +
    (text.slice(pos, pos + 80).match(/^\w*/)?.[0] ?? '')
  if (focus) names.add(focus)
  const add = (name: string) => {
    if (name.length > 512 || !name || /[$\x60*?]/.test(name)) return
    for (const base of [dir, '']) {
      const candidate = normalize(base, name)
      if (candidate) exact.add(candidate)
    }
  }
  for (const m of hints.matchAll(
    /(?:["'<(]|(?:source|\.|COPY|ADD)\s+)([^"'<>();\n]{1,512})(?:["'>)]|\s|$)/gm,
  )) {
    const name = unescapePath(m[1].split('#')[0].trim())
    add(name)
    if (lang === 'lua') {
      const module = name.replaceAll('.', '/')
      add(module + '.lua')
      add(module + '/init.lua')
      names.add(fileName(module))
    }
    if (lang === 'rb') add(name + '.rb')
    if (lang === 'scss' || lang === 'css') {
      add(name + '.scss')
      add(name + '.css')
      add((parent(name) ? parent(name) + '/' : '') + '_' + fileName(name) + '.scss')
    }
    if (family(path) === 'go') prefixes.add('/' + name.replace(/^[^/]+\/[^/]+\//, '') + '/')
    if (exact.size >= 200) break
  }
  for (const m of hints.matchAll(/\b(?:from|import|use|mod|require)\s+([\w.\\:/-]+)/g)) {
    const name = m[1].replace(/\.|::|\\/g, '/')
    for (const part of name.split('/').slice(-2)) if (part) names.add(part)
    if (family(path) === 'py') {
      add(name + '.py')
      add(name + '/__init__.py')
    }
    if (lang === 'rs') {
      add(name + '.rs')
      add(name + '/mod.rs')
    }
  }
  for (const token of line.match(/[A-Z]\w*|\w+(?=::)/g) ?? []) names.add(token)
  const options: { entry: Entry; rank: number }[] = []
  for (const entry of entries) {
    const p = entry.path
    if (
      entry.folder ||
      path === p ||
      entry.size > 5 * 1024 * 1024 ||
      (documents.has(p) && documents.get(p)!.length <= 500000)
    )
      continue
    if (exact.has(p)) {
      options.push({ entry, rank: 0 })
      continue
    }
    const suffix = typeOf(p)
    if (
      family(path) !== family(p) &&
      lang !== suffix &&
      !(['kt', 'java'].includes(lang) && ['kt', 'java'].includes(suffix)) &&
      !(['html', 'css', 'scss'].includes(lang) && ['css', 'scss'].includes(suffix))
    )
      continue
    const base = fileName(p).replace(/\.[^.]+$/, '')
    if (
      names.has(base) ||
      (names.has(base.slice(1)) && base.startsWith('_')) ||
      [...prefixes].some((d) => ('/' + p).includes(d))
    )
      options.push({ entry, rank: 1 })
    else if (lang === 'sql' && /migrat|schema|ddl/i.test(p)) options.push({ entry, rank: 2 })
    else if (parent(p) === dir && entry.size > 350000) options.push({ entry, rank: 3 })
  }
  let bytes = 0
  return options
    .sort((a, b) => a.rank - b.rank || a.entry.size - b.entry.size)
    .filter(({ entry }) => {
      if (bytes + entry.size > 8 * 1024 * 1024) return false
      bytes += entry.size
      return true
    })
    .slice(0, 12)
    .map(({ entry }) => entry.path)
}
