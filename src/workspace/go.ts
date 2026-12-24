import { invoke } from '@tauri-apps/api/core'
import { tr } from '../i18n'
import { parent, type Issue, type Location } from '../language/model'
import type { Workbench, Buffer } from './workbench'
import { encode, normalized as normalize } from './text'

export type RunConfig = { cwd: string; toolArgs: string; args: string; env: string; output: string }
export type Config = {
  sdk: string
  env: Record<string, string>
  tags: string
  autoDownload: boolean
  formatOnSave: boolean
  importsOnSave: boolean
  run: RunConfig
}
export type Status = {
  sdks: { home: string; version: string }[]
  gopls: string | null
  goimports: string | null
  env: Record<string, string>
  targets: string[]
}
export type Package = {
  dir: string
  name: string
  import: string
  main: boolean
  files: string[]
  ignored: string[]
}
export type Dependency = {
  path: string
  version: string
  dir: string
  replace: string
  vendor: boolean
  local: boolean
}
export type Module = {
  dir: string
  path: string
  version: string
  work: string
  hasMod: boolean
  vendor: boolean
  workUses: string[]
  workReplacements: string[]
  goVersion: string
  toolchain: string
  packages: Package[]
  dependencies: Dependency[]
  env: Record<string, string>
}
export type Problem = { path: string; line: number; column: number; message: string }
export type Model = { modules: Module[]; problems: Problem[] }
export type Query = {
  operation:
    | 'completion'
    | 'hover'
    | 'signatureHelp'
    | 'documentHighlight'
    | 'definition'
    | 'references'
    | 'implementation'
    | 'diagnostics'
    | 'organize'
    | 'open'
    | 'children'
  path: string
  context?: string
  pos?: number
  text?: string
  buffers?: Record<string, string>
}
export type Target = Location & { text?: string; label?: string; context?: string }
export type Result = {
  result?: unknown
  issues?: Issue[]
  targets?: Target[]
  formatted?: string
  entries?: { name: string; path: string; folder: boolean; detail?: string }[]
}
export type GoAction =
  | 'reload'
  | 'download'
  | 'tidy'
  | 'verify'
  | 'vendor'
  | 'syncWork'
  | 'fmtFile'
  | 'fmtPackage'
  | 'fmtModule'
  | 'imports'
  | 'vetPackage'
  | 'vetModule'
  | 'build'
  | 'run'
  | 'generateFile'
  | 'generatePackage'
  | 'generateModule'
  | 'version'
  | 'env'
  | 'custom'
type Scan = { stamp: string; modules: string[]; works: string[]; files: boolean; trusted: boolean }
type Task = { action: GoAction; path: string; args?: string }
type Edit = { path: string; original: string; text: string }
type Reply = {
  status: 'success' | 'failed' | 'cancelled'
  log: string[]
  code?: number | null
  edits?: Edit[]
  model?: Model
  problems?: Problem[]
}
const manifest = /(^|\/)(go\.(mod|sum|work|work\.sum)|vendor\/modules\.txt)$/
const owns = (dir: string, path: string) => !dir || dir === path || path.startsWith(dir + '/')

// Go prints 1-based UTF-8 byte columns. Editor positions are UTF-16 offsets.
export function goIssue(text: string, p: Problem): Issue {
  const lines = text.split('\n')
  const index = Math.max(0, Math.min(p.line - 1, lines.length - 1))
  const line = lines[index]
  let from = 0
  for (let i = 0; i < index; i++) from += lines[i].length + 1
  let byte = 1
  for (const char of line) {
    if (byte >= p.column) break
    byte += new TextEncoder().encode(char).length
    from += char.length
  }
  return {
    from,
    to: Math.min(text.length, from + (/^[\p{L}\p{N}_./-]+/u.exec(text.slice(from))?.[0].length ?? 1)),
    message: p.message,
    severity: 'error',
  }
}

