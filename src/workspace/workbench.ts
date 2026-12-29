import { DiskSync, reconcile, type Check } from './disk'
import { mapDocument, type Conflict } from './reload'
import { fingerprint } from './searchModel'
import { candidates, dependencyPath } from './demand'
import { NativeServices } from './native'
import { ProjectRegistry, dependencies } from './projects'
import { isDataLanguage, projectMarker } from '../language/capabilities'
import { LanguageServices, type Target as LanguageTarget } from '../language/services'
import { ScriptTypes } from './scriptTypes'
import { encode, normalized } from './text'
import { locale, tr } from '../i18n'
import { isolateHistory } from '@codemirror/commands'
import { Text, type ChangeSet } from '@codemirror/state'
import {
  type Bookmark,
  type BookmarkDigit,
  persistBookmarks,
  readBookmarks,
  remapBookmarks,
  orderMarks,
} from './bookmarks'
import { pythonScope } from '../language/model'
import { PythonSession, isPython } from './python'
import { applyEdits } from '../language/protocol'
import { GoSession, type Target } from './go'
import { GradleSession } from './gradle'
import { MavenSession, isPom } from './maven'
import { GitSession } from './git'
import { pluginFor } from '../language/plugins'
import { Transaction } from '@codemirror/state'
import type { ViewUpdate } from '@codemirror/view'
import { formatChanges } from '../language/format'
import {
  detach,
  editorPosition,
  leaves,
  pane,
  prune,
  split,
  type Layout,
  type Pane,
  type Edge,
} from './layout'
import { CaretHistory, mirrored, navigating, place, type Place } from './history'
import { closeHoverTooltips, EditorView } from '@codemirror/view'
import { setDiagnostics } from '@codemirror/lint'
import { LanguageClient } from '../language/client'
import { analyzeJava, type JavaSource } from '../language/java'
import {
  fileName,
  parent,
  type CheckState,
  type Issue,
  type Location,
  type SymbolInfo,
} from '../language/model'
import { exampleStorage, firstTabs, mainFile, MAX_SIZE, type Storage } from './storage'

export type Buffer = {
  path: string
  original: string
  text: string
  saved: string
  saveError?: string
  composing?: boolean
  beforeFormat?: string
  external?: Conflict
  manualSave?: boolean
  library?: boolean
  context?: string
}
export type Panel = 'project' | 'search' | 'structure' | 'bookmarks'
export type ResultPanel = 'python' | 'issues' | 'references' | 'definitions' | 'related'
export type NavigationCandidates = {
  kind: 'references' | 'definitions' | 'related'
  name: string
  anchor: number
  hits: import('../language/related').RelatedHit[]
}

export { encode }
export const dirty = (buffer: Buffer) => buffer.text !== buffer.saved || !!buffer.external
const AUTO_SAVE_DELAY = 500
const isText = (path: string) =>
  !!pluginFor(path) ||
  projectMarker(fileName(path)) ||
  /(\.(txt|scala|svelte|dart|zig|properties)|\.gitignore)$/i.test(path)
const isScriptLibrary = (path: string) =>
  path.startsWith('tslib:/') || path.split('/').includes('node_modules')
export function point(path: string, from = 0): Location {
  return { path, from, to: from }
}
export function lineInfo(text: string, pos: number) {
  const start = text.lastIndexOf('\n', pos - 1) + 1
  const end = text.indexOf('\n', pos)
  return {
    number: text.slice(0, start).split('\n').length,
    column: pos - start + 1,
    line: text.slice(start, end < 0 ? undefined : end).trim(),
  }
}
export class Workbench {
  private listeners = new Set<() => void>()
  private version = 0
  private navigating = 0
  private lookup = 0
  private generation = 0
  private disk!: DiskSync
  private superseded = new Set<string>()
  resultsStale = false
  private analysis = 0
  private timer?: number
  private messageTimer?: number
  // Library buffers never enter the project index, writable storage or Git session.
  private libraries = new Map<string, Buffer>()
  private javaError = ''
  private saving = new Map<Buffer, Promise<boolean>>()
  private scheduled = new Map<Buffer, number>()
  readonly subscribe = (cb: () => void) => {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }
  readonly snapshot = () => this.version
  notify() {
    this.version++
    this.listeners.forEach((cb) => cb())
  }
  git!: GitSession
  python?: PythonSession
  indent(
    path: string,
    settings: Pick<import('../editor/settings').Settings, 'indent' | 'languageIndents'>,
  ) {
    if (this.python && isPython(path)) return this.python.settings.indent
    const plugin = pluginFor(path)
    return (plugin && settings.languageIndents[plugin.id]) || settings.indent
  }
  readonly environments = new Map<string, PythonSession>()
  private startPython() {
    for (const env of this.environments.values()) env.dispose()
    this.environments.clear()
    this.python = this.pluginEnabled('main.py') ? new PythonSession(this) : undefined
    if (this.python) this.environments.set('', this.python)
  }
  private selectPython(path: string) {
    if (!this.python || !isPython(path)) return
    const module = path.startsWith('py:/')
      ? pythonScope(path)
      : (this.registry.owner(path, 'Python')?.root ?? '')
    if (this.python.module === module) return
    if (!this.environments.has(module)) this.environments.set(module, new PythonSession(this, module))
    this.python = this.environments.get(module)!
    this.python.activate()
  }
  go?: GoSession
  private startGo() {
    this.go?.dispose()
    this.go =
      this.project.nativeId !== undefined && !this.project.single && this.pluginEnabled('main.go')
        ? new GoSession(this)
        : undefined
  }
  isReadOnly(path: string) {
    return (
      path.startsWith('go:/') ||
      path.startsWith('py:/') ||
      this.libraries.has(path) ||
      isScriptLibrary(path) ||
      (!this.project.single && dependencyPath(path)) ||
      !!this.project.entries.find((e) => e.path === path)?.readOnly ||
      (path.endsWith('.go') && path.split('/').includes('vendor') && !!this.go?.detected)
    )
  }
  gradle?: GradleSession
  maven?: MavenSession
  libraryRevision = 0
  associated?: Location

  get dependencies() {
    return dependencies(this)
  }
  snapshotText(path: string) {
    return this.documents.get(path) ?? this.libraries.get(path)?.text ?? this.scriptTypes.files.get(path)
  }
  get libraryFiles() {
    return new Set([...this.libraries.keys(), ...this.scriptTypes.files.keys()])
  }
  private startMaven() {
    this.maven?.dispose()
    const project = this.project
    this.maven =
      project.nativeId !== undefined && !project.single && this.pluginEnabled('Main.java')
        ? new MavenSession(
            project,
            () => {
              if (this.project === project) this.notify()
            },
            () => {
              if (this.project === project) {
                this.invalidateLibraries()
                void this.reloadPoms(project)
              }
            },
          )
        : undefined
  }
  project: Storage
  readonly services = new LanguageServices(this)
  readonly native = new NativeServices(this)
  registry!: ProjectRegistry
  client!: LanguageClient
  scriptTypes!: ScriptTypes
  tabs: Buffer[] = []
  current = pane()
  layout: Layout = this.current
  get panes() {
    return leaves(this.layout)
  }
  get active() {
    return this.current.active
  }
  get editor() {
    return this.current.view
  }
  history = new CaretHistory()
  trackCaret = true
  documents = new Map<string, string>()
  expanded = new Set<string>()
  bookmarks: Bookmark[] = []
  check: CheckState = 'off'
  get analysisPaused() {
    const b = this.active
    if (!b || b.text.length <= 500_000) return false
    // Large data documents stay editable and formattable. Do not feed them
    // back into the analysis worker on an explicit definition request.
    const plugin = pluginFor(b.path)
    return !plugin || (isDataLanguage(plugin.id) && this.pluginEnabled(b.path))
  }
  get checkLabel() {
    if (this.analysisPaused) return tr('language.large')
    return tr(
      this.check === 'ready'
        ? this.issues.length
          ? 'problems.view'
          : 'problems.none'
        : `check.${this.check}`,
    )
  }
  issues: Issue[] = []
  symbols: SymbolInfo[] = []
  matches: Location[] = []
  searchRevision = 0
  searchHistory: string[] = []
  matchName = ''
  candidates?: NavigationCandidates
  panel: Panel | null = 'project'
  results: ResultPanel | null = null
  message = ''
  busy = false
  indexing = false
  indexLimited = false
  get partial() {
    return this.indexLimited || !!this.project.truncated
  }
  get treeWarning() {
    return this.project.truncated
      ? tr('project.truncated', { count: this.project.entries.length.toLocaleString(locale()) })
      : ''
  }
  cursor = { line: 1, col: 1 }
  target?: Location
  constructor(
    private autoSave = true,
    private disabledPlugins: string[] = [],
    project: Storage = exampleStorage(),
  ) {
    this.project = project
    void this.load(project).catch((error) => this.alert(error))
  }

