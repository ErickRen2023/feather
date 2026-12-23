import { invoke } from '@tauri-apps/api/core'
import { tr } from '../i18n'
import { family, type Location, type PythonEnvironment } from '../language/model'
import type { LanguageClient } from '../language/client'
import type { Workbench, Buffer } from './workbench'
import type { Storage } from './storage'

type Preferences = { interpreter: string; indent: number; format: boolean; args: string; cwd: string }
type Interpreter = {
  interpreter: string
  version: string
  roots: string[]
  modules: string[]
  packages: [string, string][]
}
type Entry = { name: string; path: string; folder: boolean }
type Result = { status: 'success' | 'failed' | 'cancelled'; code?: number; log: string[] }
export const isPython = (path: string) => family(path) === 'py'

function preferences(key?: string): Preferences {
  const defaults = { indent: 4, format: false, interpreter: '', args: '', cwd: '' }
  if (key)
    try {
      const data = JSON.parse(localStorage.getItem(key) ?? '{}')
      return {
        indent: [2, 4, 8].includes(data.indent) ? data.indent : 4,
        format: data.format === true,
        interpreter: typeof data.interpreter === 'string' ? data.interpreter : '',
        args: typeof data.args === 'string' ? data.args : '',
        cwd: typeof data.cwd === 'string' ? data.cwd : '',
      }
    } catch {
      /* Use session defaults when storage is unavailable. */
    }
  return defaults
}

