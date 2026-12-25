import serverUrl from 'browser-basedpyright/dist/pyright.worker.js?url&no-inline'
import bootstrap from './pyright.js?url&no-inline'
import { pythonConfig } from './pythonConfig'
import { WorkerRpc } from './rpc'
import {
  Lines,
  plain,
  signature,
  suggestions,
  type CompletionItem,
  type Markup,
  type Range,
  type SignatureHelp,
  type TextEdit,
} from './protocol'
import { family, type Issue, type Location, type PythonEnvironment, type Suggestion } from './model'
import type { ProjectIndex } from './indexer'
import { parserFor } from './parsers'

type Hit = { uri: string; range: Range }
type Report = {
  uri: string
  version: number
  diagnostics: { range: Range; message: string; severity?: number; code?: string }[]
}
type WorkspaceEdit = {
  documentChanges?: { textDocument: { uri: string }; edits: TextEdit[] }[]
  changes?: Record<string, TextEdit[]>
}
import { pythonPath } from './model'
const project = '/project/'
const stubs = '/typeshed-fallback/'
const site = '/site/'
const file = (input: string) => virtualFile(pythonPath(input))
const virtualFile = (path: string) =>
  path.startsWith('py:/site/') || path.startsWith('py:/runtime/')
    ? path.slice(3)
    : path.startsWith('py:/')
      ? stubs + path.slice(4)
      : project + path
const uri = (path: string) => 'file://' + file(path).split('/').map(encodeURIComponent).join('/')
function pathOf(url: string) {
  const name = decodeURIComponent(new URL(url).pathname)
  if (name.startsWith(project)) return name.slice(project.length)
  if (name.startsWith(stubs)) return 'py:/' + name.slice(stubs.length)
  if (name.startsWith('/runtime/') || name.startsWith(site)) return 'py:' + name
}
const library = (path: string) => path.startsWith('py:/')
const docs = (index: ProjectIndex, env?: PythonEnvironment) =>
  [...index.contents].filter(
    ([p]) =>
      !library(p) &&
      family(p) === 'py' &&
      (!env?.module || p.startsWith(env.module + '/')) &&
      !env?.exclude?.some((root) => p.startsWith(root + '/')),
  )
const rootUri = 'file:///project'