  alert(msg: unknown) {
    this.message = msg instanceof Error ? msg.message : String(msg)
    window.clearTimeout(this.messageTimer)
    this.messageTimer = window.setTimeout(() => {
      this.message = ''
      this.notify()
    }, 4200)
    this.notify()
  }
  toggle(panel: Panel) {
    this.panel = this.panel === panel ? null : panel
    this.notify()
  }
  showResults(panel: ResultPanel | null) {
    this.results = panel
    this.notify()
  }
  pluginEnabled(path: string) {
    const plugin = pluginFor(path)
    return !plugin || !this.disabledPlugins.includes(plugin.id)
  }
  setPlugins(disabled: string[]) {
    const java = this.pluginEnabled('Main.java')
    const py = this.pluginEnabled('main.py')
    const go = this.pluginEnabled('main.go')
    this.disabledPlugins = disabled
    this.invalidateLibraries('script')
    this.invalidateLibraries('native')
    if (py !== this.pluginEnabled('main.py')) {
      this.startPython()
      this.invalidateLibraries('python')
    }
    if (go !== this.pluginEnabled('main.go')) {
      this.startGo()
      this.invalidateLibraries('go')
    }
    if (java !== this.pluginEnabled('Main.java')) {
      this.gradle?.clear()
      this.startMaven()
    }
    this.dismissCandidates()
    this.symbols = []
    this.issues = []
    this.matches = []
    if (this.results !== 'issues') this.results = null
    // Rebuild the analysis session from enabled buffers only. This also evicts
    // disabled declarations from imported types, completion and global symbols.
    this.resetAnalysis()
    for (const [path, text] of this.documents) this.sendDocument(path, text)
    if (this.editor) this.editor.dispatch(setDiagnostics(this.editor.state, []))
    this.inspect(0)
    this.notify()
  }
  private resetAnalysis() {
    this.native.reset()
    this.client?.dispose()
    this.registry = new ProjectRegistry(this.project.entries, this.disabledPlugins)
    this.client = new LanguageClient()
    const client = this.client
    this.scriptTypes = new ScriptTypes(
      this.project,
      client,
      this.registry,
      (path, text) => {
        if (client !== this.client || !this.registry.paths.has(path)) return
        const snapshot = this.documents.get(path) ?? text
        if (!this.documents.has(path)) this.addDocument(path, snapshot)
        client.update(path, snapshot)
      },
      (path) => this.pluginEnabled(path),
      (path) => this.tabs.some((t) => t.path === path),
    )
  }
  private sendDocument(path: string, text: string) {
    if (text.length <= 500_000 && this.pluginEnabled(path)) this.client.update(path, text)
  }
  private addDocument(path: string, text: string) {
    if (this.documents.get(path) !== text) this.scriptTypes.changed()
    this.documents.set(path, text)
    if (this.bookmarks.some((m) => m.path === path))
      this.bookmarks = remapBookmarks(this.bookmarks, path, Text.of(text.split('\n')))
    this.sendDocument(path, text)
  }
  async load(project: Storage) {
    this.disk?.dispose()
    this.disk = new DiskSync(
      project,
      (check) => this.synchronize(check),
      (e) => this.alert(e),
      () => this.alert(tr('external.watch')),
    )
    this.searchHistory = []
    this.searchRevision++
    this.resultsStale = false
    this.dismissCandidates()
    for (const b of this.tabs) this.cancelAutoSave(b)
    this.generation++
    this.navigating++
    this.analysis++
    this.project = project
    this.associated = undefined
    this.gradle = project.nativeId !== undefined && !project.single ? new GradleSession(this) : undefined
    this.startMaven()
    this.startGo()
    this.startPython()
    this.git = new GitSession(
      project,
      () => {
        if (this.project === project) this.notify()
      },
      (message) => {
        if (this.project === project) this.alert(message)
      },
    )
    if (this.git.available && (project.branch || this.git.mode !== 'off'))
      void this.git.refresh().catch(() => {})
    this.message = ''
    this.tabs = []
    this.libraries.clear()
    this.documents.clear()
    this.bookmarks = readBookmarks(project)
    this.history = new CaretHistory()
    this.current = pane()
    this.layout = this.current
    this.target = undefined
    this.results = null
    this.panel = 'project'
    this.matches = []
    this.symbols = []
    this.issues = []
    this.expanded = new Set(
      project.mode === 'example'
        ? ['', 'maven-lombok', 'src', 'src/services', 'src/utils', 'tools']
        : ['', 'src'],
    )
    this.resetAnalysis()
    const init = this.generation
    if (project.mode === 'example') {
      for (const path of firstTabs) {
        const b = await this.read(path)
        if (init !== this.generation) return
        this.tabs.push(b)
        this.addDocument(b.path, b.text)
        this.current.tabs.push(b)
        if (path === mainFile) this.current.active = b
      }
    } else if (project.single) await this.open(project.entries[0].path)
    else {
      const start =
        project.entries.find(
          (e) =>
            !e.folder &&
            /^(src\/)?(main|index|app|lib)\.(tsx?|jsx?|vue|py|go|rs|java|cpp|c|cc|kt|cs|swift|php|rb|lua|sh|html)$/i.test(
              e.path,
            ),
        ) ?? project.entries.find((e) => /^readme\.md$/i.test(e.path))
      if (start) await this.open(start.path)
    }
    if (init !== this.generation) return
    this.notify()
    this.disk.start()
    void this.index()
  }
  private async index(verified?: Map<string, string>) {
    const generation = this.generation
    this.superseded.clear()
    this.indexing = true
    this.indexLimited = false
    this.notify()
    const candidates = this.project.entries.filter(
      (e) => !e.folder && isText(e.path) && !/(\.min\.|lock\.json$)/.test(e.path),
    )
    const queue = candidates.filter((e) => e.size <= 350000 && !dependencyPath(e.path))
    if (queue.length < candidates.length) this.indexLimited = true
    const current = this.active && parent(this.active.path)
    const priority = (path: string) =>
      projectMarker(fileName(path)) ? 0 : parent(path) === current ? 1 : 2
    if (queue.length > 800) queue.sort((a, b) => priority(a.path) - priority(b.path))
    let total = 0
    for (let i = 0; i < queue.length; i += 8) {
      if (generation !== this.generation) return
      if (total >= 6 * 1024 * 1024 || i >= 800) {
        this.indexLimited = true
        break
      }
      await Promise.all(
        queue.slice(i, i + 8).map(async ({ path }) => {
          if (this.tabs.some((t) => t.path === path)) return
          try {
            const text = verified?.get(path) ?? normalized(await this.project.read(path))
            if (
              generation !== this.generation ||
              this.superseded.has(path) ||
              this.tabs.some((t) => t.path === path)
            )
              return
            total += text.length
            if (text.length <= 350000) this.addDocument(path, text)
            else this.indexLimited = true
          } catch {
            /* Skip unreadable, non-text and deleted files during indexing. */
          }
        }),
      )
      if (i % 64 === 56) await new Promise((resolve) => setTimeout(resolve, 0))
    }
    if (generation !== this.generation) return
    this.indexing = false
    this.inspect(0)
    this.notify()
  }
  refresh(silent = false, source?: 'maven' | 'go' | 'generated') {
    return this.disk.request({ reason: source ?? (silent ? 'git' : 'manual') })
  }
  checkDisk(path?: string) {
    if (this.disk.live)
      return this.disk.request(path ? { reason: 'activate', path } : { reason: 'focus' })
  }
  private invalidateResults(background = false) {
    this.searchRevision++
    this.associated = undefined
    // A language tool can create files (for instance Cargo.lock) while
    // answering a request. Drop displayed offsets immediately, but let an
    // in-flight request revalidate its source and retry against the new tree.
    if (background) this.candidates = undefined
    else this.dismissCandidates()
    if (this.matches.length) {
      this.matches = []
      this.resultsStale = true
    }
  }
  private moved(old: string, next: string) {
    const b = this.tabs.find((t) => t.path === old)
    if (this.tabs.some((t) => t.path === next) || (b && this.isSaving(b))) return
    if (b) {
      b.path = next
      this.reveal(next)
    }
    this.history.rename(old, next)
    if (this.target?.path === old) this.target = { ...this.target, path: next }
    if (this.bookmarks.some((m) => m.path === old)) {
      this.bookmarks = this.bookmarks
        .map((m) => (m.path === old ? { ...m, path: next } : m))
        .sort(orderMarks)
      persistBookmarks(this.project, this.bookmarks)
    }
    const before = this.documents.get(old)
    if (before !== undefined) this.addDocument(next, before)
  }
  private forget(paths: string[]) {
    for (const p of paths) this.documents.delete(p)
    if (paths.length) this.client.forget(paths)
  }
  private async synchronize(check: Check) {
    const project = this.project
    const { reason, event } = check
    const explicit = reason === 'manual' || reason === 'git'
    if (reason === 'poll' || (reason === 'activate' && !project.stat)) {
      let modified = false
      for (const b of this.tabs) {
        if (project !== this.project) return
        if (!b.library && (!check.path || check.path === b.path) && (await this.observe(b)))
          modified = true
      }
      if (project === this.project && modified) {
        this.invalidateResults()
        this.scriptTypes.invalidate()
        this.inspect(40)
        this.notify()
      }
      return
    }
    const delta = await reconcile(project, check)
    if (project !== this.project) return
    const { removed, changed, files } = delta
    const oldBranch = project.branch
    project.entries = delta.entries
    project.truncated = delta.truncated
    project.branch = delta.branch
    for (const [old, next] of delta.moved) this.moved(old, next)
    if (delta.structural) this.registry.scan(project.entries, this.disabledPlugins)

    const verifyAll = explicit || event?.full || reason === 'generated' || !project.stat
    const tabs = this.tabs.filter(
      (b) =>
        !b.library &&
        (check.path
          ? b.path === check.path
          : !event ||
            event.full ||
            changed.has(b.path) ||
            removed.has(b.path) ||
            event.paths.includes(b.path)),
    )
    let modified = delta.structural || oldBranch !== project.branch || !!event?.full
    const external = new Set([...removed, ...changed])
    if (this.indexing) for (const p of external) this.superseded.add(p)
    for (const b of tabs) {
      if (project !== this.project) return
      if (await this.observe(b, !files.has(b.path) && !project.truncated)) {
        modified = true
        external.add(b.path)
      } else external.delete(b.path)
    }
    if (project !== this.project) return
    const deleted = [...removed].filter((p) => !this.tabs.some((b) => b.path === p))
    for (const path of deleted) if (!delta.moved.has(path)) this.history.forget(path)
    this.forget(deleted)

    // Re-read cached files only. Admit new sources under the original index
    // budgets, even during a checkout that generated thousands of files.
    const candidates = new Set(changed)
    if (verifyAll) for (const p of this.documents.keys()) if (files.has(p)) candidates.add(p)
    const open = new Set(this.tabs.map((b) => b.path))
    let size = 0
    for (const text of this.documents.values()) size += text.length
    let slots = Math.max(0, 800 - this.documents.size)
    const queue: string[] = []
    for (const p of candidates) {
      if (open.has(p)) continue
      const entry = files.get(p)
      if (!entry || entry.folder) {
        if (project.truncated) modified = true
        continue
      }
      if (!this.documents.has(p)) {
        if (changed.has(p)) modified = true
        if (!isText(p) || dependencyPath(p) || /(\.min\.|lock\.json$)/.test(p)) continue
        if (!slots || entry.size > 350000 || size >= 6 * 1024 * 1024) {
          this.indexLimited = true
          continue
        }
        slots--
      }
      queue.push(p)
    }
    const evict: string[] = []
    const verified = explicit ? new Map<string, string>() : undefined
    for (let i = 0; i < queue.length; i += 8) {
      if (project !== this.project) return
      await Promise.all(
        queue.slice(i, i + 8).map(async (p) => {
          const raw = await project.read(p).catch(() => null)
          if (project !== this.project || this.tabs.some((t) => t.path === p)) return
          const text = raw === null ? null : normalized(raw)
          const before = this.documents.get(p)
          if (text !== null) verified?.set(p, text)
          if (text === before) {
            external.delete(p)
            return
          }
          external.add(p)
          modified = true
          size -= before?.length ?? 0
          if (text === null || text.length > 350000 || size >= 6 * 1024 * 1024) {
            evict.push(p)
            this.indexLimited = true
            return
          }
          if (before !== undefined) this.mapPositions(p, before, text)
          size += text.length
          this.addDocument(p, text)
        }),
      )
    }
    if (project !== this.project) return
    this.forget(evict.filter((p) => !this.tabs.some((t) => t.path === p)))
    if (modified || explicit) {
      this.invalidateResults(!explicit)
      this.scriptTypes.invalidate()
      this.symbols = []
      if (!explicit) this.native.invalidate(external, delta.old, removed)
      if (reason !== 'go' && this.go && Array.from(external).some((p) => /\.(go|mod|sum|work)$/.test(p)))
        this.go.invalidate(true)
      for (const p of external) {
        if (reason !== 'maven') this.maven?.saved(p)
        if (/(?:\.gradle(\.kts)?|libs\.versions\.toml|gradle\.properties)$/.test(p))
          this.gradle?.clear(true)
      }
      if (explicit) {
        this.go?.invalidate()
        if (this.python?.detected || this.python?.runtime) void this.python.discover()
        if (this.maven?.poms.length || project.entries.some((e) => isPom(e.path)))
          this.maven?.invalidate()
        // User-requested refresh also invalidates out-of-tree dependency caches.
        this.generation++
        this.invalidateLibraries('script')
        this.invalidateLibraries('native')
        this.invalidateLibraries('java')
        this.resetAnalysis()
        this.documents.clear()
        for (const b of this.tabs) if (!b.library) this.addDocument(b.path, b.text)
        void this.index(verified)
      } else this.inspect(40)
    }
    if (
      (event?.git || modified || explicit || reason === 'focus' || changed.size) &&
      this.git.available &&
      !this.git.busy &&
      !this.git.dirty
    )
      void this.git.refresh().catch(() => {})
    if (reason === 'manual') this.alert(this.treeWarning || tr('project.refreshed'))
    else if (modified || explicit || changed.size) this.notify()
  }

