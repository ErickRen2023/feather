import { afterEach, expect, it, vi } from 'vitest'
import { GoSession } from '../src/workspace/go'
import type { Workbench } from '../src/workspace/workbench'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (_: string, { request }: { request: { kind: string } }) => {
    if (request.kind === 'format') return { formatted: 'package old\n', tool: 'gofmt' }
    if (request.kind === 'probe') return { stamp: 'first', modules: [], works: [], trusted: true }
    return {}
  },
}))

afterEach(() => vi.unstubAllGlobals())

it('a late Go format write cannot enter the next workspace index or Git queue', async () => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
  const saved = vi.fn()
  const update = vi.fn()
  const documents = new Map([['helper.go', 'package newProject\n']])
  const write = vi.fn(async () => {
    // A project switch disposes the old Go session and replaces the workbench services.
    go.dispose()
    Object.assign(wb, { project: { nativeId: 2 }, git: { saved }, client: { update }, documents })
  })
  const wb = {
    project: { nativeId: 1, read: async () => 'package old', write },
    isReadOnly: () => false,
    tabs: [],
    notify: vi.fn(),
    alert: vi.fn(),
  }
  const go = new GoSession(wb as unknown as Workbench)
  go.trusted = true
  try {
    await go.execute('fmtFile', 'helper.go')
    expect(write).toHaveBeenCalledWith('helper.go', 'package old\n', 'package old')
    expect.soft(saved).not.toHaveBeenCalled()
    expect.soft(update).not.toHaveBeenCalled()
    expect(documents.get('helper.go')).toBe('package newProject\n')
  } finally {
    go.dispose()
  }
})