export class GoSession {
  open = false
  trusted = false
  trustPending = false
  detected = false
  modules: Module[] = []
  dirs: string[] = []
  works: string[] = []
  config: Config = {
    sdk: '',
    env: {},
    tags: '',
    autoDownload: true,
    formatOnSave: true,
    importsOnSave: true,
    run: { cwd: '', toolArgs: '', args: '', env: '', output: '' },
  }
  sdk?: Status
  status: Reply['status'] | 'idle' | 'running' = 'idle'
  log: string[] = []
  code?: number | null
  history: Task[] = []
  revision = 0
  private modelIssues: Problem[] = []
  private toolIssues: Problem[] = []
  private ignored = new Set<string>()
  private stamp = ''
  private timer?: number
  private disposed = false
  private checking = false
  private pending = false
  private undo = new Map<string, Edit>()
  private titleError = ''
  get languageFailed() {
    return !!this.titleError
  }
  private ready: Promise<void>
  private id: number
  constructor(private wb: Workbench) {
    this.id = wb.project.nativeId!
    this.ready = this.invoke<Config>({ kind: 'settings' }).then(
      (c) => {
        this.config = c
      },
      (e) => this.fail(e),
    )
    window.addEventListener('focus', this.focus)
    void this.check()
  }
  private invoke<T>(request: object) {
    return invoke<T>('go_action', { id: this.id, request })
  }
  get busy() {
    return this.status === 'running'
  }
  get problems() {
    return this.modelIssues.concat(this.toolIssues)
  }
  private notify() {
    if (!this.disposed) this.wb.notify()
  }
  private fail(e: unknown) {
    this.status = 'failed'
    this.log = [...this.log, String(e)].slice(-2000)
    this.notify()
  }
  setOpen(open: boolean) {
    if (open && this.wb.maven?.open) this.wb.maven.setOpen(false)
    this.open = open
    this.notify()
  }
  owner(path: string) {
    if (path.startsWith('go:/')) return
    return this.modules.find((m) => owns(m.dir, path))
  }
  pkg(path: string) {
    const dir = path.endsWith('.go') ? parent(path) : path
    return this.owner(path)?.packages.find((p) => p.dir === dir)
  }
  inactive(path: string) {
    return this.ignored.has(path)
  }
  private focus = () => this.schedule(100)
  private schedule(delay = 5000) {
    window.clearTimeout(this.timer)
    if (!this.disposed) this.timer = window.setTimeout(() => void this.check(), delay)
  }
  invalidate(force = false) {
    this.pending ||= force
    this.schedule(300)
  }
  saved(path: string, before = '', after = '') {
    if (manifest.test(path)) this.invalidate(true)
    if (path.endsWith('.go')) {
      // Changes to the package, build constraints or imports affect the graph.
      // Normal edits are delivered as language server overlays.
      const signature = (s: string) =>
        s.slice(
          0,
          s.search(/^(?:func|var|const|type)\b/m) < 0
            ? s.length
            : s.search(/^(?:func|var|const|type)\b/m),
        )
      if (!this.pkg(path) || signature(before) !== signature(after)) this.invalidate(true)
    }
  }
  dispose() {
    this.disposed = true
    window.removeEventListener('focus', this.focus)
    window.clearTimeout(this.timer)
    if (this.trusted || this.busy) void this.invoke({ kind: 'close' }).catch(() => {})
  }
  private async scan() {
    const scan = await this.invoke<Scan>({ kind: 'probe' })
    const changed = this.stamp !== scan.stamp || this.trusted !== scan.trusted
    this.stamp = scan.stamp
    this.dirs = scan.modules
    this.works = scan.works
    this.trusted = scan.trusted
    this.detected = scan.files || !!scan.modules.length || !!scan.works.length
    if (!this.detected) this.open = false
    return changed
  }
  private async check() {
    if (this.disposed) return
    // The macOS webview can still be hidden on initial mount. Only defer later polls.
    if (this.checking || this.busy || (this.stamp && document.hidden)) {
      this.schedule()
      return
    }
    this.checking = true
    try {
      await this.ready
      const initial = !this.stamp
      const changed = await this.scan()
      if (this.disposed || this.busy || (!changed && !this.pending)) return
      this.pending = false
      if (this.detected && this.trusted) {
        if (!this.sdk) void this.refreshSdk()
        await this.task({ kind: 'sync' }, !initial)
      } else {
        if (this.modules.length) this.update({ modules: [], problems: [] })
        if (!initial) await this.wb.refresh(true, 'go')
        this.notify()
      }
    } catch (e) {
      this.fail(e)
    } finally {
      this.checking = false
      this.schedule(this.pending ? 350 : 5000)
    }
  }
  async trust() {
    if (this.busy || this.trustPending || this.disposed) return
    this.trustPending = true
    this.notify()
    try {
      if (this.trusted) {
        await this.invoke({ kind: 'revoke' })
        this.trusted = false
        this.update({ modules: [], problems: [] })
        this.status = 'idle'
        this.log = []
        this.history = []
      } else if ((await this.invoke<boolean>({ kind: 'trust' })) && !this.disposed) {
        this.trusted = true
        void this.refreshSdk()
        await this.task({ kind: 'sync' })
      }
    } catch (e) {
      this.fail(e)
    } finally {
      this.trustPending = false
      this.notify()
    }
  }
  async refreshSdk() {
    try {
      this.sdk = await this.invoke<Status>({ kind: 'sdk' })
      this.notify()
    } catch (e) {
      if (!this.disposed) this.wb.alert(e)
    }
  }
  async configure(config: Config) {
    if (this.busy) throw Error(tr('go.busy'))
    const previous = this.config
    this.config = await this.invoke<Config>({ kind: 'configure', config })
    if (
      previous.sdk !== config.sdk ||
      previous.tags !== config.tags ||
      previous.autoDownload !== config.autoDownload ||
      JSON.stringify(previous.env) !== JSON.stringify(config.env)
    ) {
      await this.refreshSdk()
      if (this.trusted && this.detected) await this.task({ kind: 'sync' })
    } else {
      await this.scan()
      this.notify()
    }
  }
  async install(tool: 'sdk' | 'gopls' | 'goimports', version = '') {
    if (this.busy) return
    await this.task({ kind: 'install', tool, version })
    if (this.status === 'failed') throw Error(this.log.at(-1))
  }
  stop() {
    if (this.busy) void this.invoke({ kind: 'stop' }).catch((e) => this.fail(e))
  }
  private update(model: Model) {
    this.modules = model.modules.sort((a, b) => b.dir.length - a.dir.length)
    this.ignored = new Set(this.modules.flatMap((m) => m.packages.flatMap((p) => p.ignored)))
    this.modelIssues = model.problems
    this.toolIssues = []
    this.revision++
    this.titleError = ''
    this.wb.invalidateLibraries('go')
  }

