import { invoke } from '@tauri-apps/api/core'
import { tr } from '../i18n'
import type { Issue } from '../language/model'
import type { Storage } from './storage'
import { projectFile } from './demand'

export type Config = {
  home: string
  settings: string
  repository: string
  jdk: string | null
  profiles: string
}
export type Module = {
  pom: string
  id: string
  name: string
  profiles: string[]
  active: string[]
  children: string[]
  release: string | null
  plugins: { id: string; version: string | null; goals: string[] }[]
  dependencies: {
    id: string
    version: string
    scope: string
    depth: number
    classifier: string
    module: string | null
    binary: string | null
    source: string | null
  }[]
  repositories: { id: string; original: string[] }[]
  pluginRepositories: { id: string; original: string[] }[]
}
type Problem = { pom: string; line: number; column: number; id: string; kind: string }
export type Build = {
  root: string
  modules: Module[]
  problems: Problem[]
  home?: string
  settings?: string
  globalSettings?: string
  repository?: string
  jdk?: string
  mirrors?: { id: string; of: string }[]
  proxies?: string[]
}
export type Installation = {
  source: 'local' | 'custom' | 'cached' | 'missing' | 'invalid'
  path?: string
  version?: string | null
}
type Scan = {
  poms: string[]
  stamp: string
  trusted: boolean
  wrappers: string[]
  installation: Installation | null
}
type Command = { kind: 'sync' | 'sources' } | { kind: 'run'; pom: string; goals: string }
type Reply = {
  changed?: boolean
  status: 'success' | 'failed' | 'cancelled'
  log: string[]
  model?: { projects: Build[] }
}

export function mavenSettings(config?: Config) {
  return invoke<Config>('maven_action', {
    id: null,
    request: config ? { kind: 'configure', config } : { kind: 'settings' },
  })
}
export function detectMaven() {
  return invoke<Installation>('maven_action', { id: null, request: { kind: 'detect' } })
}
export function mavenLabel(installation: Installation) {
  return tr(`maven.detect.${installation.source}`, { version: installation.version ?? '' }).trim()
}
export const isPom = (path: string) =>
  (path === 'pom.xml' || path.endsWith('/pom.xml')) && projectFile(path)

// Maven's input locations are 1-based. Restrict the diagnostic to the actual
// XML value or opening tag, including POMs formatted on a single line.
export function xmlIssues(text: string, problems: Problem[]): Issue[] {
  if (!problems.length) return []
  const lines = text.split('\n')
  const offsets = [0]
  for (const line of lines) offsets.push(offsets.at(-1)! + line.length + 1)
  const result: Issue[] = []
  const seen = new Set<string>()
  for (const p of problems) {
    const n = Math.max(0, Math.min(lines.length - 1, p.line - 1))
    const line = lines[n]
    let from = offsets[n] + Math.min(Math.max(0, p.column - 1), line.length)
    if (text[from] === '<') {
      const end = text.indexOf('>', from)
      let value = end + 1
      while (value < text.length && /\s/.test(text[value])) value++
      from = end !== -1 && value < text.length && text[value] !== '<' ? value : from + 1
    }
    const length = /^[^<>\s]+/.exec(text.slice(from))?.[0].length ?? 1
    if (from >= text.length) from = Math.max(0, text.length - 1)
    const message = p.kind === 'model' ? tr('maven.extension') : tr('maven.unresolved', { name: p.id })
    const key = from + '/' + message
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ from, to: Math.min(text.length, from + length), message, severity: 'error' })
  }
  return result
}

export class MavenSession {
  poms: string[] = []
  wrappers: string[] = []
  installation: Installation | null = null
  trusted = false
  trustPending = false
  projects: Build[] = []
  status: Reply['status'] | 'running' | 'idle' = 'idle'
  log: string[] = []
  open = false
  private stamp = ''
  private timer?: number
  private pending?: number
  private dirty = false
  private disposed = false
  private checking = false

