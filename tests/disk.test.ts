import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Workbench, dirty } from '../src/workspace/workbench'
import { DiskSync, reconcile } from '../src/workspace/disk'
import type { Storage, FileChanges } from '../src/workspace/storage'

vi.mock('../src/language/client', () => ({
  LanguageClient: class {
    update = vi.fn()
    forget = vi.fn()
    dispose() {}
    async ask() {
      return { issues: [], symbols: [] }
    }
  },
}))
vi.mock('../src/workspace/storage', () => ({ MAX_SIZE: 5 * 1024 * 1024 }))
beforeEach(() => {
  vi.stubGlobal('window', globalThis)
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function deferred<T>() {
  let finish!: (value: T) => void
  const result = new Promise<T>((resolve) => {
    finish = resolve
  })
  return { finish, result }
}
const path = 'note.txt'
function fixture() {
  const files = new Map([
    [path, 'aaaa'],
    ['other.txt', 'bbbb'],
  ])
  // Equal-length content changes deliberately have identical metadata.
  const entries = () =>
    Array.from(files, ([path, text]) => ({ path, folder: false, size: text.length, stamp: '42' }))
  const project: Storage = {
    entries: entries(),
    mode: 'disk',
    name: 'fixture',
    changes: vi.fn(() => new Promise<FileChanges>(() => {})),
    stat: vi.fn(async (paths) => entries().filter((e) => paths.includes(e.path))),
    read: vi.fn(async (p) => {
      if (!files.has(p)) throw Error('missing')
      return files.get(p)!
    }),
    write: vi.fn(async (p, text, old) => {
      if (files.get(p) !== old) throw Error('version changed')
      files.set(p, text)
    }),
    mkdir: async () => {},
    list: vi.fn(async () => ({ entries: entries() })),
  }
  return { project, files }
}
async function opened() {
  const { project, files } = fixture()
  const wb = new Workbench(true, [], project)
  await wb.open(path)
  await vi.runAllTimersAsync()
  vi.mocked(project.read).mockClear()
  return { wb, b: wb.active!, project, files }
}
it('rechecks the tree cap when an unseen file is added or removed without changing visible rows', async () => {
  const { project } = fixture()
  const entries = Array.from({ length: 30000 }, (_, i) => ({ path: i + '.txt', size: 1, folder: false }))
  project.entries = entries
  const check = { reason: 'watch' as const, event: { full: false, git: false, paths: ['extra.txt'] } }
  vi.mocked(project.stat!).mockResolvedValueOnce([{ path: 'extra.txt', size: 1, folder: false }])
  vi.mocked(project.list).mockResolvedValueOnce({ entries, truncated: true })
  const added = await reconcile(project, check)
  expect(added.truncated).toBe(true)
  expect(added.structural).toBe(true)
  expect(added.entries).toHaveLength(30000)
  project.truncated = true
  vi.mocked(project.list).mockResolvedValueOnce({ entries, truncated: false })
  const removed = await reconcile(project, check)
  expect(removed.truncated).toBe(false)
  expect(removed.structural).toBe(true)
  expect(removed.entries).toHaveLength(30000)
})
it('rechecks bytes on activation, focus and manual refresh without relying on notifications', async () => {
  const { wb, b, project, files } = await opened()
  const initial = wb.searchRevision
  await wb.checkDisk()
  expect(wb.searchRevision).toBe(initial)
  files.set(path, 'cccc')
  await wb.checkDisk(path)
  expect(b.text).toBe('cccc')
  expect(project.list).toHaveBeenCalledTimes(1)
  files.set(path, 'dddd')
  await wb.checkDisk()
  expect(b.text).toBe('dddd')
  files.set(path, 'eeee')
  files.set('other.txt', 'ffff')
  await wb.refresh()
  await vi.runAllTimersAsync()
  expect(b.text).toBe('eeee')
  expect(wb.documents.get('other.txt')).toBe('ffff')
  expect(dirty(b)).toBe(false)
})
it('edits made after a disk read starts survive the observation and autosave timer', async () => {
  const { wb, b, project, files } = await opened()
  const io = deferred<string>()
  vi.mocked(project.read).mockReturnValueOnce(io.result)
  const check = wb.checkDisk(path)
  await vi.advanceTimersByTimeAsync(0)
  expect(project.read).toHaveBeenCalledWith(path)
  wb.changed(b, 'local')
  files.set(path, 'disk')
  io.finish('disk')
  await check
  expect(b.external).toEqual({ kind: 'changed', raw: 'disk' })
  wb.keepLocal(b)
  wb.changed(b, 'newer local')
  await vi.advanceTimersByTimeAsync(1000)
  await wb.flushAutoSave()
  expect(project.write).not.toHaveBeenCalled()
  expect(await wb.save(b)).toBe(true)
  expect(project.write).toHaveBeenCalledWith(path, 'newer local', 'disk')
  const revision = wb.searchRevision
  await wb.checkDisk(path)
  expect(wb.searchRevision).toBe(revision)
  expect(dirty(b)).toBe(false)
})
it('rejects a stale conflict decision when the editor or disk changed during confirmation', async () => {
  const { wb, b, project, files } = await opened()
  wb.changed(b, 'mine')
  files.set(path, 'other')
  await wb.checkDisk(path)
  const io = deferred<string>()
  vi.mocked(project.read).mockReturnValueOnce(io.result)
  const loading = wb.reloadDisk(b)
  wb.changed(b, 'revised')
  io.finish('other')
  await loading
  expect(b.text).toBe('revised')
  files.set(path, 'third')
  await wb.reloadDisk(b)
  expect(b.text).toBe('revised')
  expect(b.external).toEqual({ kind: 'changed', raw: 'third' })
  await wb.reloadDisk(b)
  expect(b.text).toBe('third')
  expect(project.write).not.toHaveBeenCalled()
})
it('never overwrites a file recreated by another tool, even when the deleted tab was clean', async () => {
  const { wb, b, files } = await opened()
  files.delete(path)
  await wb.checkDisk(path)
  expect(b.external?.kind).toBe('deleted')
  expect(wb.needsSave(b)).toBe(true)
  files.set(path, 'someone else')
  await wb.restoreFile(b)
  expect(b.text).toBe('aaaa')
  expect(files.get(path)).toBe('someone else')
  expect(b.external).toEqual({ kind: 'changed', raw: 'someone else' })
})
it('delayed old-project reads and watch completions cannot repopulate the new workspace', async () => {
  const { wb, b, project } = await opened()
  const io = deferred<string>()
  vi.mocked(project.read).mockReturnValueOnce(io.result)
  const checking = wb.checkDisk(path)
  await vi.advanceTimersByTimeAsync(0)
  const next = fixture()
  next.files.set(path, 'fresh')
  await wb.load(next.project)
  await wb.open(path)
  io.finish('obsolete')
  await checking
  expect(wb.active?.text).toBe('fresh')
  expect(wb.documents.get(path)).toBe('fresh')
  expect(b.text).toBe('aaaa')
  const event = deferred<FileChanges>()
  project.changes = vi.fn(() => event.result)
  const apply = vi.fn(async () => {})
  const sync = new DiskSync(project, apply, vi.fn(), vi.fn())
  sync.start()
  sync.dispose()
  event.finish({ full: true, paths: [], git: false })
  await vi.advanceTimersByTimeAsync(0)
  expect(apply).not.toHaveBeenCalled()
  expect(project.changes).toHaveBeenCalledTimes(1)
})
it('checks an entire batch against current metadata without a full listing or speculative renames', async () => {
  const { project, files } = fixture()
  files.delete(path)
  for (let i = 0; i < 500; i++) files.set('new' + i, 'aaaa')
  const paths = [path, ...files.keys()]
  const delta = await reconcile(project, { reason: 'watch', event: { paths, git: false, full: false } })
  expect(delta.moved.size).toBe(0)
  expect(delta.changed.size).toBe(501)
  expect(delta.removed.has(path)).toBe(true)
  expect(project.stat).toHaveBeenCalledTimes(1)
  expect(project.list).not.toHaveBeenCalled()
})

it('falls back to foreground polling, never overlaps slow reads, and stops on disposal', async () => {
  vi.stubGlobal('document', { hidden: false })
  const { project } = fixture()
  project.changes = vi.fn(async () => {
    throw Error('watch unsupported')
  })
  const waiting = deferred<void>()
  const fallback = vi.fn()
  const apply = vi.fn(async () => waiting.result)
  const sync = new DiskSync(project, apply, vi.fn(), fallback)
  sync.start()
  await vi.advanceTimersByTimeAsync(15000)
  expect(fallback).toHaveBeenCalledTimes(1)
  expect(apply).toHaveBeenCalledTimes(1)
  expect(apply).toHaveBeenCalledWith({ reason: 'poll' })
  waiting.finish()
  await vi.advanceTimersByTimeAsync(25000)
  expect(apply).toHaveBeenLastCalledWith({ reason: 'focus' })
  sync.dispose()
  await vi.advanceTimersByTimeAsync(20000)
  expect(apply).toHaveBeenCalledTimes(6)
})
