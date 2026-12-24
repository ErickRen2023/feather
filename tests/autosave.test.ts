import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Workbench, dirty, type Buffer } from '../src/workspace/workbench'

vi.mock('../src/language/client', () => ({
  LanguageClient: class {
    update() {}
    dispose() {}
    async ask() {
      return { issues: [], symbols: [] }
    }
  },
}))
vi.mock('../src/workspace/storage', () => ({
  MAX_SIZE: 5 * 1024 * 1024,
  exampleStorage: () => ({
    mode: 'disk',
    entries: [],
    read: async () => 'original',
    write: vi.fn(async () => {}),
  }),
}))

describe('auto-save', () => {
  let wb: Workbench
  let buffer: Buffer
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    wb = new Workbench()
    await wb.open('file.txt')
    buffer = wb.active!
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  it('debounces a burst of typing and skips unchanged content', async () => {
    wb.changed(buffer, 'v1')
    await vi.advanceTimersByTimeAsync(400)
    wb.changed(buffer, 'v2')
    await vi.advanceTimersByTimeAsync(499)
    expect(wb.project.write).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(wb.project.write).toHaveBeenCalledWith('file.txt', 'v2', 'original')
    expect(wb.message).toBe('')
    wb.changed(buffer, 'v3')
    wb.changed(buffer, 'v2')
    await vi.advanceTimersByTimeAsync(1000)
    expect(wb.project.write).toHaveBeenCalledTimes(1)
  })
  it('waits for IME commit before scheduling a write', async () => {
    wb.composition(buffer, true)
    wb.changed(buffer, 'zhong')
    await vi.advanceTimersByTimeAsync(1000)
    expect(wb.project.write).not.toHaveBeenCalled()
    wb.changed(buffer, '中')
    wb.composition(buffer, false)
    await vi.advanceTimersByTimeAsync(500)
    expect(wb.project.write).toHaveBeenCalledWith('file.txt', '中', 'original')
  })
  it.each(['original', 'latest'])(
    'serializes edits and undo during a pending write (%s)',
    async (latest) => {
      let finish!: () => void
      const writer = vi.mocked(wb.project.write)
      writer.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve
          }),
      )
      wb.changed(buffer, 'intermediate')
      await vi.advanceTimersByTimeAsync(500)
      wb.changed(buffer, latest)
      expect(wb.needsSave(buffer)).toBe(true)
      const closing = wb.flushAutoSave()
      await vi.advanceTimersByTimeAsync(600)
      expect(writer).toHaveBeenCalledTimes(1)
      finish()
      await closing
      await vi.advanceTimersByTimeAsync(600)
      expect(writer.mock.calls).toEqual([
        ['file.txt', 'intermediate', 'original'],
        ['file.txt', latest, 'intermediate'],
      ])
      expect(buffer.saved).toBe(latest)
      expect(wb.needsSave(buffer)).toBe(false)
    },
  )
  it('does not let formatting make an externally changed file look saved', async () => {
    wb.changed(buffer, 'original  ')
    vi.spyOn(wb.project, 'read').mockResolvedValue('changed externally')
    await expect(wb.applyFormat(buffer, 'original  ', 'original')).rejects.toThrow(/not overwritten/)
    expect(buffer.text).toBe('original  ')
    expect(dirty(buffer)).toBe(true)
    expect(wb.project.write).not.toHaveBeenCalled()
  })
  it('keeps a conflict dirty until the user retries', async () => {
    const writer = vi.mocked(wb.project.write)
    writer.mockRejectedValueOnce(Error('external change'))
    wb.changed(buffer, 'local edit')
    await vi.advanceTimersByTimeAsync(500)
    expect(dirty(buffer)).toBe(true)
    expect(buffer.saveError).toBe('external change')
    await wb.flushAutoSave()
    expect(writer).toHaveBeenCalledTimes(1)
    await wb.save()
    expect(buffer.saveError).toBeUndefined()
    expect(dirty(buffer)).toBe(false)
  })
  it('disabling auto-save cancels pending timers, re-enabling saves current changes', async () => {
    wb.changed(buffer, 'first')
    wb.setAutoSave(false)
    await wb.flushAutoSave()
    await vi.advanceTimersByTimeAsync(800)
    expect(wb.project.write).not.toHaveBeenCalled()
    wb.setAutoSave(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(buffer.saved).toBe('first')
  })
})

it('an old create completion cannot register, stage or open a path in a different project', async () => {
  vi.stubGlobal('window', globalThis)
  try {
    const wb = new Workbench()
    let finish!: () => void
    vi.mocked(wb.project.write).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const pending = wb.create('delayed.txt', false)
    const next = { ...wb.project, entries: [], read: vi.fn(async () => 'other') }
    await wb.load(next)
    const stage = vi.spyOn(wb.git, 'saved')
    finish()
    await pending
    expect(next.entries).toEqual([])
    expect(next.read).not.toHaveBeenCalled()
    expect(stage).not.toHaveBeenCalled()
    expect(wb.tabs).toHaveLength(0)
  } finally {
    vi.unstubAllGlobals()
  }
})
