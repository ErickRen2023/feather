import { invoke } from '@tauri-apps/api/core'
import { tr, type Message } from '../i18n'
import { pluginFor } from '../language/plugins'
import type { Operation } from '../language/capabilities'
import type { Workbench } from './workbench'
import type { Dependency } from './projects'
import type { Target } from '../language/services'
import {
  Lines,
  plain,
  signature,
  suggestions,
  type CompletionItem,
  type Markup,
  type Range,
  type SignatureHelp,
} from '../language/protocol'
import type { Issue, SymbolInfo } from '../language/model'

const ids: Record<string, string> = {
  Rust: 'rust',
  C: 'c',
  'C++': 'cpp',
  Kotlin: 'kotlin',
  'C#': 'csharp',
  Swift: 'swift',
  PHP: 'php',
  Ruby: 'ruby',
  Lua: 'lua',
  Shell: 'shellscript',
}
type Tools = { server?: string; sdk?: string }
export type ToolConfig = { server: string; sdk: string; features: string[]; includes: string[] }
type Grant = { dependencies: Dependency[]; tools: Tools }
type SymbolNode = {
  name: string
  kind: number
  selectionRange?: Range
  range?: Range
  location?: { range: Range }
  children?: SymbolNode[]
}
type Diagnostic = { range: Range; message: string; severity?: number }
export type NativeEntry = { name: string; path: string; folder: boolean }
const kind = (n: number) =>
  [
    '',
    'file',
    'module',
    'namespace',
    'package',
    'class',
    'function',
    'property',
    'property',
    'function',
    'enum',
    'interface',
    'function',
    'variable',
    'constant',
    'string',
    'number',
    'boolean',
    'array',
    'object',
    'key',
    'null',
    'enum',
    'struct',
    'event',
    'operator',
    'type',
  ][n] || 'variable'
function symbols(rows: SymbolNode[], path: string, lines: Lines) {
  const result: SymbolInfo[] = []
  function visit(s: SymbolNode) {
    const range = s.selectionRange ?? s.range ?? s.location?.range
    if (!range || result.length >= 2000) return
    let { from, to } = lines.range(range)
    const name = s.name.split('(')[0]
    if (!s.selectionRange) {
      const pos = lines.text.slice(from, to).indexOf(name)
      if (pos >= 0) {
        from += pos
        to = from + name.length
      }
    }
    result.push({
      path,
      name,
      kind: kind(s.kind),
      from,
      to,
      bodyEnd: s.range ? lines.range(s.range).to : undefined,
    })
    s.children?.forEach(visit)
  }
  rows.forEach(visit)
  return result
}

