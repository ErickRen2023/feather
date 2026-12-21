import { tr } from '../i18n'
import { Text, type ChangeSet } from '@codemirror/state'
import {
  type Bookmark,
  type BookmarkDigit,
  persistBookmarks,
  readBookmarks,
  remapBookmarks,
  orderMarks,
} from './bookmarks'
import { GoSession, type Target } from './go'
import { MavenSession, isPom } from './maven'
import { GitSession } from './git'
import { pluginFor } from '../language/plugins'
import { Transaction } from '@codemirror/state'
import type { ViewUpdate } from '@codemirror/view'
import { detach, leaves, pane, prune, split, type Layout, type Pane, type Edge } from './layout'
import { CaretHistory, mirrored, navigating, place, type Place } from './history'
import { closeHoverTooltips, EditorView } from '@codemirror/view'
import { setDiagnostics } from '@codemirror/lint'
import { LanguageClient } from '../language/client'
import { analyzeJava, type JavaSource } from '../language/java'
import { fileName, parent, type Issue, type Location, type SymbolInfo } from '../language/model'
import { exampleStorage, firstTabs, mainFile, MAX_SIZE, type Storage } from './storage'

export type Buffer = {
  path: string
  original: string
  text: string
  saved: string
  saveError?: string
  composing?: boolean
  beforeFormat?: string
  reload?: number
  library?: boolean
  context?: string
}
export type Panel = 'project' | 'search' | 'structure' | 'bookmarks'
export type ResultPanel = 'issues' | 'references' | 'definitions' | 'related'
export type NavigationCandidates = {
  kind: 'references' | 'definitions' | 'related'
  name: string
  anchor: number
  hits: import('../language/related').RelatedHit[]
}