  private async task(
    request: {
      kind: 'sync' | 'install' | 'run'
      tool?: string
      version?: string
      action?: GoAction
      path?: string
      args?: string
    },
    background = false,
  ) {
    if (this.busy || this.disposed) return
    const previous =
      background && this.history.length ? { status: this.status, code: this.code } : undefined
    this.status = 'running'
    if (!previous) this.log = []
    this.code = undefined
    this.notify()
    let polling: Promise<void> | undefined
    const append = (lines: string[]) => {
      if (lines.length) {
        this.log = this.log.concat(lines).slice(-2000)
        this.notify()
      }
    }
    const timer = window.setInterval(() => {
      if (!polling)
        polling = this.invoke<string[]>({ kind: 'logs' })
          .then(append, () => {})
          .finally(() => {
            polling = undefined
          })
    }, 200)
    try {
      const reply = await this.invoke<Reply>(request)
      await polling
      if (this.disposed) return
      append(reply.log)
      if (reply.edits) {
        this.undo.clear()
        for (const edit of reply.edits) await this.apply(edit)
      }
      if (reply.model) this.update(reply.model)
      if (request.kind === 'install') await this.refreshSdk()
      const resync =
        request.kind === 'install' ||
        [
          'download',
          'tidy',
          'vendor',
          'syncWork',
          'generateFile',
          'generatePackage',
          'generateModule',
          'custom',
        ].includes(request.action ?? '')
      if (resync && reply.status !== 'cancelled' && this.trusted && this.detected) {
        const next = await this.invoke<Reply>({ kind: 'sync' })
        if (this.disposed) return
        if (next.model) this.update(next.model)
        append(next.log)
      }
      if (reply.model || resync || reply.edits?.length || request.action === 'build') {
        await this.scan()
        if (this.disposed) return
        const generated = request.action?.startsWith('generate') || request.action === 'custom'
        await this.wb.refresh(true, generated ? 'generated' : 'go')
      }
      if (reply.problems?.length) {
        this.toolIssues = reply.problems
        this.wb.showResults('issues')
      }
      if (previous && reply.status === 'success') {
        this.code = previous.code
        this.status = previous.status
      } else {
        this.code = reply.code
        this.status = reply.status
      }
    } catch (e) {
      this.fail(e)
    } finally {
      window.clearInterval(timer)
      if (!this.disposed) {
        this.wb.inspect(0)
        this.notify()
        if (this.pending) this.schedule(400)
      }
    }
  }
  async execute(action: GoAction, path: string, args?: string) {
    if (this.busy || this.disposed || !this.trusted) return
    this.setOpen(true)
    const task = { action, path, args }
    this.history = [
      task,
      ...this.history.filter((t) => t.action !== action || t.path !== path || t.args !== args),
    ].slice(0, 12)
    try {
      if (action === 'fmtFile' || action === 'imports') {
        this.status = 'running'
        this.code = undefined
        this.log = []
        this.notify()
        const b = this.wb.tabs.find((t) => t.path === path)
        const original = b?.original ?? (await this.wb.project.read(path))
        const text = b?.text ?? normalize(original)
        const { tool, formatted, cancelled } = await this.format(path, text, action === 'imports', true)
        if (cancelled) {
          this.status = 'cancelled'
          this.notify()
          return
        }
        this.log = [tool + ' · ' + path]
        if (action === 'imports' && tool === 'gofmt') this.log.push(tr('go.missingImports'))
        if (b) await this.wb.applyFormat(b, text, formatted)
        else await this.apply({ path, original, text: formatted })
        this.status = 'success'
        this.code = 0
        this.notify()
        return
      }
      const mod = this.owner(path)
      if (action !== 'version' && action !== 'env' && action !== 'reload') {
        const targets = this.wb.tabs.filter(
          (b) =>
            !b.library &&
            (b.path.endsWith('.go') || manifest.test(b.path)) &&
            (action === 'syncWork' || this.owner(b.path) === mod),
        )
        await this.wb.flushAutoSave(targets)
        if (targets.some((b) => this.wb.needsSave(b))) throw Error(tr('go.saveFirst'))
      }
      if (action.startsWith('vet') || ['build', 'run'].includes(action)) {
        this.toolIssues = []
        this.wb.inspect(0)
      }
      await this.task(action === 'reload' ? { kind: 'sync' } : { kind: 'run', ...task })
    } catch (e) {
      this.fail(e)
      this.wb.alert(e)
    }
  }
  // For a closed file seed its next editor with an undoable transaction,
  // but only when its disk contents still match the result of this command.
  takeOriginal(path: string, raw: string) {
    const last = this.undo.get(path)
    this.undo.delete(path)
    if (last && last.text === raw) return normalize(last.original)
  }
  private async apply(edit: Edit) {
    if (this.disposed || this.wb.isReadOnly(edit.path)) throw Error(tr('format.stale'))
    const b = this.wb.tabs.find((t) => t.path === edit.path)
    const text = normalize(edit.text)
    if (b) {
      if (this.wb.needsSave(b) || b.original !== edit.original) throw Error(tr('format.stale'))
      await this.wb.applyFormat(b, b.text, text)
      if (!(await this.wb.save(b, true, true))) throw Error(tr('format.stale'))
    } else {
      const raw = encode({ original: edit.original, text })
      if (raw === edit.original) return
      await this.wb.project.write(edit.path, raw, edit.original)
      // A workspace switch replaces both the index and the automatic Git queue.
      if (this.disposed) return
      this.wb.git.saved(edit.path, raw)
      this.wb.documents.set(edit.path, text)
      this.wb.client.update(edit.path, text)
      this.undo.set(edit.path, { ...edit, text: raw })
    }
  }
  async format(path: string, text: string, imports: boolean, manual = false) {
    const result = await this.invoke<{ tool: string; formatted: string; status?: 'cancelled' }>({
      kind: 'format',
      path,
      text,
      imports,
      manual,
    })
    if (result.status === 'cancelled') return { tool: '', formatted: text, cancelled: true }
    if (text.trim() && !result.formatted.trim()) throw Error(tr('format.empty'))
    return { ...result, formatted: normalize(result.formatted), cancelled: false }
  }
  async formatOnSave(b: Buffer) {
    await this.ready
    if (this.disposed || this.wb.isReadOnly(b.path) || b.composing) return
    const imports = this.config.importsOnSave && this.trusted
    if (!this.config.formatOnSave && (!imports || !this.sdk?.goimports)) return
    const text = b.text
    try {
      const { formatted } = await this.format(b.path, text, imports)
      if (!this.disposed && b.text === text && !b.composing)
        await this.wb.applyFormat(b, text, formatted)
    } catch {
      // A syntax error or missing tool must never prevent a regular save.
    }
  }
  async query(query: Query) {
    if (!['open', 'children'].includes(query.operation)) {
      const buffers = Object.fromEntries(
        this.wb.tabs
          .filter((b) => !b.library && b.path.endsWith('.go') && b.text !== b.saved)
          .map((b) => [b.path, b.text]),
      )
      query = { ...query, buffers }
    }
    return this.invoke<Result>({ kind: 'query', query })
  }
  async openSource(path: string, context: string) {
    const target = (await this.query({ operation: 'open', path, context })).targets?.[0]
    if (!target || this.disposed) return
    if (target.text !== undefined && target.path.startsWith('go:/'))
      await this.wb.openLibrary({ ...target, text: target.text }, context)
    else await this.wb.open(target.path, target)
  }
  async goTo(p: Problem) {
    const text =
      this.wb.tabs.find((b) => b.path === p.path)?.text ?? normalize(await this.wb.project.read(p.path))
    if (!this.disposed) await this.wb.open(p.path, { path: p.path, ...goIssue(text, p) })
  }
  reportedIssues(b: Buffer) {
    return this.problems.filter((p) => p.path === b.path).map((p) => goIssue(b.text, p))
  }
  async issues(b: Buffer) {
    const issues = this.reportedIssues(b)
    if (this.trusted && this.sdk?.gopls && this.owner(b.path) && b.path.endsWith('.go')) {
      try {
        const lsp =
          (await this.query({ operation: 'diagnostics', path: b.path, text: b.text })).issues ?? []
        this.titleError = ''
        return [
          ...lsp,
          ...issues.filter((i) => !lsp.some((l) => l.from === i.from || l.message === i.message)),
        ]
      } catch (e) {
        if (String(e) === tr('go.stale')) return issues
        if (!this.disposed && this.titleError !== String(e)) this.wb.alert(e)
        this.titleError = String(e)
      }
    }
    return issues
  }
}