export class NativeProject {
  private id: number
  private timer?: ReturnType<typeof setTimeout>
  private key: string
  private probing = 0
  private disposed = false
  config: ToolConfig = { server: '', sdk: '', features: [], includes: [] }
  tools?: Tools
  trusted = false
  pending = false
  started = false
  idle = false
  error = ''
  dependencies: Dependency[] = []
  constructor(
    private wb: Workbench,
    readonly language: string,
    readonly module: string,
    readonly label: string,
    readonly server: string,
  ) {
    this.id = wb.project.nativeId!
    this.key = JSON.stringify(['feather.tools', wb.project.bookmarkId ?? this.id, language, module])
    try {
      const data = JSON.parse(localStorage.getItem(this.key) ?? '{}')
      if (
        typeof data.server === 'string' &&
        typeof data.sdk === 'string' &&
        Array.isArray(data.includes) &&
        Array.isArray(data.features)
      )
        this.config = data
    } catch {
      /* Use discovery if a preference is corrupt. */
    }
    void this.probe()
  }
  get state(): Message {
    if (this.pending) return 'reading.starting'
    if (this.error) return 'reading.failed'
    if (!this.tools) return 'reading.detecting'
    if (!this.tools.server) return 'reading.server'
    if (!this.tools.sdk && this.language !== 'lua') return 'reading.sdk'
    if (!this.trusted) return 'reading.trust'
    if (this.dependencies.some((d) => d.status === 'missing')) return 'reading.missing'
    if (this.dependencies.some((d) => d.status === 'partial')) return 'reading.partial'
    return this.idle ? 'reading.idle' : this.started ? 'reading.ready' : 'reading.starting'
  }
  private call<T>(kind: string, params: object = {}) {
    return invoke<T>('reading_action', {
      id: this.id,
      request: { kind, language: this.language, module: this.module, ...params },
    })
  }
  async probe(config = this.config) {
    const revision = ++this.probing
    try {
      const result = await this.call<Tools>('probe', { config })
      if (this.disposed || revision !== this.probing) return
      this.tools = result
      this.error = ''
    } catch (e) {
      this.error = String(e)
    }
    if (!this.disposed) this.wb.notify()
  }
  async install() {
    if (this.disposed || this.pending || this.trusted) return
    ++this.probing
    this.pending = true
    this.error = ''
    this.wb.notify()
    try {
      const tools = await this.call<Tools | null>('install')
      if (!tools || this.disposed) return
      this.tools = tools
      this.wb.alert(tr('reading.toolReady'))
      return true
    } catch (e) {
      this.error = String(e)
    } finally {
      this.pending = false
      if (!this.disposed) this.wb.notify()
    }
  }
  async trust(config = this.config) {
    if (this.pending || this.disposed) return
    ++this.probing
    this.pending = true
    this.error = ''
    this.wb.notify()
    try {
      const grant = await this.call<Grant | null>('trust', { config })
      if (!grant || this.disposed) return
      if (this.trusted) this.wb.invalidateLibraries('native')
      this.unregister()
      this.idle = false
      this.tools = grant.tools
      this.config = config
      this.trusted = true
      this.started = false
      try {
        localStorage.setItem(this.key, JSON.stringify(config))
      } catch {
        /* Session only */
      }
      this.dependencies = grant.dependencies.map((d) => ({
        ...d,
        module: [this.module, d.module].filter(Boolean).join('/'),
        language: this.label,
        project: this.wb.project.root ?? this.wb.project.name,
      }))
      for (const dep of this.dependencies) this.wb.registry.register(dep)
      this.wb.inspect(0)
    } catch (e) {
      this.error = String(e)
    } finally {
      this.pending = false
      if (!this.disposed) this.wb.notify()
    }
  }
  private unregister() {
    for (const [key, d] of this.wb.registry.dependencies)
      if (this.dependencies.includes(d)) this.wb.registry.dependencies.delete(key)
    this.dependencies = []
  }
  stop(dispose = false) {
    this.disposed = dispose
    clearTimeout(this.timer)
    if (this.trusted || this.pending) void this.call('stop').catch(() => {})
    this.trusted = this.started = false
    this.unregister()
    if (!dispose) {
      this.wb.invalidateLibraries('native')
      this.wb.inspect(0)
      this.wb.notify()
    }
  }
  open(path: string) {
    return this.call<string>('open', { path })
  }
  invalidate(changes: Record<string, number>) {
    if (this.trusted && !this.disposed) void this.call('changes', { changes }).catch(() => {})
  }
  children(path: string) {
    return this.call<NativeEntry[]>('children', { path })
  }
  private async send<T>(operation: string, path: string, text: string, pos: number, query?: string) {
    if (!this.trusted || this.disposed) throw Error(tr('project.changed'))
    clearTimeout(this.timer)
    const buffers = Object.fromEntries(
      this.wb.tabs
        .filter(
          (t) =>
            !t.library &&
            t.path !== path &&
            t.text !== t.saved &&
            this.wb.pluginEnabled(t.path) &&
            (!this.module || t.path.startsWith(this.module + '/')) &&
            (pluginFor(t.path)?.profile.group === this.label ||
              (this.language === 'kotlin' && t.path.endsWith('.java'))),
        )
        .map((t) => [t.path, t.text]),
    )
    try {
      const result = await this.call<T>('query', { operation, path, pos, text, buffers, query })
      if (!this.trusted || this.disposed) throw Error(tr('project.changed'))
      const changed = !this.started || !!this.error
      this.error = ''
      this.idle = false
      this.started = true
      if (changed) this.wb.notify()
      return result
    } catch (e) {
      if (!this.disposed && this.trusted) {
        this.error = String(e)
        this.wb.notify()
      }
      throw e
    } finally {
      if (!this.disposed && this.trusted)
        this.timer = setTimeout(() => {
          void this.call('idle').catch(() => {})
          this.started = false
          this.idle = true
          this.wb.notify()
        }, 180000)
    }
  }
  async request(op: Operation, path: string, text: string, pos: number, query?: string) {
    const lines = new Lines(text)
    switch (op) {
      case 'definition':
      case 'references':
      case 'implementation':
        return this.send<Target[]>(op, path, text, pos)
      case 'workspaceSymbols': {
        const hits = await this.send<(Target & { name: string; kind: number })[]>(
          'workspace/symbol',
          path,
          text,
          pos,
          query,
        )
        return hits.map((h) => ({ ...h, kind: kind(h.kind) }))
      }
      case 'documentSymbols':
        return symbols(
          (await this.send<SymbolNode[]>('documentSymbol', path, text, pos)) ?? [],
          path,
          lines,
        )
      case 'diagnostics': {
        const items = await this.send<Diagnostic[] | null>('diagnostics', path, text, pos)
        return items
          ?.filter((d) => (d.severity ?? 1) < 3)
          .map((d): Issue => ({
            ...lines.range(d.range),
            message: d.message,
            severity: d.severity === 2 ? 'warning' : 'error',
          }))
      }
      case 'hover':
        return plain(
          (await this.send<{ contents: Markup | Markup[] } | null>('hover', path, text, pos))?.contents,
        )
      case 'documentHighlight':
        return ((await this.send<{ range: Range }[]>('documentHighlight', path, text, pos)) ?? []).map(
          (h) => ({ path, ...lines.range(h.range) }),
        )
      case 'signatureHelp':
        return signature(await this.send<SignatureHelp | null>(op, path, text, pos))
      case 'completion': {
        const data = await this.send<CompletionItem[] | { items: CompletionItem[] } | null>(
          op,
          path,
          text,
          pos,
        )
        return suggestions((Array.isArray(data) ? data : (data?.items ?? [])).slice(0, 350), lines)
      }
    }
  }
}
export class NativeServices {
  private sessions = new Map<string, NativeProject>()
  constructor(private wb: Workbench) {}
  invalidate(paths: Set<string>, old: Map<string, unknown>, removed: Set<string>) {
    if (!paths.size || !this.sessions.size) return
    const changes = Object.fromEntries(
      Array.from(paths, (path) => [path, removed.has(path) ? 3 : old.has(path) ? 2 : 1]),
    )
    for (const session of this.sessions.values()) session.invalidate(changes)
  }
  owner(path: string, discover = false): NativeProject | undefined {
    if (!path || this.wb.project.nativeId === undefined || this.wb.project.single) return
    if (path.startsWith('external:/')) {
      return [...this.sessions.values()].find((s) =>
        s.dependencies.some((d) => d.root && (path === d.root || path.startsWith(d.root + '/'))),
      )
    }
    if (path.includes(':/') || !this.wb.pluginEnabled(path)) return
    const plugin = pluginFor(path)
    if (!plugin?.profile.server) return
    const module = this.wb.registry.serviceRoot(path, plugin.profile.group, this.wb.documents)
    const language = ids[plugin.id]
    if (language === 'c' && path.endsWith('.h')) {
      const cpp = this.sessions.get(JSON.stringify(['cpp', module]))
      if (cpp?.trusted) return cpp
    }
    if (!language) return
    const key = JSON.stringify([language, module])
    if (!this.sessions.has(key) && discover)
      this.sessions.set(
        key,
        new NativeProject(this.wb, language, module, plugin.profile.group, plugin.profile.server),
      )
    return this.sessions.get(key)
  }
  reset() {
    for (const session of this.sessions.values()) session.stop(true)
    this.sessions.clear()
  }
}
