import { tr } from '../i18n'
import type { Storage } from './storage'
import { fileName } from '../language/model'
export type Change = { path: string; x: string; y: string; conflict: boolean }
export type GitStatus = {
  initialized: boolean
  branch: string
  head: string
  last: string
  operation: string
  changes: Change[]
}
export type DiffMode = 'working' | 'staged' | 'all' | 'conflict' | 'revision'
export type Diff = {
  left: string | null
  right: string | null
  base: string | null
  work: string | null
  stages: string[]
}
export type Commit = { hash: string; time: string; subject: string; author: string }
export type BranchAction = 'create' | 'switch' | 'merge'
export type GitRequest =
  | { kind: 'status' | 'init' | 'log' | 'branches' }
  | { kind: 'branch'; action: BranchAction; name: string; head: string; current: string }
  | { kind: 'files'; revision: string }
  | { kind: 'stage' | 'unstage'; paths: string[] }
  | { kind: 'diff'; path: string; mode: DiffMode; revision?: string }
  | { kind: 'commit'; paths: string[]; message: string; amend: boolean; head: string; staged: boolean }
  | { kind: 'auto'; files: { path: string; text: string }[]; message?: string }
  | { kind: 'resolve'; path: string; original: string | null; result: string | null; stages: string[] }
export type AutoMode = 'off' | 'stage' | 'commit'
export const staged = (c: Change) => !c.conflict && c.x !== ' ' && c.x !== '?'
export const working = (c: Change) => !c.conflict && c.y !== ' '
export const changeLabel = (c: Change) =>
  c.conflict
    ? tr('git.conflicts')
    : c.x === '?'
      ? tr('git.untracked')
      : c.y === 'D' || c.x === 'D'
        ? tr('git.deleted')
        : c.x === 'A'
          ? tr('git.added')
          : tr('git.modified')

export class GitSession {
  status?: GitStatus
  mode: AutoMode = 'off'
  message = ''
  draft = ''
  dismiss?: () => void
  dirty = false
  busy = false
  manual = false
  private key: string
  private queue = new Map<string, string>()
  private timer?: number
  private pending?: Promise<void>
  private revision = 0
  constructor(
    readonly project: Storage,
    readonly notify: () => void,
    readonly alert: (msg: string) => void,
  ) {
    this.key = 'feather.git.' + project.bookmarkId
    if (!this.available) return
    let mode: string | null
    try {
      mode = localStorage.getItem(this.key)
    } catch {
      return
    }
    if (mode === 'stage' || mode === 'commit') this.mode = mode
  }
  get available() {
    return !!this.project.git
  }
  get hasPending() {
    return !!this.pending || this.queue.size > 0 || this.busy
  }
  setMode(mode: AutoMode) {
    try {
      localStorage.setItem(this.key, mode)
    } catch {
      this.alert(tr('git.preference'))
    }
    this.mode = mode
    this.notify()
  }
  async request<T>(request: GitRequest): Promise<T> {
    if (!this.project.git) throw Error(tr('git.openRoot'))
    return this.project.git(request) as Promise<T>
  }
  async refresh() {
    if (!this.available) return
    const rev = ++this.revision
    const status = await this.request<GitStatus>({ kind: 'status' })
    if (rev !== this.revision) return
    this.status = status
    this.project.branch = status.branch || undefined
    this.notify()
  }
  saved(path: string, text: string) {
    if (!this.available) return
    if (this.mode !== 'off' && !this.manual) {
      this.queue.set(path, text)
      window.clearTimeout(this.timer)
      this.timer = window.setTimeout(() => void this.flush(), this.mode === 'commit' ? 2500 : 250)
      this.notify()
    }
  }
  async flush(): Promise<void> {
    window.clearTimeout(this.timer)
    if (this.pending) await this.pending
    if (!this.queue.size) return
    const files = Array.from(this.queue, ([path, text]) => ({ path, text }))
    this.queue.clear()
    if (this.mode === 'off') return
    const names = files
      .slice(0, 3)
      .map((f) => fileName(f.path))
      .join(', ')
    const message =
      this.mode === 'commit'
        ? 'Update ' + names + (files.length > 3 ? ' and ' + (files.length - 3) + ' more files' : '')
        : undefined
    this.pending = this.request<string>({ kind: 'auto', files, message })
      .then(async (hash) => {
        if (hash) this.message = tr('git.autoCommitted') + ' ' + hash.slice(0, 8)
        await this.refresh()
      })
      .catch((err) => this.alert('Git · ' + String(err)))
      .finally(() => {
        this.pending = undefined
        this.notify()
      })
    await this.pending
  }
}