  // The comparison and the decision both happen after the read. An edit,
  // save, composition or project switch can race any await in this method.
  private async observe(b: Buffer, missing = false) {
    const project = this.project
    const { path } = b
    const pending = this.saving.get(b)
    if (pending) await pending
    if (project !== this.project || !this.tabs.includes(b)) return false
    const original = b.original
    const raw = await project.read(path).catch((e) => {
      if (e?.name === 'NotFoundError' || (e?.message ?? e) === tr('file.missing')) missing = true
      return null
    })
    if (project !== this.project || !this.tabs.includes(b) || b.path !== path) return false
    if (this.isSaving(b) || b.original !== original) {
      void this.checkDisk(path)
      return false
    }
    if (raw === original) {
      if (!b.external) return false
      b.external = undefined
      if (!dirty(b)) b.saveError = undefined
      // Restoring the original after a failed save must not silently retry
      // an old draft. Only the next explicit save can resume writes.
      return true
    }
    if (raw === null) {
      const kind = missing ? 'deleted' : 'unreadable'
      if (b.external?.kind === kind) return false
      b.external = missing ? { kind: 'deleted' } : { kind: 'unreadable' }
    } else if (!b.composing && (!dirty(b) || normalized(raw) === b.text)) {
      this.replaceBuffer(path, raw)
      return true
    } else {
      if (b.external?.kind === 'changed' && b.external.raw === raw) return false
      b.external = { kind: 'changed', raw }
    }
    this.cancelAutoSave(b)
    b.saveError = tr(`external.${b.external.kind}`)
    return true
  }
  keepLocal(b: Buffer) {
    if (!this.tabs.includes(b) || !b.external || this.isSaving(b)) return
    if (b.external.kind === 'changed') {
      b.original = b.external.raw
      b.saved = normalized(b.original)
      b.external = undefined
      b.manualSave = true
      b.saveError = undefined
      this.alert(tr('external.retained'))
    } else if (b.external.kind === 'deleted') b.external.kept = true
    this.notify()
  }
  async reloadDisk(b: Buffer) {
    const external = b.external,
      draft = b.text,
      project = this.project
    if (external?.kind !== 'changed' || this.isSaving(b) || b.composing) return
    const raw = await project.read(b.path).catch(() => null)
    if (project !== this.project || !this.tabs.includes(b)) return
    if (
      b.external !== external ||
      draft !== b.text ||
      b.composing ||
      this.isSaving(b) ||
      raw !== external.raw
    ) {
      this.alert(tr('external.stale'))
      return this.checkDisk(b.path)
    }
    this.replaceBuffer(b.path, raw)
    this.invalidateResults()
    this.inspect(0)
    this.notify()
  }
  async restoreFile(b: Buffer) {
    if (!this.tabs.includes(b) || this.isSaving(b) || b.composing || b.external?.kind !== 'deleted')
      return
    const task = this.writeSnapshot(b, false, true, true).finally(() => {
      this.saving.delete(b)
      this.notify()
    })
    this.saving.set(b, task)
    this.notify()
    await task
    if (this.tabs.includes(b)) await this.checkDisk(b.path)
  }
  private mapPositions(path: string, before: string, after: string, b?: Buffer) {
    if (before === after) return
    if (!b && !this.bookmarks.some((m) => m.path === path) && !this.history.contains(path)) return
    const { changes, doc } = mapDocument(this.panes, b, before, after)
    this.history.remap(path, changes)
    this.moveBookmarks(path, doc, changes)
    if (this.target?.path === path) {
      this.target = {
        path,
        from: changes.mapPos(Math.min(before.length, this.target.from), 1),
        to: changes.mapPos(Math.min(before.length, this.target.to), 1),
      }
    }
    if (b === this.active) this.updateCursor()
  }
  async create(path: string, folder: boolean) {
    if (
      !path ||
      path.split('/').some((p) => !p || p === '.' || p === '..' || p === '.git' || /[:\\\0]/.test(p))
    )
      throw Error(tr('file.validName'))
    if (this.project.entries.some((e) => e.path === path)) throw Error(tr('file.duplicate'))
    if (parent(path) && !this.project.entries.some((e) => e.folder && e.path === parent(path)))
      throw Error(tr('file.noParent'))
    const project = this.project
    if (folder) await project.mkdir(path)
    else await project.write(path, '')
    if (project !== this.project) return
    if (!project.entries.some((e) => e.path === path))
      project.entries = [...project.entries, { path, folder, size: 0 }]
    this.invalidateResults()
    if (!folder) this.registry.scan(project.entries, this.disabledPlugins)
    this.maven?.saved(path)
    this.go?.saved(path)
    this.reveal(path)
    if (!folder) {
      this.git.saved(path, '')
      await this.open(path)
      if (project !== this.project) return
    }
    this.panel = 'project'
    this.notify()
  }
  reveal(path: string) {
    this.expanded.add('')
    for (let p = parent(path); p; p = parent(p)) this.expanded.add(p)
  }
  private async read(path: string): Promise<Buffer> {
    const original = await this.project.read(path)
    const text = normalized(original)
    return { path, original, text, saved: text, beforeFormat: this.go?.takeOriginal(path, original) }
  }
  location(): Place | undefined {
    const { active: b, view, id, positions } = this.current
    if (!b) return
    const state = view?.state ?? positions.get(b)?.state
    return state ? place(b.path, state, id) : { ...point(b.path), pane: id }
  }
  private leave() {
    if (this.active) void this.flushAutoSave([this.active])
    this.sync()
    this.dismissCandidates()
    this.issues = []
    this.symbols = []
    this.target = undefined
  }
  // A pointer gesture may focus a pane, move the caret and extend a selection.
  // It contributes just the position where the gesture started.
  private pointerRecorded = false
  beginPointer(group: Pane) {
    this.pointerRecorded = this.current !== group
    this.selectPane(group)
  }
  selectPane(group: Pane, record = true) {
    if (group === this.current || !this.panes.includes(group)) return
    if (record) this.history.record(this.location())
    this.leave()
    this.current = group
    if (group.active && !group.active.library) void this.checkDisk(group.active.path)
    this.updateCursor()
    this.inspect(40)
    this.notify()
  }
  updateCursor() {
    const state = this.editor?.state
    if (!state) {
      this.cursor = { line: 1, col: 1 }
      return
    }
    const pos = state.selection.main.head,
      line = state.doc.lineAt(pos)
    this.cursor = { line: line.number, col: pos - line.from + 1 }
  }
  onEdit(b: Buffer, u: ViewUpdate) {
    if (u.transactions.some((t) => t.annotation(mirrored))) return
    const group = this.panes.find((g) => g.view === u.view)
    if (!group || group.active !== b) return
    if (u.docChanged) {
      this.history.edited(b.path, u.changes, u.state.doc, place(b.path, u.state, group.id))
      this.moveBookmarks(b.path, u.state.doc, u.changes)
      this.changed(b, u.state.doc.toString())
      // The buffer is shared, but each editor has its own caret, scroll and undo stack.
      for (const other of this.panes) {
        if (other === group) continue
        const changes = {
          changes: u.changes,
          annotations: [mirrored.of(true), Transaction.addToHistory.of(false)],
        }
        if (other.active === b && other.view) other.view.dispatch(changes)
        else {
          const saved = other.positions.get(b)
          if (saved) {
            const tx = saved.state.update(changes)
            saved.state = tx.state
            saved.scroll = saved.scroll?.map(tx.changes)
          }
        }
      }
    } else if (
      this.trackCaret &&
      u.selectionSet &&
      group === this.current &&
      !u.transactions.some((t) => t.annotation(navigating))
    ) {
      const old = u.startState.selection.main,
        next = u.state.selection.main
      const pointer = u.transactions.some((t) => t.isUserEvent('select.pointer'))
      if (!old.eq(next) && (pointer ? !this.pointerRecorded : old.head !== next.head)) {
        this.history.record(place(b.path, u.startState, group.id), !pointer)
        if (pointer) this.pointerRecorded = true
      }
    }
    if (group === this.current && (u.selectionSet || u.docChanged)) {
      this.updateCursor()
      this.notify()
    }
  }
  async open(
    path: string,
    destination?: (Place & { hash?: string }) | { fragment: string; origin?: Place },
    record = true,
    requested?: Pane,
  ) {
    const link = destination && 'fragment' in destination ? destination : undefined
    let target = destination && 'from' in destination ? destination : undefined
    this.dismissCandidates()
    const seq = ++this.navigating
    try {
      let buffer = this.tabs.find((t) => t.path === path) ?? this.libraries.get(path)
      if (!buffer && path.startsWith('go:/') && this.go) {
        const hit = target as Target | undefined
        const context = hit?.context ?? this.active?.context ?? this.active?.path ?? ''
        const text =
          hit?.text ?? (await this.go.query({ operation: 'open', path, context })).targets?.[0]?.text
        if (seq !== this.navigating) return
        if (text === undefined) throw Error(tr('go.stale'))
        this.registerLibrary(path, text, context)
        buffer = this.libraries.get(path)
      }
      if (!buffer && path.startsWith('external:/')) {
        const owner = this.native.owner(path)
        const text = await owner?.open(path)
        if (seq !== this.navigating || owner !== this.native.owner(path)) return
        if (text === undefined) throw Error(tr('file.missing'))
        this.registerLibrary(path, text, this.active?.context || this.active?.path || '')
        buffer = this.libraries.get(path)
      }
      if (!buffer && isScriptLibrary(path) && !this.scriptTypes.files.has(path)) {
        const text = await this.client.ask('source', path)
        if (seq !== this.navigating) return
        if (text !== undefined) this.scriptTypes.files.set(path, text)
      }
      if (!buffer && this.scriptTypes.files.has(path)) {
        this.registerLibrary(
          path,
          this.scriptTypes.files.get(path)!,
          this.active?.context || this.active?.path || '',
        )
        buffer = this.libraries.get(path)
      }
      if (!buffer && path.startsWith('py:/')) {
        const text = await this.environments.get(pythonScope(path))?.source(path)
        if (seq !== this.navigating) return
        if (text === undefined) throw Error(tr('file.missing'))
        this.registerLibrary(path, text, '')
        buffer = this.libraries.get(path)
      }
      if (!buffer && (isScriptLibrary(path) || path.includes(':/'))) throw Error(tr('file.missing'))
      const existing = !!buffer
      const snapshot = this.documents.get(path)
      if (!buffer) buffer = await this.read(path)
      if (seq !== this.navigating) return
      if (link) {
        // Resolve against the buffer we will actually show, including unsaved edits.
        const { text } = buffer
        this.client.update(path, text)
        target = await this.client.ask('anchor', path, 0, link.fragment)
        if (seq !== this.navigating || buffer.text !== text || buffer.path !== path) return
        if (!target) return this.alert(tr('reading.missingLink'))
      } else if (target?.hash) {
        const text = buffer.text
        const disk = existing && !dirty(buffer) ? normalized(await this.project.read(path)) : text
        const hash = await fingerprint(text)
        if (seq !== this.navigating) return
        if (hash !== target.hash || text !== buffer.text || disk !== text || buffer.path !== path) {
          void this.checkDisk(path)
          this.invalidateResults()
          this.alert(tr('search.stale'))
          return
        }
      } else if (
        target &&
        !existing &&
        snapshot !== undefined &&
        snapshot !== buffer.text &&
        !buffer.library
      ) {
        this.addDocument(path, buffer.text)
        this.invalidateResults()
        this.alert(tr('external.stale'))
        return
      }
      const groups = this.panes
      const group =
        requested ??
        groups.find((g) => g.id === target?.pane) ??
        (this.current.tabs.includes(buffer)
          ? this.current
          : (groups.find((g) => g.tabs.includes(buffer)) ?? this.current))
      if (!groups.includes(group)) return
      const same = group === this.current && this.active === buffer
      if (record && (!same || target)) this.history.record(link?.origin ?? this.location())
      if (!same) this.leave()
      if (!this.tabs.includes(buffer)) this.tabs.push(buffer)
      if (!group.tabs.includes(buffer)) group.tabs.push(buffer)
      if (buffer.library) this.sendDocument(path, buffer.text)
      else {
        this.addDocument(path, buffer.text)
        this.reveal(path)
      }
      this.current = group
      const mounted = group.active === buffer && group.view
      group.active = buffer
      this.target = target
      if (mounted) {
        this.updateCursor()
        this.position()
      }
      this.inspect(40)
      this.notify()
      if (existing && !buffer.library && !target?.hash) void this.checkDisk(path)
    } catch (e) {
      if (seq !== this.navigating) return
      if (target?.hash) {
        this.invalidateResults()
        this.alert(tr('search.stale'))
        return
      }
      this.alert(e)
    }
  }
  position() {
    const view = this.editor,
      target = this.target
    if (!view) return
    this.target = undefined
    if (target && this.active?.path === target.path) {
      const anchor = Math.min(view.state.doc.length, target.from)
      const head = Math.min(view.state.doc.length, target.to)
      view.dispatch({
        selection: { anchor, head },
        annotations: navigating.of(true),
        effects: EditorView.scrollIntoView(anchor, { y: 'center' }),
      })
    }
    view.focus()
  }
  back(forward = false) {
    const target = this.history.step(this.location(), forward)
    if (target) void this.open(target.path, target, false)
  }
  lastEdit() {
    const here = this.location()
    let target = this.history.edits.pop()
    while (target && target.path === here?.path && target.to === here.to)
      target = this.history.edits.pop()
    if (target) void this.open(target.path, target)
    else this.alert(tr('nav.noEarlier'))
  }
  closing(group: Pane, tabs: Buffer[]) {
    return tabs.filter((b) => !this.panes.some((g) => g !== group && g.tabs.includes(b)))
  }
  closeTabs(group: Pane, tabs: Buffer[]) {
    if (!this.panes.includes(group) || !tabs.length) return
    const removing = this.closing(group, tabs)
    const switching = group === this.current && !!group.active && tabs.includes(group.active)
    this.dismissCandidates()
    if (switching) {
      this.history.record(this.location())
      this.issues = []
      this.symbols = []
    }
    detach(group, tabs)
    for (const b of removing) {
      this.cancelAutoSave(b)
      this.tabs = this.tabs.filter((t) => t !== b)
      if (!b.library) {
        if (dirty(b)) this.invalidateResults()
        if (b.external?.kind === 'changed') this.addDocument(b.path, normalized(b.external.raw))
        else if (b.external) this.forget([b.path])
        else this.addDocument(b.path, b.saved)
      }
    }
    this.layout = prune(this.layout) ?? pane()
    if (!this.panes.includes(this.current)) this.current = this.panes[0]
    if (!this.tabs.length) this.results = null
    if (switching) {
      if (this.active && !this.active.library) void this.checkDisk(this.active.path)
      if (this.current !== group) {
        this.updateCursor()
        this.editor?.focus()
      }
      this.inspect(40)
    }
    this.notify()
  }
  moveTab(from: Pane, b: Buffer, to: Pane, edge?: Edge, index = to.tabs.length, copy = false) {
    if (!from.tabs.includes(b) || !this.panes.includes(to)) return
    if (edge && from === to && from.tabs.length === 1) copy = true
    const dest = edge ? pane(b) : to
    if (edge) this.layout = split(this.layout, to, dest, edge)
    const oldIndex = dest.tabs.indexOf(b)
    const saved = from.active === b && from.view ? editorPosition(from.view) : from.positions.get(b)
    if (this.active !== b || this.current !== dest) {
      this.history.record(this.location())
      this.leave()
    }
    if (from !== dest && !copy) detach(from, [b])
    if (!edge && !(copy && oldIndex >= 0)) {
      if (oldIndex >= 0) {
        dest.tabs.splice(oldIndex, 1)
        if (oldIndex < index) index--
      }
      dest.tabs.splice(index, 0, b)
    }
    if (saved && from !== dest && !dest.positions.has(b)) dest.positions.set(b, { ...saved })
    this.layout = prune(this.layout) ?? dest
    const mounted = dest.active === b && dest.view
    dest.active = b
    this.current = dest
    if (mounted) {
      this.updateCursor()
      this.position()
    }
    this.inspect(40)
    this.notify()
  }
  mergePanes() {
    const group = this.current
    for (const other of this.panes)
      if (other !== group) {
        for (const b of other.tabs)
          if (!group.tabs.includes(b)) {
            group.tabs.push(b)
            const saved =
              other.active === b && other.view ? editorPosition(other.view) : other.positions.get(b)
            if (saved) group.positions.set(b, saved)
          }
      }
    this.layout = group
    this.notify()
  }
  get canAutoSave() {
    // Import-only browsers download a copy on explicit save.
    return this.autoSave && this.project.mode !== 'import'
  }
  setAutoSave(enabled: boolean) {
    this.autoSave = enabled
    for (const b of this.tabs) this.scheduleAutoSave(b)
    this.notify()
  }
  isSaving(b: Buffer) {
    return this.saving.has(b)
  }
  needsSave(b: Buffer) {
    // Undo can return to the last saved text while a newer snapshot is being written.
    return dirty(b) || this.isSaving(b)
  }
  private cancelAutoSave(b: Buffer) {
    window.clearTimeout(this.scheduled.get(b))
    this.scheduled.delete(b)
  }
  private scheduleAutoSave(b: Buffer) {
    this.cancelAutoSave(b)
    if (
      !this.canAutoSave ||
      b.manualSave ||
      b.external ||
      b.composing ||
      b.saveError ||
      !this.needsSave(b)
    )
      return
    this.scheduled.set(
      b,
      window.setTimeout(() => void this.save(b, true), AUTO_SAVE_DELAY),
    )
  }
  composition(b: Buffer, composing: boolean) {
    b.composing = composing
    this.scheduleAutoSave(b)
    if (!composing && b.external) void this.checkDisk(b.path)
  }
  async flushAutoSave(buffers: Buffer[] = this.tabs) {
    await Promise.all(
      buffers.map(async (b) => {
        while (this.tabs.includes(b) && this.needsSave(b)) {
          const pending = this.saving.get(b)
          if (pending) {
            if (!(await pending)) return
          } else if (
            !this.canAutoSave ||
            b.external ||
            b.manualSave ||
            b.saveError ||
            !(await this.save(b, true))
          )
            return
        }
      }),
    )
  }
  async save(buffer = this.active, silent = false, formatted = false): Promise<boolean> {
    if (!buffer || !this.tabs.includes(buffer)) return false
    if (buffer.library) return true
    this.cancelAutoSave(buffer)
    const pending = this.saving.get(buffer)
    if (pending) {
      if (!(await pending)) return false
      return this.save(buffer, silent, formatted)
    }
    if (buffer.external) {
      if (!silent) {
        buffer.saveError = undefined
        this.notify()
        await this.checkDisk(buffer.path)
        if (buffer.external) buffer.saveError = tr(`external.${buffer.external.kind}`)
      }
      if (!this.tabs.includes(buffer) || buffer.external) {
        if (!silent && buffer.external) this.alert(tr(`external.${buffer.external.kind}`))
        return false
      }
      return this.save(buffer, silent, formatted)
    }
    if (!dirty(buffer)) return true
    const task = this.writeSnapshot(buffer, silent, formatted).finally(() => {
      this.saving.delete(buffer)
      this.notify()
    })
    this.saving.set(buffer, task)
    this.notify()
    return task
  }
  async applyFormat(buffer: Buffer, original: string, text: string) {
    if (text === original) return
    // Formatting back to the last saved text would skip writeSnapshot's
    // normal disk comparison. Keep the draft if that snapshot is stale.
    if (text === buffer.saved && this.tabs.includes(buffer) && !buffer.library) {
      const raw = await this.project.read(buffer.path)
      if (raw !== buffer.original) throw Error(tr('file.changed'))
    }
    const { diff } = await import('@codemirror/merge')
    if (
      !this.tabs.includes(buffer) ||
      buffer.text !== original ||
      buffer.composing ||
      this.isReadOnly(buffer.path)
    )
      throw Error(tr('format.stale'))
    this.applyChanges(buffer, formatChanges(original, text, diff))
  }
  private applyChanges(buffer: Buffer, changes: import('../language/model').Edit[]) {
    const original = buffer.text
    const spec = { changes, annotations: isolateHistory.of('full'), userEvent: 'input.format' }
    const view = this.panes.find((p) => p.active === buffer && p.view)?.view
    if (view) {
      if (view.composing || view.state.doc.toString() !== original) throw Error(tr('format.stale'))
      view.dispatch(spec)
    } else {
      let moved = false
      for (const pane of this.panes) {
        const saved = pane.positions.get(buffer)
        if (!saved) continue
        const tx = saved.state.update(spec)
        saved.state = tx.state
        saved.scroll = saved.scroll?.map(tx.changes)
        if (!moved) this.moveBookmarks(buffer.path, tx.newDoc, tx.changes)
        moved = true
      }
      if (!moved) buffer.beforeFormat ??= original
      this.changed(buffer, applyEdits(original, changes))
    }
  }
  private async writeSnapshot(
    buffer: Buffer,
    silent: boolean,
    formatted: boolean,
    recreate = false,
  ): Promise<boolean> {
    const project = this.project
    if (this.python?.settings.format && !formatted && isPython(buffer.path)) {
      const original = buffer.text
      try {
        await this.python.format(buffer)
      } catch {
        // A newer edit has its own save. Never write it with a stale format.
        if (buffer.text !== original) return false
        // Invalid code and unavailable formatters must not prevent saving.
      }
      if (project !== this.project || !this.tabs.includes(buffer) || buffer.composing) return false
      this.cancelAutoSave(buffer)
      if (!dirty(buffer)) return true
    }
    if (this.go && !formatted && buffer.path.endsWith('.go')) {
      await this.go.formatOnSave(buffer)
      if (project !== this.project || !this.tabs.includes(buffer)) return false
      this.cancelAutoSave(buffer)
      if (!dirty(buffer)) return true
    }
    const previous = buffer.saved
    const { text, path } = buffer
    const raw = encode(buffer)
    try {
      if (this.isReadOnly(path)) throw Error(tr('file.readOnly'))
      if (new Blob([raw]).size > MAX_SIZE) throw Error(tr('file.tooLarge'))
      await project.write(path, raw, recreate ? undefined : buffer.original)
      buffer.manualSave = false
      buffer.external = undefined
      buffer.original = raw
      buffer.saved = text
      if (this.project === project) {
        this.git.saved(path, raw)
        if (/(?:\.gradle(\.kts)?|libs\.versions\.toml|gradle\.properties)$/.test(path))
          this.gradle?.clear(true)
        this.maven?.saved(path)
        this.go?.saved(path, previous, text)
      }
      buffer.saveError = undefined
      if (!silent && this.project === project) {
        this.alert(
          project.mode === 'example'
            ? tr('file.exampleSaved')
            : project.mode === 'import'
              ? tr('file.exported')
              : tr('status.saved') + ' ' + fileName(path),
        )
      }
      return true
    } catch (e) {
      this.cancelAutoSave(buffer)
      if (this.tabs.includes(buffer) && dirty(buffer)) {
        buffer.saveError = e instanceof Error ? e.message : String(e)
        this.alert(tr('file.saveFailed', { file: fileName(path), error: buffer.saveError }))
        void this.checkDisk(path)
      }
      return false
    }
  }
  private async reloadPoms(project: Storage) {
    if (project === this.project) await this.refresh(true, 'maven')
  }
  private replaceBuffer(path: string, raw: string) {
    const b = this.tabs.find((t) => t.path === path)
    const text = normalized(raw)
    if (b) {
      this.mapPositions(path, b.text, text, b)
      b.original = raw
      b.saved = b.text = text
      b.beforeFormat = b.external = b.saveError = undefined
      b.manualSave = false
      this.cancelAutoSave(b)
    }
    if (text.length > 500000) this.client.forget([path])
    this.addDocument(path, text)
  }
  async resolved(path: string, raw: string | null) {
    // The merge command may finish after the user has edited the same tab.
    const b = this.tabs.find((t) => t.path === path)
    if (!b || !this.needsSave(b)) {
      if (raw !== null) this.replaceBuffer(path, raw)
      else if (b) for (const g of this.panes) if (g.tabs.includes(b)) this.closeTabs(g, [b])
    }
    await this.refresh(true)
  }
  async saveAll() {
    const results = await Promise.all(this.tabs.map((b) => this.save(b)))
    return results.every(Boolean) && !this.tabs.some((b) => this.needsSave(b))
  }
  changed(b: Buffer, text: string) {
    if (b.library) return
    this.invalidateResults()
    const before = dirty(b)
    b.text = text
    if (!dirty(b)) {
      b.saveError = undefined
      b.manualSave = false
    }
    this.scheduleAutoSave(b)
    this.scriptTypes.changed()
    this.documents.set(b.path, text)
    this.inspect()
    if (before !== dirty(b) || this.panel === 'search' || this.resultsStale) this.notify()
  }
  sync() {
    const b = this.active
    if (b && !b.library) this.sendDocument(b.path, b.text)
    for (const other of this.tabs)
      if (other !== b && !other.library && dirty(other)) this.sendDocument(other.path, other.text)
  }
  async rename(pos: number, newName: string) {
    const client = this.client,
      b = this.active
    if (
      !b ||
      b.library ||
      !this.python ||
      !isPython(b.path) ||
      !/^[_\p{ID_Start}][\p{ID_Continue}]*$/u.test(newName) ||
      /^(False|None|True|and|as|assert|async|await|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield)$/.test(
        newName,
      )
    )
      throw Error(tr('py.invalidName'))
    this.sync()
    const generation = this.analysis
    await this.python.prepare()
    const updates = await client.ask('rename', b.path, pos, newName)
    if (!updates.length) throw Error(tr('py.noRename'))
    // Read every unopened target and validate the entire edit before changing
    // any document. Newly opened buffers use the regular save/conflict path.
    const all = await Promise.all(
      updates.map(async (change) => ({
        ...change,
        buffer: this.tabs.find((t) => t.path === change.path) ?? (await this.read(change.path)),
      })),
    )
    if (client !== this.client || generation !== this.analysis || b !== this.active)
      throw Error(tr('format.stale'))
    for (const { path, buffer, before, edits } of all) {
      if (
        this.isReadOnly(path) ||
        buffer.library ||
        buffer.composing ||
        buffer.text !== before ||
        this.tabs.some((t) => t.path === path && t !== buffer)
      )
        throw Error(tr('format.stale'))
      applyEdits(before, edits)
    }
    for (const { buffer, edits } of all) {
      if (!this.tabs.includes(buffer)) {
        this.tabs.push(buffer)
        this.current.tabs.push(buffer)
      }
      this.applyChanges(buffer, edits)
    }
    this.notify()
  }
  quickFix(b: Buffer, issue: Issue) {
    if (
      this.active !== b ||
      !issue.fix ||
      !this.issues.includes(issue) ||
      this.check === 'checking' ||
      b.composing ||
      this.isReadOnly(b.path)
    )
      return
    this.applyChanges(b, issue.fix.edits)
  }
  jdkChanged() {
    this.gradle?.clear(true)
    this.invalidateLibraries()
    if (this.maven?.poms.length) this.maven.invalidate()
  }
  invalidateLibraries(kind: 'java' | 'go' | 'python' | 'script' | 'native' = 'java', module?: string) {
    if (kind === 'python') this.navigating++
    const matches = (path: string) =>
      (module === undefined || pythonScope(path) === module) &&
      (path.startsWith('external:/')
        ? 'native'
        : isScriptLibrary(path)
          ? 'script'
          : path.startsWith('go:/')
            ? 'go'
            : path.startsWith('py:/')
              ? 'python'
              : 'java') === kind
    if (kind === 'java') this.libraryRevision++
    this.associated = undefined
    this.javaError = ''
    this.dismissCandidates()
    for (const group of this.panes) {
      const libraries = group.tabs.filter((t) => t.library && matches(t.path))
      if (libraries.length) this.closeTabs(group, libraries)
    }
    for (const path of this.libraries.keys())
      if (matches(path)) {
        this.history.forget(path)
        this.libraries.delete(path)
        if (!isScriptLibrary(path)) this.client.forget([path])
      }
    this.inspect(0)
  }
  private registerLibrary(path: string, text: string, context: string) {
    if (!this.libraries.has(path)) {
      // Retain recently closed sources for Back/Forward, even across split panes.
      if (this.libraries.size >= 16) {
        for (const [name, buffer] of this.libraries) {
          if (this.tabs.includes(buffer)) continue
          this.history.forget(name)
          this.libraries.delete(name)
          if (!isScriptLibrary(name)) this.client.forget([name])
          break
        }
      }
      this.libraries.set(path, { path, text, saved: text, original: text, library: true, context })
    }
  }
  openLibrary({ path, text, from, to }: JavaSource, context: string) {
    this.registerLibrary(path, text, context)
    return this.open(path, { path, from, to })
  }
  inspect(delay = 350) {
    const seq = ++this.analysis
    window.clearTimeout(this.timer)
    const b = this.active
    if (b && this.pluginEnabled(b.path)) this.native.owner(b.path, true)
    if (!b || b.text.length > 500000 || !this.pluginEnabled(b.path)) {
      this.symbols = []
      this.check = 'off'
      this.issues = []
      return
    }
    this.selectPython(b.path)
    this.check = 'checking'
    this.issues = []
    // Keep compiler and vet reports visible while the new tab awaits live diagnostics.
    if (!this.issues.length && this.go?.trusted) this.issues = this.go.reportedIssues(b)
    this.timer = window.setTimeout(async () => {
      if (seq !== this.analysis || b !== this.active) return
      this.sync()
      try {
        if (b.library) {
          this.sendDocument(b.path, b.text)
          const symbols = await this.services.request('documentSymbols', b.path)
          if (seq !== this.analysis || b !== this.active) return
          this.symbols = symbols
          this.check = 'off'
          this.notify()
          return
        }
        if (pluginFor(b.path)?.engine === 'typescript') await this.scriptTypes.load(b.path)
        if (isPython(b.path)) await this.python?.prepare()
        if (seq !== this.analysis || b !== this.active) return
        const result = await this.services.request('diagnostics', b.path)
        if (seq !== this.analysis || b !== this.active) return
        if (this.maven && isPom(b.path) && !dirty(b))
          result.issues.push(...this.maven.issues(b.path, b.text))
        if (
          this.go?.trusted &&
          (b.path.endsWith('.go') || this.go.problems.some((p) => p.path === b.path))
        ) {
          const issues = await this.go.issues(b)
          if (seq !== this.analysis || b !== this.active) return
          if (b.path.endsWith('.go') && this.go.sdk?.gopls && this.go.owner(b.path)) {
            result.issues = issues
            result.check = this.go.languageFailed ? 'failed' : 'ready'
          } else result.issues.push(...issues)
        }
        if (pluginFor(b.path)?.id === 'Java') {
          try {
            const native = await analyzeJava(this.project.nativeId, b.path, b.text)
            if (seq !== this.analysis || b !== this.active) return
            if (native) {
              result.issues = native.issues
              result.check = 'ready'
            }
            this.javaError = ''
          } catch (error) {
            if (seq !== this.analysis || b !== this.active) return
            result.check = 'failed'
            if (this.javaError !== String(error)) this.alert(error)
            this.javaError = String(error)
          }
        }
        this.check = result.check ?? 'off'
        if (isPython(b.path) && this.partial && this.check === 'ready') this.check = 'partial'
        this.issues = result.issues.map((issue) => {
          if ('message' in issue) return issue
          const { from, to, severity, code } = issue
          const message =
            issue.code !== 'java.incompatible'
              ? tr(code)
              : tr(code, { actual: issue.actual, expected: issue.expected })
          return { from, to, severity, message }
        })
        this.symbols = result.symbols
        if (this.editor)
          this.editor.dispatch(
            setDiagnostics(
              this.editor.state,
              this.issues.map((issue) =>
                issue.fix
                  ? {
                      ...issue,
                      actions: [{ name: issue.fix.label, apply: () => this.quickFix(b, issue) }],
                    }
                  : issue,
              ),
            ),
          )
        this.notify()
      } catch (e) {
        if (seq === this.analysis && b === this.active) {
          this.check = 'failed'
          if (this.editor) this.editor.dispatch(setDiagnostics(this.editor.state, []))
          this.alert(e)
        }
      }
    }, delay)
  }
  dismissCandidates() {
    this.lookup++
    if (!this.candidates) return
    this.candidates = undefined
    this.notify()
  }
  pinCandidates() {
    const list = this.candidates
    if (!list) return
    this.candidates = undefined
    this.resultsStale = false
    this.matches = list.hits
    this.matchName = list.name
    this.showResults(list.kind)
    this.editor?.focus()
  }
  async related(pos: number, scope: import('../language/related').RelatedScope, preview: boolean) {
    const view = this.editor,
      b = this.active
    if (!view || !b) return
    if (!this.pluginEnabled(b.path)) return this.alert(tr('language.off'))
    if (b.text.length > 500_000) return this.alert(tr('language.large'))
    this.dismissCandidates()
    this.sync()
    const seq = this.lookup
    const revision = this.searchRevision
    try {
      if (isPython(b.path)) await this.python?.prepare()
      if (pluginFor(b.path)?.engine === 'typescript') await this.scriptTypes.load(b.path)
      if (seq !== this.lookup || b !== this.active) return
      if (revision !== this.searchRevision) return this.alert(tr('external.stale'))
      const hits = await this.client.ask('related', b.path, pos, scope)
      if (seq !== this.lookup || b !== this.active) return
      if (revision !== this.searchRevision) return this.alert(tr('external.stale'))
      if (!hits.length) return this.alert(tr('nav.noRelated'))
      const word = view.state.wordAt(pos)
      view.dispatch({
        selection: { anchor: pos },
        annotations: navigating.of(true),
        effects: closeHoverTooltips,
      })
      if (hits.length === 1 && !preview) return void this.open(hits[0].path, hits[0])
      this.candidates = {
        kind: 'related',
        name: word ? view.state.sliceDoc(word.from, word.to) : fileName(b.path),
        anchor: pos,
        hits,
      }
      this.notify()
    } catch (e) {
      if (seq === this.lookup) this.alert(e)
    }
  }
  async loadTargets(path: string, text: string, pos: number) {
    if ((!this.partial && !this.indexing) || this.project.single || path.includes(':/')) return
    const client = this.client
    const files = candidates(path, text, pos, this.project.entries, this.documents)
    await Promise.all(
      files
        .filter((p) => this.pluginEnabled(p))
        .map((p) =>
          this.loadInput(p, client).catch(() => {
            /* A disappeared or non-text file cannot be a navigation target. */
          }),
        ),
    )
  }
  private async loadInput(path: string, client: LanguageClient) {
    const loaded = this.documents.get(path) ?? normalized(await this.project.read(path))
    if (client !== this.client || (!this.registry.paths.has(path) && !this.documents.has(path))) return
    const snapshot = this.documents.get(path) ?? loaded
    if (!this.documents.has(path)) this.addDocument(path, snapshot)
    client.update(path, snapshot)
  }
  async loadScriptLibraries(path: string) {
    const client = this.client
    // Project discovery covers the whole tree, including entries beyond the
    // initial source index. Read only the requested project's entry point.
    await this.loadInput(path, client)
    if (client !== this.client) return
    await this.scriptTypes.load(path)
    if (client === this.client) this.notify()
  }
  async navigate(
    pos: number,
    explicitReferences = false,
    implementation = false,
    retry = true,
  ): Promise<void> {
    this.dismissCandidates()
    const b = this.active
    if (!b) return
    this.associated = undefined
    if (!this.pluginEnabled(b.path)) {
      this.alert(tr('plugin.off', { name: pluginFor(b.path)!.id }))
      return
    }
    if (this.analysisPaused) {
      this.alert(tr('language.large'))
      return
    }
    if (b.text.length > 500000) this.client.update(b.path, b.text)
    const request = this.lookup
    const revision = this.searchRevision
    const { path, text } = b
    const word = this.editor?.state.wordAt(pos)
    const stale = () => this.lookup !== request || b !== this.active || revision !== this.searchRevision
    this.sync()
    try {
      let refs = explicitReferences
      const lookup = (op: 'references' | 'definition' | 'implementation') =>
        this.services.request(op, b.path, pos) as Promise<LanguageTarget[]>
      let hits = await lookup(implementation ? 'implementation' : refs ? 'references' : 'definition')
      if (stale()) return
      if (
        !implementation &&
        !refs &&
        hits.length === 1 &&
        hits[0].path === b.path &&
        hits[0].from <= pos &&
        pos <= hits[0].to
      ) {
        refs = true
        hits = await lookup('references')
        if (stale()) return
      }
      if (refs)
        hits = hits.filter(
          (h) => !h.path.includes(':/') && !isScriptLibrary(h.path) && !dependencyPath(h.path),
        )
      if (hits.length > 1) {
        const libraries = [
          ...new Set(
            hits
              .map((h) => h.path)
              .filter((p) => isScriptLibrary(p) && this.snapshotText(p) === undefined),
          ),
        ]
        await Promise.all(
          libraries.slice(0, 12).map(async (path) => {
            const text = await this.client.ask('source', path)
            if (text !== undefined && !stale()) this.scriptTypes.files.set(path, text)
          }),
        )
        if (stale()) return
      }
      for (const hit of hits) {
        if (hit.text && hit.path.includes(':/'))
          this.registerLibrary(hit.path, hit.text, hit.context ?? b.context ?? b.path)
      }
      if (hits.length === 1) this.associated = hits[0].associated
      hits.sort((a, c) => {
        if (a.path === c.path) return a.from - c.from
        if (a.path === b.path) return -1
        if (c.path === b.path) return 1
        return a.path.localeCompare(c.path)
      })
      hits = hits.filter((h, i) => !i || h.path !== hits[i - 1].path || h.from !== hits[i - 1].from)
      if (!hits.length) {
        const line = b.text.slice(
          b.text.lastIndexOf('\n', pos - 1) + 1,
          b.text.indexOf('\n', pos) < 0 ? undefined : b.text.indexOf('\n', pos),
        )
        const plugin = pluginFor(b.path)
        if (
          plugin?.id === 'Shell' &&
          /(?:^|[;|&])\s*(?:source|\.|bash|sh|zsh)\s+[^;\n]*[$\x60*?]/.test(line)
        )
          return this.alert(tr('reading.dynamic'))
        if (!refs && !implementation && plugin?.engine === 'syntax' && !plugin.profile.server)
          return this.alert(tr('reading.missingLink'))
        this.alert(
          implementation
            ? tr('go.noImplementation')
            : refs
              ? tr('nav.noReferences')
              : this.scriptTypes.missing.has(b.path)
                ? tr('reading.missing')
                : tr(
                    this.native.owner(b.path)?.state === 'reading.ready'
                      ? 'reading.missingTarget'
                      : (this.native.owner(b.path)?.state ?? 'reading.unsupported'),
                  ),
        )
        return
      }
      this.editor?.dispatch({
        selection: { anchor: pos },
        annotations: navigating.of(true),
        effects: closeHoverTooltips,
      })
      if (!explicitReferences && hits.length === 1) {
        return void this.open(hits[0].path, hits[0])
      }
      this.candidates = {
        kind: implementation ? 'related' : refs ? 'references' : 'definitions',
        name: word ? b.text.slice(word.from, word.to) : '',
        anchor: word?.from ?? pos,
        hits,
      }
      this.notify()
    } catch (e) {
      if (!stale()) this.alert(e)
    } finally {
      if (request === this.lookup && b === this.active && revision !== this.searchRevision) {
        if (retry && b.path === path && b.text === text)
          await this.navigate(pos, explicitReferences, implementation, false)
        else this.alert(tr('external.stale'))
      }
    }
  }
  moveBookmarks(path: string, doc: Text, changes: ChangeSet) {
    if (!this.bookmarks.some((m) => m.path === path)) return
    const marks = remapBookmarks(this.bookmarks, path, doc, changes)
    if (marks === this.bookmarks) return
    this.bookmarks = marks
    persistBookmarks(this.project, this.bookmarks)
  }
  removeBookmark(mark: Bookmark) {
    this.bookmarks = this.bookmarks.filter((m) => m !== mark)
    persistBookmarks(this.project, this.bookmarks)
    this.notify()
  }
  bookmark(pos = this.editor?.state.selection.main.head, digit?: BookmarkDigit) {
    if (!this.active || this.active.library || !this.editor || pos === undefined) return
    const { from, number } = this.editor.state.doc.lineAt(pos)
    const path = this.active.path
    const old = this.bookmarks.find((m) => m.path === path && m.line === number)
    if (old && digit === undefined) this.removeBookmark(old)
    else {
      // A number is unique within the project. Reassigning it keeps the old line bookmarked.
      const next = old?.digit === digit ? undefined : digit
      const others = this.bookmarks
        .filter((m) => m !== old)
        .map((m) => (next !== undefined && m.digit === next ? { ...m, digit: undefined } : m))
      this.bookmarks = [...others, { ...point(path, from), line: number, digit: next }].sort(orderMarks)
      persistBookmarks(this.project, this.bookmarks)
      this.notify()
    }
    this.editor.focus()
  }
  jumpBookmark(digit: BookmarkDigit) {
    const target = this.bookmarks.find((m) => m.digit === digit)
    if (!target) return this.alert(tr('bookmark.missing', { number: digit }))
    void this.open(target.path, target)
  }
  stepBookmark(direction: 1 | -1) {
    if (!this.bookmarks.length) return this.alert(tr('bookmark.none'))
    const all = [...this.bookmarks].sort(orderMarks)
    if (direction < 0) all.reverse()
    const current = { ...point(this.active?.path ?? ''), line: this.cursor.line }
    const target = all.find((m) => direction * orderMarks(m, current) > 0) ?? all[0]
    void this.open(target.path, target)
  }
}