// One foreground server and its background analysis worker per project, created
// only on a Python request. Both operate entirely on the same virtual files.
export class PythonService {
  private rpc = new WorkerRpc(new Worker(bootstrap, { name: 'pyright' }))
  private ready: Promise<void>
  private disk = new Map<string, string>()
  private opened = new Map<string, number>()
  private diagnostics = new Map<string, Report>()
  private reports = new Map<number, Promise<Report>>()
  private version = 0
  private lastEdit = 0
  private sources = new Map<string, Promise<string | undefined>>()
  constructor(
    private index: ProjectIndex,
    private env?: PythonEnvironment,
  ) {
    this.rpc.notification = (data) => {
      if (data.type === 'feather/ready') this.rpc.finish('boot')
      if (data.type === 'browser/newWorker') {
        const child = new Worker(serverUrl, { name: 'pyright-analysis' })
        this.rpc.track(child)
        child.postMessage(
          { type: 'browser/boot', mode: 'background', initialData: data.initialData, port: data.port },
          [data.port],
        )
      }
      if (data.method === 'textDocument/publishDiagnostics') {
        const report = data.params as Report
        const path = pathOf(report.uri)
        if (path && this.opened.get(path) === report.version) {
          this.diagnostics.set(path, report)
          this.rpc.finish('diagnostics:' + report.version, report)
        }
      }
    }
    this.ready = this.start()
  }
  dispose() {
    this.rpc.dispose()
  }
  private async start() {
    await this.rpc.wait('boot', { type: 'feather/load', url: serverUrl })
    this.rpc.send({ type: 'browser/boot', mode: 'foreground' })
    this.disk = new Map(docs(this.index, this.env))
    const files: Record<string, string> = {}
    for (const [p, text] of this.disk) files[file(p)] = text
    for (const [p, text] of Object.entries(this.env?.files ?? {})) files[site + p] = text
    const { analysis } = pythonConfig(this.index.contents, this.env?.module)
    files[project + 'pyrightconfig.json'] = JSON.stringify({
      typeCheckingMode: analysis.typeCheckingMode,
      pythonVersion: this.env?.version ?? analysis.pythonVersion,
      extraPaths: [...analysis.extraPaths, site],
      reportMissingModuleSource: 'none',
      reportUnusedImport: 'none',
      reportUnusedVariable: 'none',
    })
    await this.rpc.request('initialize', {
      processId: null,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: 'project' }],
      capabilities: {
        workspace: { workspaceFolders: true, workspaceEdit: { documentChanges: true } },
        textDocument: {
          hover: { contentFormat: ['plaintext'] },
          completion: { completionItem: { documentationFormat: ['plaintext'] } },
          signatureHelp: {
            signatureInformation: { parameterInformation: { labelOffsetSupport: true } },
          },
        },
      },
      initializationOptions: { files },
    })
    this.rpc.notify('initialized', {})
  }
  private scoped(path: string) {
    return this.env?.module && library(path)
      ? 'py:/env/' + encodeURIComponent(this.env.module) + '/' + pythonPath(path).slice(4)
      : path
  }
  async source(path: string): Promise<string | undefined> {
    if (!library(path) || pythonPath(path).startsWith('py:/runtime/'))
      return this.index.contents.get(path) ?? this.index.contents.get(this.scoped(path))
    path = pythonPath(path)
    if (path.startsWith('py:/site/')) return this.env?.files[path.slice('py:/site/'.length)]
    await this.ready
    if (!this.sources.has(path)) {
      const id = 'source:' + path
      this.sources.set(
        path,
        this.rpc.wait<string | undefined>(id, { type: 'feather/stub', id, path: file(path) }),
      )
    }
    return this.sources.get(path)
  }
  private update(path: string, text: string) {
    const previous = this.opened.get(path)
    const changed = this.disk.get(path) !== text
    // A dependency edit invalidates diagnostics even when the requesting
    // file is unchanged. Give that snapshot a fresh publishDiagnostics key.
    if (previous && !changed && previous >= this.lastEdit) return
    const version = ++this.version
    if (changed) this.lastEdit = version
    const doc = { uri: uri(path), version }
    if (previous) {
      this.rpc.finish('diagnostics:' + previous, undefined, 'Superseded')
      this.reports.delete(previous)
      this.rpc.notify('textDocument/didChange', { textDocument: doc, contentChanges: [{ text }] })
    } else {
      if (!this.disk.has(path)) this.rpc.notify('pyright/createFile', { uri: doc.uri })
      this.rpc.notify('textDocument/didOpen', { textDocument: { ...doc, languageId: 'python', text } })
    }
    this.diagnostics.delete(path)
    this.opened.set(path, version)
    this.disk.set(path, text)
  }
  private async sync(path: string) {
    await this.ready
    // Keep unmodified dependencies closed. Every changed buffer, including
    // editors in other panes, must be visible before the next LSP request.
    for (const [p, text] of docs(this.index, this.env))
      if (p !== path && text !== this.disk.get(p)) this.update(p, text)
    const text = await this.source(path)
    if (text === undefined) throw Error('Missing Python document')
    if (!library(path) || pythonPath(path).startsWith('py:/runtime/')) this.update(path, text)
    return new Lines(text)
  }
  private async query<T>(op: string, path: string, pos: number, extra = {}) {
    const lines = await this.sync(path)
    return this.rpc.request<T>('textDocument/' + op, {
      textDocument: { uri: uri(path) },
      position: lines.position(pos),
      ...extra,
    })
  }
  async issues(path: string) {
    const lines = await this.sync(path)
    const version = this.opened.get(path)!
    let report = this.diagnostics.get(path)
    if (!report) {
      if (!this.reports.has(version))
        this.reports.set(version, this.rpc.wait<Report>('diagnostics:' + version))
      report = await this.reports.get(version)!
    }
    const issues: Issue[] = []
    for (const d of report.diagnostics) {
      if ((d.severity ?? 1) > 2) continue
      issues.push({
        ...lines.range(d.range),
        message: d.message,
        severity: d.severity === 2 ? 'warning' : 'error',
      })
    }
    return issues.slice(0, 100)
  }
  async complete(path: string, pos: number): Promise<Suggestion[]> {
    const lines = await this.sync(path)
    const result = await this.rpc.request<{ items: CompletionItem[] } | CompletionItem[] | null>(
      'textDocument/completion',
      {
        textDocument: { uri: uri(path) },
        position: lines.position(pos),
      },
    )
    const items = Array.isArray(result) ? result : (result?.items ?? [])
    const before = lines.text.slice(0, pos)
    const prefix = before.match(/[\p{ID_Continue}]*$/u)![0].toLowerCase()
    const options = suggestions(
      items.filter((i) => i.label.toLowerCase().startsWith(prefix)).slice(0, 500),
      lines,
    )
    if (this.env && /^\s*(?:from|import)\s+[\w]*$/.test(before.split('\n').at(-1)!)) {
      const names = new Set(options.map((o) => o.label))
      for (const label of this.env.modules)
        if (!names.has(label) && label.toLowerCase().startsWith(prefix))
          options.push({ label, type: 'namespace' })
    }
    return options
  }
  async hover(path: string, pos: number) {
    return plain(
      (await this.query<{ contents: Markup | Markup[] } | null>('hover', path, pos))?.contents,
    )
  }
  async signature(path: string, pos: number) {
    return signature(await this.query<SignatureHelp | null>('signatureHelp', path, pos))
  }
  async highlight(path: string, pos: number) {
    const lines = new Lines(this.index.contents.get(path) ?? '')
    return ((await this.query<{ range: Range }[] | null>('documentHighlight', path, pos)) ?? []).map(
      (h) => ({ path, ...lines.range(h.range) }),
    )
  }
  async locations(op: 'definition' | 'references' | 'implementation', path: string, pos: number) {
    const refs = op === 'references'
    // Pyright can briefly treat a newly opened document as a standalone
    // file. Wait for analysis of this exact version before workspace queries.
    if (refs && !library(path)) await this.issues(path)
    const results = new Map<string, Location>()
    const lines = new Map<string, Lines>()
    const pending = [{ path, pos }]
    const visited = new Set<string>()
    while (pending.length && visited.size < 100) {
      const target = pending.shift()!
      const key = target.path + ':' + target.pos
      if (visited.has(key)) continue
      visited.add(key)
      const hits = await this.query<Hit[] | null>(
        op,
        target.path,
        target.pos,
        refs ? { context: { includeDeclaration: true } } : {},
      )
      for (const hit of hits ?? []) {
        const path = pathOf(hit.uri)
        if (!path || (refs && library(path))) continue
        let doc = lines.get(path)
        if (!doc) {
          const text = await this.source(path)
          if (text === undefined) continue
          lines.set(path, (doc = new Lines(text)))
        }
        const { from, to } = doc.range(hit.range)
        if (refs) {
          const token = this.index.token(path, from)
          if (token?.declaration) {
            // Pyright treats an import alias as a second symbol. Traverse
            // only aliases attached to import sites returned by the server.
            const node = parserFor(path)?.parse(doc.text).resolveInner(from, 1)
            if (node?.parent?.name === 'ImportStatement') {
              const alias =
                node.nextSibling?.name === 'as'
                  ? node.nextSibling.nextSibling
                  : node.prevSibling?.name === 'as'
                    ? node
                    : null
              if (alias) pending.push({ path, pos: alias.from })
            }
            continue
          }
        }
        results.set(path + ':' + from, { path: this.scoped(path), from, to })
      }
    }
    return [...results.values()]
  }
  async rename(path: string, pos: number, newName: string) {
    await this.issues(path)
    const result = await this.query<WorkspaceEdit | null>('rename', path, pos, { newName })
    const changes =
      result?.documentChanges ??
      Object.entries(result?.changes ?? {}).map(([uri, edits]) => ({ textDocument: { uri }, edits }))
    return changes.map((change) => {
      const path = pathOf(change.textDocument.uri)
      if (!path || library(path) || !this.index.contents.has(path)) throw Error('Read-only target')
      const before = this.index.contents.get(path)!
      const lines = new Lines(before)
      return { path, before, edits: change.edits.map((edit) => lines.edit(edit)) }
    })
  }
}
