import ignore, { type Ignore } from 'ignore'
import type { WebSource } from './storage'
import { ignored, MAX_SIZE } from './filePolicy'
import { empty, fingerprint, PAGE, type Request, type Hit } from './searchModel'
import { normalized } from './text'

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function masks(source: string) {
  return source
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((p) => {
      const pattern =
        (p.includes('/') ? p.replace(/^\//, '') : '**/' + p) + (p.endsWith('/') ? '**' : '')
      return new RegExp(
        '^' +
          pattern
            .split(/(\*\*\/|\*\*|\*|\?)/)
            .map((part) => {
              if (part === '**/') return '(?:.*/)?'
              if (part === '**') return '.*'
              if (part === '*') return '[^/]*'
              if (part === '?') return '[^/]'
              return escape(part)
            })
            .join('') +
          '$',
        'u',
      )
    })
}

async function scan(q: Request, source: WebSource) {
  const pattern = new RegExp(q.regex ? q.query : escape(q.query), q.sensitive ? 'gmu' : 'gimu')
  const include = masks(q.include),
    exclude = masks(q.exclude)
  let batch = empty(),
    remaining = PAGE,
    last = performance.now(),
    sent = false
  const fail = (path: string) => {
    batch.failed++
    if (batch.errors.length < 5) batch.errors.push(path)
  }
  function flush(done = false) {
    if (
      done ||
      batch.files.length >= 512 ||
      (!sent && batch.files.length) ||
      performance.now() - last > 60
    ) {
      batch.done = done
      self.postMessage(batch)
      batch = empty()
      last = performance.now()
      sent = true
    }
  }
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  async function file(
    path: string,
    input: FileSystemFileHandle | File | string,
    skip = 0,
    hash?: string,
  ) {
    if (
      (q.directory && !path.startsWith(q.directory + '/')) ||
      (include.length && !include.some((p) => p.test(path))) ||
      exclude.some((p) => p.test(path))
    )
      return
    let text: string
    if (typeof input === 'string') text = input
    else {
      try {
        const f = input instanceof File ? input : await input.getFile()
        if (f.size > MAX_SIZE) {
          batch.large++
          return
        }
        const bytes = new Uint8Array(await f.arrayBuffer())
        if (bytes.includes(0)) {
          batch.binary++
          return
        }
        text = normalized(decoder.decode(bytes))
      } catch {
        fail(path)
        return
      }
    }
    batch.scanned++
    let count = 0,
      line = 1,
      lineStart = 0,
      pos = 0
    const hits: Hit[] = []
    for (const m of text.matchAll(pattern)) {
      const from = m.index,
        to = from + m[0].length
      if (
        q.word &&
        (/[\p{L}\p{N}_$]$/u.test(text.slice(Math.max(0, from - 2), from)) ||
          /^[\p{L}\p{N}_$]/u.test(text.slice(to, to + 2)))
      )
        continue
      if (++count <= skip || !remaining) continue
      for (; pos < from; pos++)
        if (text[pos] === '\n') {
          line++
          lineStart = pos + 1
        }
      const before = Array.from(text.slice(Math.max(lineStart, from - 28), from))
        .slice(-14)
        .join('')
      const after = Array.from(text.slice(to, to + 160).split('\n', 1)[0])
        .slice(0, 80)
        .join('')
      const matched = Array.from(m[0].slice(0, 200)).slice(0, 100).join('')
      hits.push({ from, to, line, column: from - lineStart + 1, before, matched, after })
      remaining--
    }
    if (count || hash) {
      const actual = await fingerprint(text)
      if (hash && actual !== hash) throw Error('stale')
      batch.files.push({ path, hash: actual, count, hits })
    }
    flush()
  }
  const rules = new Map<string, Ignore>()
  async function rule(dir: string, name: string, f: File | string) {
    try {
      if (typeof f !== 'string' && f.size > MAX_SIZE) throw Error()
      const matcher = rules.get(dir) ?? ignore({ ignorecase: false })
      matcher.add(typeof f === 'string' ? f : decoder.decode(await f.arrayBuffer()))
      rules.set(dir, matcher)
    } catch {
      fail(dir + name)
    }
  }
  function skip(path: string) {
    if (Object.hasOwn(q.buffers, path)) return true
    if (!rules.size) return false
    let dir = '',
      excluded = false
    for (const part of path.split('/')) {
      if (!part) break
      const rule = rules.get(dir)?.test(path.slice(dir.length))
      if (rule?.ignored) excluded = true
      if (rule?.unignored) excluded = false
      dir += part + '/'
    }
    return excluded
  }
  async function walk(dir: FileSystemDirectoryHandle, base = '') {
    if (!q.ignored)
      for (const name of ['.gitignore', '.ignore']) {
        try {
          await rule(base, name, await (await dir.getFileHandle(name)).getFile())
        } catch (e) {
          if ((e as DOMException).name !== 'NotFoundError') fail(base + name)
        }
      }
    try {
      for await (const child of dir.values()) {
        const path = base + child.name
        if (ignored.has(child.name) || skip(path + (child.kind === 'directory' ? '/' : ''))) continue
        if (child.kind === 'file') await file(path, child)
        else {
          if (
            q.directory &&
            !q.directory.startsWith(path + '/') &&
            !path.startsWith(q.directory + '/') &&
            q.directory !== path
          )
            continue
          if (child.name === 'env') {
            let environment = false
            for await (const c of child.values())
              if (c.name === 'pyvenv.cfg' || c.name === 'conda-meta') {
                environment = true
                break
              }
            if (environment) continue
          }
          await walk(child, path + '/')
        }
      }
    } catch {
      fail(base || '.')
    }
  }
  async function lookup(path: string) {
    if (Object.hasOwn(q.buffers, path)) return q.buffers[path]
    if (source instanceof Map) return source.get(path)
    if (source.kind === 'file') return source
    let dir = source
    const parts = path.split('/')
    for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p)
    return dir.getFileHandle(parts.at(-1)!)
  }
  if (q.targets) {
    for (const { path, hash, skip } of q.targets) {
      const f = await lookup(path)
      if (f == null) throw Error('stale')
      await file(path, f, skip, hash)
    }
  } else {
    for (const [path, text] of Object.entries(q.buffers)) await file(path, text)
    if (!q.open) {
      if (source instanceof Map) {
        if (!q.ignored)
          for (const [path, input] of source) {
            if (input != null && /(^|\/)\.(gitignore|ignore)$/.test(path)) {
              const dir = path.slice(0, path.lastIndexOf('/') + 1)
              await rule(dir, path.slice(dir.length), input)
            }
          }
        for (const [path, input] of source) if (input != null && !skip(path)) await file(path, input)
      } else if (source.kind === 'file') {
        if (!skip(source.name)) await file(source.name, source)
      } else await walk(source)
    }
  }
  flush(true)
}
self.onmessage = ({ data }: { data: { request: Request; source: WebSource } }) => {
  void scan(data.request, data.source).catch((e) => self.postMessage({ error: String(e) }))
}
self.postMessage({ ready: true })