  constructor(
    private project: Storage,
    private notify: () => void,
    private changed: () => void,
  ) {
    this.poms = project.entries.filter((e) => !e.folder && isPom(e.path)).map((e) => e.path)
    if (project.mode === 'example' && this.poms.length && window.innerWidth >= 1100) {
      this.open = localStorage.getItem('feather.example.mavenOpen') !== 'false'
    }
    window.addEventListener('focus', this.onFocus)
    if (this.poms.length) void this.check()
    else this.schedule()
  }
  setOpen(open: boolean) {
    this.open = open
    if (this.project.mode === 'example') localStorage.setItem('feather.example.mavenOpen', String(open))
    this.notify()
  }
  private onFocus = () => {
    if (this.pending === undefined) void this.check()
  }
  get modules() {
    return this.projects.flatMap((b) => b.modules)
  }
  get busy() {
    return this.status === 'running'
  }
  private invoke<T>(request: Command | { kind: 'trust' | 'revoke' | 'probe' | 'stop' | 'logs' }) {
    return invoke<T>('maven_action', { id: this.project.nativeId, request })
  }
  dispose() {
    this.disposed = true
    window.removeEventListener('focus', this.onFocus)
    window.clearTimeout(this.timer)
    window.clearTimeout(this.pending)
    if (this.busy) this.stop()
  }
  saved(path: string) {
    if (isPom(path) || path.endsWith('settings.xml') || path.includes('.mvn/')) this.invalidate()
  }
  invalidate() {
    window.clearTimeout(this.pending)
    window.clearTimeout(this.timer)
    this.pending = window.setTimeout(() => {
      this.pending = undefined
      void this.check(true)
    }, 600)
  }
  private fail(e: unknown) {
    this.status = 'failed'
    this.log = [String(e)]
    this.notify()
  }
  private async check(force = false) {
    if (this.disposed) return
    if (this.busy || this.checking) {
      this.dirty ||= force
      return
    }
    this.checking = true
    window.clearTimeout(this.timer)
    try {
      const scan = await this.invoke<Scan>({ kind: 'probe' })
      if (this.disposed) return
      const pathsChanged = this.poms.join('\n') !== scan.poms.join('\n')
      const update =
        pathsChanged ||
        this.trusted !== scan.trusted ||
        this.wrappers.join('\n') !== scan.wrappers.join('\n') ||
        JSON.stringify(this.installation) !== JSON.stringify(scan.installation)
      this.trusted = scan.trusted
      this.poms = scan.poms
      this.wrappers = scan.wrappers
      this.installation = scan.installation
      // Discovery refreshes the tree even before the user allows Maven to run.
      if (pathsChanged && !this.trusted) this.changed()
      if (!this.poms.length) {
        this.open = false
        if (this.projects.length && this.trusted) await this.execute({ kind: 'sync' })
        this.projects = []
        this.stamp = ''
      } else if (this.trusted && (this.stamp !== scan.stamp || force)) {
        this.stamp = scan.stamp
        await this.execute({ kind: 'sync' })
      }
      if (update) this.notify()
    } catch (e) {
      this.fail(e)
    } finally {
      this.checking = false
      if (!this.disposed && !this.busy) this.schedule()
    }
  }
  private schedule() {
    window.clearTimeout(this.timer)
    if (this.dirty) {
      this.dirty = false
      this.invalidate()
    } else if (this.pending === undefined) {
      // Also notice the first externally created POM and removal before trust.
      this.timer = window.setTimeout(
        () => {
          if (document.hidden) this.schedule()
          else void this.check()
        },
        this.poms.length ? 3000 : 5000,
      )
    }
  }
  async trust() {
    if (this.busy || this.trustPending || this.disposed) return
    this.trustPending = true
    this.notify()
    try {
      if (this.trusted) {
        await this.invoke({ kind: 'revoke' })
        if (this.disposed) return
        this.trusted = false
        this.projects = []
        this.status = 'idle'
        this.log = []
        this.changed()
      } else if (await this.invoke<boolean>({ kind: 'trust' })) {
        await this.check(true)
      }
    } catch (e) {
      if (!this.disposed) this.fail(e)
    } finally {
      this.trustPending = false
      if (!this.disposed) this.notify()
    }
  }
  stop() {
    void this.invoke({ kind: 'stop' }).catch(() => {})
  }
  async execute(request: Command) {
    if (this.busy || this.disposed || !this.trusted) return
    window.clearTimeout(this.timer)
    this.log = []
    this.status = 'running'
    this.notify()
    let reading = false
    const poll = window.setInterval(async () => {
      if (reading || this.disposed) return
      reading = true
      try {
        const lines = await this.invoke<string[]>({ kind: 'logs' })
        if (lines.length && !this.disposed) {
          this.log = this.log.concat(lines).slice(-2000)
          this.notify()
        }
      } catch {
        /* the final result reports transport failures */
      } finally {
        reading = false
      }
    }, 200)
    try {
      const result = await this.invoke<Reply>(request)
      if (this.disposed) return
      this.log = this.log.concat(result.log).slice(-2000)
      this.status = result.status
      if (result.model) {
        this.projects = result.model.projects
        this.dirty ||= !!result.changed
        this.changed()
        const scan = await this.invoke<Scan>({ kind: 'probe' })
        if (this.poms.join('\n') !== scan.poms.join('\n')) this.dirty = true
        this.stamp = scan.stamp
        this.poms = scan.poms
        this.wrappers = scan.wrappers
        this.installation = scan.installation
      }
    } catch (e) {
      this.fail(e)
    } finally {
      window.clearInterval(poll)
      if (!this.disposed) {
        if (!this.checking) this.schedule()
        this.notify()
      }
    }
  }
  issues(path: string, text: string) {
    return xmlIssues(
      text,
      this.projects.flatMap((b) => b.problems.filter((p) => p.pom === path)),
    )
  }
}
