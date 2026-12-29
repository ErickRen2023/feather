import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Workbench } from '../src/workspace/workbench'
import type { Storage } from '../src/workspace/storage'

vi.mock('../src/language/client', () => ({
  LanguageClient: class {
    update = vi.fn()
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

function project(sizes: number[]): Storage {
  const entries = sizes.map((size, i) => ({ path: 'part' + i + '.txt', size, folder: false }))
  return {
    mode: 'disk',
    name: 'limits',
    entries,
    read: async (path) => 'x'.repeat(entries.find((e) => e.path === path)!.size),
    write: async () => {},
    mkdir: async () => {},
    list: async () => ({ entries }),
  }
}

it.each([-1, 0, 1])('checks the 350000-character unopened file boundary %d', async (delta) => {
  const wb = new Workbench(false, [], project([350000 + delta]))
  await vi.runAllTimersAsync()
  expect(wb.indexing).toBe(false)
  expect(wb.documents.has('part0.txt')).toBe(delta <= 0)
})

it.each([-1, 0, 1])('checks the 500000-character analysis boundary %d', async (delta) => {
  const wb = new Workbench(false, [], project([500000 + delta]))
  await wb.open('part0.txt')
  expect(wb.active!.text).toHaveLength(500000 + delta)
  expect(wb.check).toBe(delta <= 0 ? 'checking' : 'off')
  expect(vi.mocked(wb.client.update).mock.calls.length).toBe(delta <= 0 ? 1 : 0)
})

it.each([500000, 500001])(
  'respects the data analysis limit on explicit navigation at %d',
  async (size) => {
    const storage = project([size])
    const path = 'part.json'
    storage.entries[0].path = path
    const wb = new Workbench(false, [], storage)
    await wb.open(path)
    const request = vi.spyOn(wb.services, 'request').mockResolvedValue([])
    vi.mocked(wb.client.update).mockClear()
    await wb.navigate(0)
    expect(request).toHaveBeenCalledTimes(size === 500000 ? 1 : 0)
    expect(wb.client.update).toHaveBeenCalledTimes(size === 500000 ? 1 : 0)
    expect(wb.analysisPaused).toBe(size > 500000)
    if (size > 500000) expect(wb.message).toBe('Code analysis is paused for large files')
  },
)

it.each([-1, 0, 1])('checks the 800-candidate index boundary %d', async (delta) => {
  const wb = new Workbench(false, [], project(Array(800 + delta).fill(1)))
  await vi.runAllTimersAsync()
  expect(wb.indexing).toBe(false)
  expect(wb.documents.size).toBe(Math.min(800 + delta, 800))
  expect(wb.partial).toBe(delta > 0)
})

it.each([-1, 0, 1])('checks the 6 Mi-character budget between batches %d', async (delta) => {
  // Three complete batches followed by one sentinel.
  const sizes = Array(24).fill(262144)
  sizes[23] += delta
  const wb = new Workbench(false, [], project([...sizes, 1]))
  await vi.runAllTimersAsync()
  expect(wb.indexing).toBe(false)
  expect(wb.documents.has('part24.txt')).toBe(delta < 0)
  expect(wb.partial).toBe(delta >= 0)
})
