import type { Entry, FileChanges, Storage } from './storage'
import { MAX_ENTRIES } from './filePolicy'
import { parent } from '../language/model'

export type Check = {
  reason: 'watch' | 'focus' | 'activate' | 'manual' | 'go' | 'maven' | 'generated' | 'git' | 'poll'
  event?: FileChanges
  path?: string
}

export type Delta = {
  old: Map<string, Entry>
  entries: Entry[]
  files: Map<string, Entry>
  changed: Set<string>
  removed: Set<string>
  moved: Map<string, string>
  structural: boolean
  truncated?: boolean
  branch?: string
}

function differs(a: Entry, b: Entry) {
  return (
    a.size !== b.size || a.folder !== b.folder || a.stamp !== b.stamp || !!a.readOnly !== !!b.readOnly
  )
}
// Native stamps consist of a modification time and an optional stable ID.
const identity = (entry?: Entry) => entry?.stamp?.split(':', 2)[1]

// Stat a batch, never trust event order. New/removed directories can hide
// arbitrary subtrees. Only those, overflow and explicit checks need a listing.
export async function reconcile(project: Storage, check: Check): Promise<Delta> {
  const { event, path } = check
  const paths = path ? [path] : event?.paths
  const old = new Map(project.entries.map((e) => [e.path, e]))
  let files = new Map(old)
  let { branch, truncated } = project
  let full = !paths || event?.full || !project.stat
  if (paths && !full) {
    const updates = await project.stat!(paths).catch(() => null)
    if (!updates) full = true
    else {
      const found = new Set(updates.map((e) => e.path))
      for (const p of paths) if (!found.has(p)) files.delete(p)
      for (const e of updates) files.set(e.path, e)
      // An addition at the cap or a removal from a truncated listing can
      // change which entries are visible, even outside the reported paths.
      full =
        files.size > MAX_ENTRIES ||
        paths.some(
          (p) =>
            (truncated && !files.has(p)) ||
            old.get(p)?.folder ||
            files.get(p)?.folder ||
            (!old.has(p) && files.has(p) && parent(p) && !old.has(parent(p))),
        )
    }
  }
  if (full) {
    const listing = await project.list()
    branch = listing.branch
    truncated = listing.truncated
    files = new Map(listing.entries.map((e) => [e.path, e]))
  }
  const changed = new Set<string>()
  const removed = new Set<string>()
  const moved = new Map<string, string>()
  const added = new Map<string, string>()
  let structural = !!truncated !== !!project.truncated
  const candidates = full ? new Set([...old.keys(), ...files.keys()]) : paths!
  for (const p of candidates) {
    const before = old.get(p),
      after = files.get(p)
    if (before?.folder !== after?.folder) structural = true
    if (before && !before.folder && (!after || after.folder)) removed.add(p)
    if (after && !after.folder && (!before || differs(before, after))) {
      changed.add(p)
      const id = !before && identity(after)
      if (id) added.set(id, p)
    }
  }
  if (event) for (const p of event.paths) if (files.get(p)?.folder === false || truncated) changed.add(p)
  // A unique, non-hardlinked file ID plus birth time can survive both file
  // and directory moves. Never pair deletes with creates by name or size.
  for (const p of removed) {
    const id = identity(old.get(p))
    const next = id && added.get(id)
    if (next) moved.set(p, next)
  }
  return {
    old,
    entries: structural || changed.size ? [...files.values()] : project.entries,
    files,
    changed,
    removed,
    moved,
    structural,
    truncated,
    branch,
  }
}

// Single writer for disk observations. An old request cannot overtake a
// later focus check, save retry, or filesystem batch in the same workspace.
export class DiskSync {
  private disposed = false
  private tail = Promise.resolve()
  private timer?: number
  constructor(
    private project: Storage,
    private apply: (check: Check) => Promise<void>,
    private error: (e: unknown) => void,
    private fallback: () => void,
  ) {}
  start() {
    if (this.project.changes) void this.watch()
    else if (this.project.mode === 'disk' && this.project.webSource) this.poll()
  }
  get live() {
    return !!this.project.changes || (this.project.mode === 'disk' && !!this.project.webSource)
  }
  private poll(iteration = 1) {
    // No observer available. Check open buffers frequently, and the tree
    // less often. Slow providers must never build up a queue of polls.
    this.timer = window.setTimeout(async () => {
      if (!document.hidden) await this.request({ reason: iteration % 6 ? 'poll' : 'focus' })
      if (!this.disposed) this.poll(iteration + 1)
    }, 5000)
  }
  private async watch() {
    while (!this.disposed) {
      try {
        const event = await this.project.changes!()
        await this.request({ reason: 'watch', event })
      } catch {
        if (!this.disposed) {
          this.fallback()
          this.poll()
        }
        break
      }
    }
  }
  request(check: Check) {
    this.tail = this.tail
      .then(async () => {
        if (!this.disposed) await this.apply(check)
      })
      .catch((e) => {
        if (!this.disposed) this.error(e)
      })
    return this.tail
  }
  dispose() {
    this.disposed = true
    window.clearTimeout(this.timer)
  }
}