export function importedModules(text: string) {
  const modules = new Set<string>()
  for (const m of text.matchAll(/(?:^|;)\s*(?:from\s+([\w]+)|import\s+([^;#\n]+))/gm)) {
    if (m[1]) modules.add(m[1])
    else
      for (const name of m[2].split(',')) {
        const module = name.trim().match(/^\w+/)?.[0]
        if (module) modules.add(module)
      }
  }
  return modules
}

export class PythonSession {
  private key?: string
  private disposed = false
  private imports = new Map<string, { text: string; names: Set<string> }>()
  private loaded = new Set<string>()
  private configured?: LanguageClient
  private loading?: Promise<void>
  private snapshot?: PythonEnvironment
  private project: Storage
  settings: Preferences
  candidates: string[] = []
  runtime?: Interpreter
  env = ''
  busy = false
  error = ''
  log: string[] = []
  status: Result['status'] | 'idle' | 'running' = 'idle'
  code?: number
  constructor(private wb: Workbench) {
    this.project = wb.project
    if (this.project.bookmarkId) this.key = 'feather.python.' + this.project.bookmarkId
    this.settings = preferences(this.key)
    if (this.native && this.detected) void this.discover()
  }
  get native() {
    return this.project.nativeId !== undefined && !this.project.single
  }
  get manifests() {
    return this.project.entries.filter(
      (e) =>
        !e.folder &&
        /(^|\/)(?:pyproject\.toml|pyrightconfig\.json|requirements[^/]*\.txt)$/i.test(e.path),
    )
  }
  get detected() {
    return this.manifests.length > 0 || this.project.entries.some((e) => !e.folder && isPython(e.path))
  }
  get selected() {
    return this.settings.interpreter || this.candidates[0] || ''
  }
  get label() {
    return this.runtime ? 'Python ' + this.runtime.version : tr('py.interpreter')
  }
  private request<T>(request: object) {
    return invoke<T>('python_action', { id: this.project.nativeId, request })
  }
  configure(patch: Partial<Preferences>) {
    this.settings = { ...this.settings, ...patch }
    if (this.key)
      try {
        localStorage.setItem(this.key, JSON.stringify(this.settings))
      } catch {
        this.wb.alert(tr('py.storage'))
      }
    this.wb.notify()
  }
  async discover() {
    if (!this.native || this.disposed) return
    try {
      this.candidates = await this.request<string[]>({ kind: 'probe' })
    } catch (e) {
      this.error = String(e)
    }
    if (!this.disposed) this.wb.notify()
  }
  async activate(interpreter: string) {
    if (this.busy || this.disposed || this.status === 'running') return
    this.busy = true
    this.error = ''
    this.wb.notify()
    try {
      const runtime = await this.request<Interpreter>({ kind: 'activate', interpreter })
      if (this.disposed) return
      this.clear()
      this.runtime = runtime
      this.configure({ interpreter })
      await this.prepare()
    } catch (e) {
      this.error = String(e)
    } finally {
      this.busy = false
      if (!this.disposed) {
        this.wb.inspect(0)
        this.wb.notify()
      }
    }
  }
  private clear() {
    this.runtime = undefined
    this.loaded.clear()
    this.imports.clear()
    this.snapshot = undefined
    this.configured = undefined
    this.wb.client.python({ files: {}, modules: [] })
    this.wb.invalidateLibraries('python')
  }
  async deactivate() {
    this.clear()
    this.wb.notify()
    try {
      await this.request({ kind: 'close' })
    } catch (e) {
      this.wb.alert(e)
    }
  }
  // Analyze the selected environment's imported packages without executing
  // their __init__.py. Rebuild the virtual file system only when imports grow.
  async prepare() {
    const runtime = this.runtime
    if (!runtime || this.disposed) return
    while (this.loading) {
      await this.loading
      if (this.runtime !== runtime || this.disposed) return
    }
    const available = new Set(runtime.modules)
    const modules = new Set(this.loaded)
    for (const [path, text] of this.wb.documents) {
      if (!isPython(path)) continue
      let parsed = this.imports.get(path)
      if (parsed?.text !== text)
        this.imports.set(path, (parsed = { text, names: importedModules(text) }))
      for (const name of parsed.names) if (available.has(name)) modules.add(name)
    }
    if (!this.snapshot || modules.size !== this.loaded.size) {
      const load = async () => {
        const data = modules.size
          ? await this.request<Pick<PythonEnvironment, 'files' | 'partial'>>({
              kind: 'sources',
              modules: [...modules],
            })
          : { files: {} }
        if (runtime !== this.runtime || this.disposed) return
        this.snapshot = { ...data, version: runtime.version, modules: runtime.modules }
        this.loaded = modules
        this.configured = undefined
      }
      this.loading = load().finally(() => {
        this.loading = undefined
      })
      await this.loading
    }
    if (
      runtime === this.runtime &&
      this.snapshot &&
      this.configured !== this.wb.client &&
      !this.disposed
    ) {
      this.configured = this.wb.client
      this.configured.python(this.snapshot)
    }
  }
  async format(b: Buffer, organize = false) {
    const text = b.text
    if (b.composing || b.library || this.wb.isReadOnly(b.path) || text.length > 500000 || this.disposed)
      return
    const client = this.wb.client
    this.wb.sync()
    client.update(b.path, text)
    const formatted = await client.ask(
      organize ? 'organize' : 'format',
      b.path,
      0,
      String(this.settings.indent),
    )
    if (this.disposed || client !== this.wb.client || b.text !== text || b.composing)
      throw Error(tr('format.stale'))
    if (!organize && text.trim() && !formatted.trim()) throw Error(tr('format.empty'))
    await this.wb.applyFormat(b, text, formatted)
  }
  children(path: string) {
    return this.request<Entry[]>({ kind: 'children', path })
  }
  source(path: string) {
    if (path.startsWith('py:/runtime/'))
      return this.request<string>({ kind: 'read', path: path.slice('py:/runtime/'.length) })
    return this.wb.client.ask('source', path)
  }
  async implementation(hit: Location): Promise<Location> {
    const runtime = this.runtime
    if (!runtime || !hit.path.startsWith('py:/stdlib/') || !hit.path.endsWith('.pyi')) return hit
    const rel = hit.path.slice('py:/stdlib/'.length, -1)
    const path = 'py:/runtime/0/' + rel
    // A stub and its implementation use different offsets. Match the
    // declaration and its owner; keep the exact stub if no unique match exists.
    try {
      const [source, stub, { indexText }, { prepareParser }] = await Promise.all([
        this.source(path),
        this.source(hit.path),
        import('../language/indexer'),
        import('../language/parsers'),
      ])
      if (!source || !stub || runtime !== this.runtime) return hit
      await prepareParser('py')
      const def = indexText(hit.path, stub).symbols.find((s) => s.from === hit.from)
      if (!def) return hit
      const matches = indexText(path, source).symbols.filter(
        (s) => s.name === def.name && s.owner === def.owner && s.kind === def.kind,
      )
      if (matches.length === 1) return matches[0]
    } catch {
      /* Native extensions and stripped distributions may only have stubs. */
    }
    return hit
  }
  stop() {
    void this.request({ kind: 'stop' }).catch((e) => this.wb.alert(e))
  }
  async run(action: 'file' | 'pytest' | 'unittest') {
    const path = this.wb.active?.path ?? ''
    if (!this.runtime || this.status === 'running' || this.busy || this.disposed) return
    this.status = 'running'
    this.code = undefined
    this.log = []
    this.wb.showResults('python')
    let timer: number | undefined, poll: Promise<void> | undefined
    const append = (lines: string[]) => {
      if (this.disposed || !lines.length) return
      this.log = this.log.concat(lines).slice(-2000)
      this.wb.notify()
    }
    try {
      const buffers = this.wb.tabs.filter((b) => !b.library && isPython(b.path))
      await this.wb.flushAutoSave(buffers)
      if (this.disposed) return
      if (buffers.some((b) => this.wb.needsSave(b))) throw Error(tr('py.saveFirst'))
      timer = window.setInterval(() => {
        if (!poll)
          poll = this.request<string[]>({ kind: 'logs' })
            .then(append, () => {})
            .finally(() => {
              poll = undefined
            })
      }, 180)
      const { args, cwd } = this.settings
      const result = await this.request<Result>({ kind: 'run', action, path, args, cwd, env: this.env })
      await poll
      append(result.log)
      this.status = result.status
      this.code = result.code
    } catch (e) {
      this.status = 'failed'
      append([String(e)])
    } finally {
      clearInterval(timer)
      if (!this.disposed) this.wb.notify()
    }
  }
  frame(line: string) {
    const match = line.match(/^\s*File "(.+?)", line (\d+)/)
    if (!match || !this.project.root) return
    const root = this.project.root.replaceAll('\\', '/') + '/'
    const file = match[1].replaceAll('\\', '/')
    if (!file.startsWith(root)) return
    const path = file.slice(root.length)
    if (!this.project.entries.some((e) => e.path === path && !e.folder)) return
    return async () => {
      const text = this.wb.documents.get(path) ?? (await this.project.read(path)).replace(/\r\n?/g, '\n')
      const from = text
        .split('\n')
        .slice(0, Number(match[2]) - 1)
        .reduce((n, s) => n + s.length + 1, 0)
      if (!this.disposed) await this.wb.open(path, { path, from, to: from })
    }
  }
  dispose() {
    this.disposed = true
    if (this.native && (this.runtime || this.busy)) void this.request({ kind: 'close' }).catch(() => {})
  }
}