const normalized = (raw: string) => raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
export const dirty = (buffer: Buffer) => buffer.text !== buffer.saved
const AUTO_SAVE_DELAY = 500
export function encode(buffer: Buffer) {
  return (
    (buffer.original.startsWith('\uFEFF') ? '\uFEFF' : '') +
    (buffer.original.includes('\r\n') ? buffer.text.replace(/\n/g, '\r\n') : buffer.text)
  )
}
const isText =
  /(\.(jsx?|mjs|cjs|[cm]?ts|tsx|py[wi]?|java|rs|go|c|h|hpp|cpp|cc|cxx|rb|php|kt|kts|cs|scala|vue|svelte|swift|json|jsonc|xml|css|scss|html?|ya?ml|sql|sh|toml|md|markdown|mkd|txt|lua|dart|zig|properties)|Dockerfile|Makefile|\.gitignore)$/i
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
      !!this.project.entries.find((e) => e.path === path)?.readOnly ||
      (path.endsWith('.go') && path.split('/').includes('vendor') && !!this.go?.detected)
    )
  }
  maven?: MavenSession
  libraryRevision = 0
  associated?: Location

  libraryContexts() {
    if (this.project.nativeId === undefined || this.project.single || !this.pluginEnabled('Main.java'))
      return
    if (!this.maven?.poms.length && !this.project.entries.some((e) => e.path.endsWith('.java'))) return
    return this.maven?.modules.map((m) => ({ name: m.name, context: m.pom })) ?? []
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
  client!: LanguageClient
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
  issues: Issue[] = []
  symbols: SymbolInfo[] = []
  matches: Location[] = []
  matchName = ''
  candidates?: NavigationCandidates
  panel: Panel | null = 'project'
  results: ResultPanel | null = null
  message = ''
  busy = false
  indexing = false
  partial = false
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
    const go = this.pluginEnabled('main.go')
    this.disabledPlugins = disabled
    if (go !== this.pluginEnabled('main.go')) {
      this.startGo()
      this.invalidateLibraries('go')
    }
    if (java !== this.pluginEnabled('Main.java')) this.startMaven()
    this.dismissCandidates()
    this.symbols = []
    this.issues = []
    this.matches = []
    if (this.results !== 'issues') this.results = null
    // Rebuild the analysis session from enabled buffers only. This also evicts
    // disabled declarations from imported types, completion and global symbols.
    this.client.dispose()
    this.client = new LanguageClient()
    for (const [path, text] of this.documents) this.sendDocument(path, text)
    if (this.editor) this.editor.dispatch(setDiagnostics(this.editor.state, []))
    this.inspect(0)
    this.notify()
  }
  private sendDocument(path: string, text: string) {
    if (text.length <= 500_000 && this.pluginEnabled(path)) this.client.update(path, text)
  }
  private addDocument(path: string, text: string) {
    this.documents.set(path, text)
    if (this.bookmarks.some((m) => m.path === path))
      this.bookmarks = remapBookmarks(this.bookmarks, path, Text.of(text.split('\n')))
    this.sendDocument(path, text)
  }
  async load(project: Storage) {
    this.dismissCandidates()
    for (const b of this.tabs) this.cancelAutoSave(b)
    this.generation++
    this.navigating++
    this.analysis++
    this.project = project
    this.associated = undefined
    this.startMaven()
    this.startGo()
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
    this.client?.dispose()
    this.client = new LanguageClient()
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
          (e) => !e.folder && /^(src\/)?(main|index|app)\.(tsx?|jsx?|py|go|rs|java|cpp)$/i.test(e.path),
        ) ?? project.entries.find((e) => /^readme\.md$/i.test(e.path))
      if (start) await this.open(start.path)
    }
    if (init !== this.generation) return
    this.notify()
    void this.index()
  }
  private async index() {
    const generation = this.generation
    this.indexing = true
    this.partial = !!this.project.truncated
    this.notify()
    const queue = this.project.entries.filter(
      (e) =>
        !e.folder && isText.test(e.path) && e.size <= 350000 && !/(\.min\.|lock\.json$)/.test(e.path),
    )
    let total = 0
    for (let i = 0; i < queue.length; i += 8) {
      if (generation !== this.generation) return
      if (total >= 6 * 1024 * 1024 || i >= 800) {
        this.partial = true
        break
      }
      await Promise.all(
        queue.slice(i, i + 8).map(async ({ path }) => {
          if (this.tabs.some((t) => t.path === path)) return
          try {
            const text = normalized(await this.project.read(path))
            if (generation !== this.generation || this.tabs.some((t) => t.path === path)) return
            total += text.length
            if (text.length <= 350000) this.addDocument(path, text)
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
  async refresh(reloadClean = false, source?: 'maven' | 'go' | 'generated') {
    const project = this.project
    try {
      const listing = await project.list()
      if (project !== this.project) return
      if (reloadClean) {
        const files = new Set(listing.entries.filter((e) => !e.folder).map((e) => e.path))
        // Refresh all clean open buffers after a branch operation, including inactive split views.
        for (const b of [...this.tabs]) {
          if (b.library || this.needsSave(b)) continue
          let raw: string | null = null
          if (files.has(b.path) || listing.truncated) {
            try {
              raw = await project.read(b.path)
            } catch {
              this.alert(tr('file.reloadFailed', { file: b.path }))
              continue
            }
          }
          if (project !== this.project) return
          if (this.tabs.includes(b) && !this.needsSave(b) && raw !== b.original)
            this.replaceBuffer(b.path, raw)
        }
      }
      // A dependency refresh should not tear down other languages' workers.
      // Generation can replace existing sources without changing their size.
      const unchanged =
        source === 'go' &&
        project.entries.length === listing.entries.length &&
        project.entries.every(
          (entry, i) => entry.path === listing.entries[i].path && entry.size === listing.entries[i].size,
        )
      Object.assign(project, listing)
      if (unchanged) {
        this.inspect(0)
        this.notify()
        return
      }
      this.dismissCandidates()
      this.analysis++
      if (!source) this.go?.invalidate()
      if (!source && (this.maven?.poms.length || listing.entries.some((e) => isPom(e.path))))
        this.maven?.invalidate()
      this.generation++
      this.client?.dispose()
      this.client = new LanguageClient()
      this.documents.clear()
      for (const b of this.tabs) if (!b.library) this.addDocument(b.path, b.text)
      void this.index()
      if (!reloadClean) this.alert(tr('project.refreshed'))
    } catch (e) {
      this.alert(e)
    }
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
    if (folder) await this.project.mkdir(path)
    else await this.project.write(path, '')
    this.project.entries = [...this.project.entries, { path, folder, size: 0 }]
    this.maven?.saved(path)
    this.go?.saved(path)
    this.reveal(path)
    if (!folder) {
      this.git.saved(path, '')
      await this.open(path)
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
          if (saved) saved.state = saved.state.update(changes).state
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
  async open(path: string, target?: Place, record = true, requested?: Pane) {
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
      if (!buffer) buffer = await this.read(path)
      if (seq !== this.navigating) return
      const groups = this.panes
      const group =
        requested ??
        groups.find((g) => g.id === target?.pane) ??
        (this.current.tabs.includes(buffer)
          ? this.current
          : (groups.find((g) => g.tabs.includes(buffer)) ?? this.current))
      if (!groups.includes(group)) return
      const same = group === this.current && this.active === buffer
      if (record && (!same || target)) this.history.record(this.location())
      if (!same) this.leave()
      if (!this.tabs.includes(buffer)) this.tabs.push(buffer)
      if (!group.tabs.includes(buffer)) group.tabs.push(buffer)
      if (!buffer.library) {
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
    } catch (e) {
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
      if (!b.library) this.addDocument(b.path, b.saved)
    }
    this.layout = prune(this.layout) ?? pane()
    if (!this.panes.includes(this.current)) this.current = this.panes[0]
    if (!this.tabs.length) this.results = null
    if (switching) {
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
    const saved =
      from.active === b && from.view
        ? {
            state: from.view.state,
            top: from.view.scrollDOM.scrollTop,
            left: from.view.scrollDOM.scrollLeft,
          }
        : from.positions.get(b)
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
              other.active === b && other.view
                ? {
                    state: other.view.state,
                    top: other.view.scrollDOM.scrollTop,
                    left: other.view.scrollDOM.scrollLeft,
                  }
                : other.positions.get(b)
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
    if (!this.canAutoSave || b.composing || b.saveError || !this.needsSave(b)) return
    this.scheduled.set(
      b,
      window.setTimeout(() => void this.save(b, true), AUTO_SAVE_DELAY),
    )
  }
  composition(b: Buffer, composing: boolean) {
    b.composing = composing
    this.scheduleAutoSave(b)
  }
  async flushAutoSave(buffers: Buffer[] = this.tabs) {
    await Promise.all(
      buffers.map(async (b) => {
        while (this.tabs.includes(b) && this.needsSave(b)) {
          const pending = this.saving.get(b)
          if (pending) {
            if (!(await pending)) return
          } else if (!this.canAutoSave || b.saveError || !(await this.save(b, true))) return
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
    const { diff } = await import('@codemirror/merge')
    if (
      !this.tabs.includes(buffer) ||
      buffer.text !== original ||
      buffer.composing ||
      this.isReadOnly(buffer.path)
    )
      throw Error(tr('format.stale'))
    const changes = diff(original, text, { timeout: 50 }).map(({ fromA, toA, fromB, toB }) => ({
      from: fromA,
      to: toA,
      insert: text.slice(fromB, toB),
    }))
    const spec = { changes, userEvent: 'input.format' }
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
        if (!moved) this.moveBookmarks(buffer.path, tx.newDoc, tx.changes)
        moved = true
      }
      this.changed(buffer, text)
    }
  }
  private async writeSnapshot(buffer: Buffer, silent: boolean, formatted: boolean): Promise<boolean> {
    const project = this.project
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
      if (new Blob([raw]).size > MAX_SIZE) throw Error(tr('file.tooLarge'))
      await project.write(path, raw, buffer.original)
      buffer.original = raw
      buffer.saved = text
      if (this.project === project) {
        this.git.saved(path, raw)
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
      }
      return false
    }
  }
  private async reloadPoms(project: Storage) {
    const paths = new Set(this.maven?.poms)
    const current = project.entries.filter((e) => !e.folder && isPom(e.path))
    if (current.length !== paths.size || current.some((e) => !paths.has(e.path))) {
      await this.refresh(true, 'maven')
      return
    }
    for (const b of this.tabs) {
      if (!paths.has(b.path) || this.needsSave(b)) continue
      const raw = await project.read(b.path).catch(() => null)
      if (project !== this.project) return
      if (raw !== null && raw !== b.original && this.tabs.includes(b) && !this.needsSave(b)) {
        this.replaceBuffer(b.path, raw)
        this.inspect(0)
        this.notify()
      }
    }
  }

  private replaceBuffer(path: string, raw: string | null) {
    const b = this.tabs.find((t) => t.path === path)
    if (b) {
      if (raw === null) {
        for (const g of this.panes) if (g.tabs.includes(b)) this.closeTabs(g, [b])
      } else {
        b.original = raw
        b.beforeFormat = undefined
        b.saved = b.text = normalized(raw)
        b.reload = (b.reload ?? 0) + 1
        b.saveError = undefined
        for (const g of this.panes) g.positions.delete(b)
      }
    }
    this.history.forget(path)
    if (raw === null) this.documents.delete(path)
    else this.addDocument(path, normalized(raw))
  }
  async resolved(path: string, raw: string | null) {
    this.replaceBuffer(path, raw)
    await this.refresh(true)
  }
  async saveAll() {
    const results = await Promise.all(this.tabs.map((b) => this.save(b)))
    return results.every(Boolean) && !this.tabs.some((b) => this.needsSave(b))
  }
  changed(b: Buffer, text: string) {
    if (b.library) return
    this.associated = undefined
    this.dismissCandidates()
    const before = dirty(b)
    b.text = text
    if (!dirty(b)) b.saveError = undefined
    this.scheduleAutoSave(b)
    this.documents.set(b.path, text)
    this.inspect()
    if (before !== dirty(b)) this.notify()
  }
  sync() {
    const b = this.active
    if (b && !b.library) this.sendDocument(b.path, b.text)
  }
  jdkChanged() {
    this.invalidateLibraries()
    if (this.maven?.poms.length) this.maven.invalidate()
  }
  invalidateLibraries(kind: 'java' | 'go' = 'java') {
    const matches = (path: string) => path.startsWith('go:/') === (kind === 'go')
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
    if (!b || b.library || b.text.length > 500000 || !this.pluginEnabled(b.path)) return
    // Keep compiler and vet reports visible while the new tab awaits live diagnostics.
    if (!this.issues.length && this.go?.trusted) this.issues = this.go.reportedIssues(b)
    this.timer = window.setTimeout(async () => {
      if (seq !== this.analysis || b !== this.active) return
      this.sync()
      try {
        const result = await this.client.ask('inspect', b.path)
        if (seq !== this.analysis || b !== this.active) return
        if (this.maven && isPom(b.path) && !dirty(b))
          result.issues.push(...this.maven.issues(b.path, b.text))
        if (
          this.go?.trusted &&
          (b.path.endsWith('.go') || this.go.problems.some((p) => p.path === b.path))
        ) {
          const issues = await this.go.issues(b)
          if (seq !== this.analysis || b !== this.active) return
          if (b.path.endsWith('.go') && this.go.sdk?.gopls) result.issues = issues
          else result.issues.push(...issues)
        }
        if (pluginFor(b.path)?.id === 'Java') {
          try {
            const native = await analyzeJava(this.project.nativeId, b.path, b.text)
            if (seq !== this.analysis || b !== this.active) return
            if (native) result.issues = native.issues
            this.javaError = ''
          } catch (error) {
            if (seq !== this.analysis || b !== this.active) return
            if (this.javaError !== String(error)) this.alert(error)
            this.javaError = String(error)
          }
        }
        this.issues = result.issues.map((issue) => {
          if ('message' in issue) return issue
          const { from, to, severity, code } = issue
          const message =
            issue.code === 'java.syntax'
              ? tr(code)
              : tr(code, { actual: issue.actual, expected: issue.expected })
          return { from, to, severity, message }
        })
        this.symbols = result.symbols
        if (this.editor) this.editor.dispatch(setDiagnostics(this.editor.state, this.issues))
        this.notify()
      } catch (e) {
        if (seq === this.analysis && b === this.active) this.alert(e)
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
    this.matches = list.hits
    this.matchName = list.name
    this.showResults(list.kind)
    this.editor?.focus()
  }
  async related(pos: number, scope: import('../language/related').RelatedScope, preview: boolean) {
    const view = this.editor,
      b = this.active
    if (!view || !b) return
    if (!this.pluginEnabled(b.path) || b.text.length > 500000) return this.alert(tr('language.off'))
    this.dismissCandidates()
    this.sync()
    const seq = this.lookup
    try {
      const hits = await this.client.ask('related', b.path, pos, scope)
      if (seq !== this.lookup || b !== this.active) return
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
  async navigate(pos: number, explicitReferences = false, implementation = false) {
    this.dismissCandidates()
    const b = this.active
    if (!b || (b.library && explicitReferences && !b.path.startsWith('go:/'))) return
    this.associated = undefined
    if (!this.pluginEnabled(b.path)) {
      this.alert(tr('plugin.off', { name: pluginFor(b.path)!.id }))
      return
    }
    if (b.text.length > 500000) {
      this.alert(tr('language.large'))
      return
    }
    const request = this.lookup
    const word = this.editor?.state.wordAt(pos)
    const stale = () => this.lookup !== request || b !== this.active
    this.sync()
    try {
      let refs = explicitReferences
      let hits: Location[] = []
      const go =
        b.path.endsWith('.go') && this.go?.trusted && this.go.modules.length ? this.go : undefined
      if (go) {
        const context = b.context ?? b.path
        const lookup = async (operation: 'definition' | 'references' | 'implementation') => {
          const result = await go.query({ operation, path: b.path, context, pos, text: b.text })
          return (result.targets ?? []).map((hit) => ({ ...hit, context }))
        }
        hits = await lookup(implementation ? 'implementation' : refs ? 'references' : 'definition')
        if (stale()) return
        if (
          !implementation &&
          !refs &&
          hits.some((h) => h.path === b.path && h.from <= pos && pos <= h.to)
        ) {
          refs = true
          hits = await lookup('references')
          if (stale()) return
        }
      } else if (!refs) {
        if (!b.library) hits = await this.client.ask('definition', b.path, pos)
        if (stale()) return
        refs = hits.some((h) => h.path === b.path && h.from <= pos && pos <= h.to)
        if (!refs && word && pluginFor(b.path)?.id === 'Java') {
          let target: JavaSource | null | undefined
          const context = b.context ?? b.path
          try {
            const report = await analyzeJava(this.project.nativeId, b.path, b.text, pos, context)
            if (stale()) return
            if (!report && !hits.length) return this.alert(tr('java.requiresDesktop'))
            target = report?.target
            if (report?.resolved) hits = []
            if (target && report?.related)
              this.associated = { path: target.path, from: report.related[0], to: report.related[1] }
          } catch (error) {
            if (stale()) return
            if (!hits.length) return this.alert(error)
          }
          if (target) {
            this.editor?.dispatch({
              selection: { anchor: pos },
              annotations: navigating.of(true),
              effects: closeHoverTooltips,
            })
            if (!target.text || target.path === b.path) return void this.open(target.path, target)
            return void this.openLibrary(target, context)
          }
        }
      }
      if (refs && !go) {
        hits = await this.client.ask('references', b.path, pos)
        if (stale()) return
      }
      hits.sort((a, c) => {
        if (a.path === c.path) return a.from - c.from
        if (a.path === b.path) return -1
        if (c.path === b.path) return 1
        return a.path.localeCompare(c.path)
      })
      hits = hits.filter((h, i) => !i || h.path !== hits[i - 1].path || h.from !== hits[i - 1].from)
      if (!hits.length) {
        this.alert(
          implementation
            ? tr('go.noImplementation')
            : refs
              ? tr('nav.noReferences')
              : tr('nav.noDefinition'),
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
