import { invoke } from '@tauri-apps/api/core'
import { tr } from '../i18n'
import {
  pythonPath,
  family,
  parent,
  fileName,
  type Location,
  type PythonEnvironment,
} from '../language/model'
import type { LanguageClient } from '../language/client'
import type { Workbench, Buffer } from './workbench'
import type { Storage } from './storage'
import { projectFile } from './demand'

type Preferences = { interpreter: string; indent: number; format: boolean; args: string; cwd: string }
type Operation = 'activate' | 'create' | 'install' | 'bootstrapPip' | 'refresh'
type Discovery = {
  candidates: { path: string; kind: 'venv' | 'conda' | 'python'; version: string | null }[]
  project: { path: string; exists: boolean; linked: boolean; interpreter: string | null }
  active: string | null
  missing: boolean
}
type Interpreter = {
  prefix: string
  venv: boolean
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
  private scan = 0
  candidates: Discovery['candidates'] = []
  projectVenv?: Discovery['project']
  missing = false
  runtime?: Interpreter
  env = ''
  operation?: Operation
  get busy() {
    return this.operation !== undefined
  }
  error = ''
  log: string[] = []
  status: Result['status'] | 'idle' | 'running' = 'idle'
  code?: number
  constructor(
    private wb: Workbench,
    readonly module = '',
  ) {
    this.project = wb.project
    if (this.project.bookmarkId)
      this.key = 'feather.python.' + this.project.bookmarkId + (module ? '.' + module : '')
    this.settings = preferences(this.key)
    if (this.native && this.detected) void this.discover()
  }
  get native() {
    return this.project.nativeId !== undefined && !this.project.single
  }
  get prefix() {
    return this.module ? this.module + '/' : ''
  }
  get manifests() {
    return this.project.entries.filter(
      (e) =>
        !e.folder &&
        parent(e.path) === this.module &&
        /(^|\/)(?:pyproject\.toml|pyrightconfig\.json|requirements[^/]*\.txt|Pipfile|uv\.lock|poetry\.lock)$/i.test(
          e.path,
        ),
    )
  }
  get detected() {
    return (
      this.manifests.length > 0 ||
      this.project.entries.some((e) => !e.folder && isPython(e.path) && projectFile(e.path))
    )
  }
  get selected() {
    if (this.settings.interpreter) return this.settings.interpreter
    if (this.projectVenv?.exists) return this.projectVenv.interpreter ?? ''
    return this.candidates[0]?.path ?? ''
  }
  get label() {
    const r = this.runtime
    if (!r) return tr('py.interpreter')
    const name = r.venv ? ' · ' + fileName(r.prefix.replaceAll('\\', '/')) : ''
    return 'Python ' + r.version + name
  }
  get usingProjectVenv() {
    return this.runtime?.venv && this.runtime.prefix === this.projectVenv?.path
  }
  private request<T>(request: object) {
    return invoke<T>('python_action', {
      id: this.project.nativeId,
      request: this.module ? { kind: 'scope', module: this.module, request } : request,
    })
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
    if (!this.native || this.disposed || this.busy) return
    const ticket = ++this.scan
    const folders = new Set(
      this.module
        ? []
        : this.project.entries
            .filter(
              (e) => /(pyproject\.toml|requirements.txt|Pipfile)$/.test(e.path) && projectFile(e.path),
            )
            .map((e) => parent(e.path))
            .filter(Boolean),
    )
    try {
      const data = await this.request<Discovery>({
        kind: 'probe',
        folders: [...folders],
        preferred: this.settings.interpreter,
      })
      if (this.disposed || ticket !== this.scan) return
      this.candidates = data.candidates
      this.projectVenv = data.project
      this.missing = data.missing
      if (this.runtime && data.active !== this.runtime.interpreter) {
        this.clear()
        this.error = tr('py.stale')
        this.wb.inspect(0)
      }
    } catch (e) {
      if (this.disposed || ticket !== this.scan) return
      this.error = String(e)
    }
    if (!this.disposed) this.wb.notify()
  }
  forget() {
    this.missing = false
    this.error = ''
    this.configure({ interpreter: '' })
    void this.discover()
  }
  async manage(kind: Operation, interpreter?: string) {
    if (!this.native || this.busy || this.disposed || this.status === 'running') return false
    this.scan++
    this.operation = kind
    this.error = ''
    this.wb.notify()
    try {
      if (
        kind === 'install' &&
        this.wb.tabs.some((b) => b.path === this.prefix + 'requirements.txt' && this.wb.needsSave(b))
      )
        throw Error(tr('py.saveRequirements'))
      const runtime = await this.request<Interpreter>({ kind, interpreter })
      if (this.disposed) return false
      this.clear()
      this.runtime = runtime
      this.missing = false
      this.configure({ interpreter: runtime.interpreter })
      await this.prepare()
      return true
    } catch (e) {
      this.error = String(e)
      return false
    } finally {
      this.operation = undefined
      if (!this.disposed) {
        this.wb.inspect(0)
        this.wb.notify()
        void this.discover()
      }
    }
  }
  private clear() {
    this.runtime = undefined
    this.loaded.clear()
    this.imports.clear()
    this.snapshot = undefined
    this.configured = undefined
    if (this.wb.python === this) this.activate()
    this.wb.invalidateLibraries('python', this.module)
  }
  async deactivate() {
    this.scan++
    this.clear()
    this.error = ''
    this.wb.inspect(0)
    this.wb.notify()
    try {
      await this.request({ kind: 'close' })
    } catch (e) {
      this.wb.alert(e)
    }
  }
  // Analyze the selected environment's imported packages without executing
  // their __init__.py. Rebuild the virtual file system only when imports grow.
  private scoped(env: PythonEnvironment): PythonEnvironment {
    return {
      ...env,
      module: this.module,
      exclude: this.wb.registry.projects
        .filter(
          (p) =>
            p.language === 'Python' &&
            p.root &&
            p.root !== this.module &&
            p.root.startsWith(this.prefix),
        )
        .map((p) => p.root),
    }
  }
  activate() {
    this.configured = this.wb.client
    this.configured.python(this.scoped(this.snapshot ?? { files: {}, modules: [] }))
  }
  async prepare() {
    if (this.wb.python !== this) return
    if (
      !this.runtime &&
      this.configured !== this.wb.client &&
      this.wb.registry.projects.some((p) => p.language === 'Python' && p.root)
    )
      this.activate()
    const runtime = this.runtime
    if (!runtime || this.disposed) return
    while (this.loading) {
      await this.loading
      if (this.runtime !== runtime || this.disposed) return
    }
    const available = new Set(runtime.modules)
    const modules = new Set(this.loaded)
    for (const [path, text] of this.wb.documents) {
      if (!isPython(path) || (this.wb.registry.owner(path, 'Python')?.root ?? '') !== this.module)
        continue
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
      if (this.wb.python === this) this.activate()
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
  path(key: string) {
    return this.module
      ? 'py:/env/' + encodeURIComponent(this.module) + '/' + pythonPath(key).slice(4)
      : key
  }
  source(path: string) {
    path = pythonPath(path)
    if (path.startsWith('py:/runtime/'))
      return this.request<string>({ kind: 'read', path: path.slice('py:/runtime/'.length) })
    return this.wb.client.ask('source', path)
  }
  async implementation(hit: Location): Promise<Location> {
    const runtime = this.runtime
    const key = pythonPath(hit.path)
    if (!runtime || !key.endsWith('.pyi') || !/^py:\/(site|stdlib)\//.test(key)) return hit
    const path = this.path(
      key.startsWith('py:/site/')
        ? key.slice(0, -1)
        : 'py:/runtime/0/' + key.slice('py:/stdlib/'.length, -1),
    )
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
      const buffers = this.wb.tabs.filter(
        (b) => !b.library && isPython(b.path) && b.path.startsWith(this.prefix),
      )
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
      const result = await this.request<Result>({
        kind: 'run',
        action,
        path: path.slice(this.prefix.length),
        args,
        cwd,
        env: this.env,
      })
      await poll
      append(result.log)
      this.status = result.status
      this.code = result.code
    } catch (e) {
      this.status = 'failed'
      append([String(e)])
      void this.discover()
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
