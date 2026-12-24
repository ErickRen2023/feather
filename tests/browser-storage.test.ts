import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => vi.unstubAllGlobals())

function file(name: string) {
  return { name, kind: 'file' }
}
function directory(name: string, ...children: object[]) {
  return {
    name,
    kind: 'directory',
    async *values() {
      yield* children
    },
  }
}

it.each([29999, 30000, 30001])(
  'only reports omitted entries at the browser scan limit (%i)',
  async (count) => {
    const root = {
      name: 'project',
      kind: 'directory',
      async *values() {
        for (let i = 0; i < count; i++) yield file(i + '.ts')
        yield directory('node_modules', file('ignored.js'))
        yield directory('env', file('pyvenv.cfg'))
      },
    }
    vi.stubGlobal('window', { showDirectoryPicker: async () => root })
    const { chooseStorage } = await import('../src/workspace/storage')
    const project = await chooseStorage('project')
    expect(project?.truncated).toBe(count > 30000)
    expect(project?.entries).toHaveLength(Math.min(count, 30000))
    expect(project?.entries.at(-1)?.path).toBe(Math.min(count, 30000) - 1 + '.ts')
  },
)

it('filters only Python and Conda env directories from directory handles', async () => {
  const root = directory(
    'project',
    directory('env', file('module.py'), file('pyvenv.cfg')),
    directory('sub', directory('env', directory('conda-meta'), file('package.py'))),
    directory('src', directory('env', file('settings.ts'))),
  )
  vi.stubGlobal('window', { showDirectoryPicker: async () => root })
  const { chooseStorage } = await import('../src/workspace/storage')
  const project = await chooseStorage('project')
  expect(project?.entries.map((e) => e.path)).toEqual(['sub', 'src', 'src/env', 'src/env/settings.ts'])
})

it('ignores imported env packages regardless of marker order and keeps env source files', async () => {
  const files = [
    'env/pkg.py',
    'sub/env/data.py',
    'src/env/settings.ts',
    'env/pyvenv.cfg',
    'sub/env/conda-meta/history',
  ].map((path) =>
    Object.assign(new File(['sample'], path.split('/').at(-1)!), {
      webkitRelativePath: 'project/' + path,
    }),
  )
  vi.stubGlobal('window', {})
  vi.stubGlobal('document', {
    createElement: () => ({
      files,
      click(this: { onchange: () => void }) {
        this.onchange()
      },
    }),
  })
  const { chooseStorage } = await import('../src/workspace/storage')
  const project = await chooseStorage('project')
  expect(project?.entries.map((e) => e.path).sort()).toEqual(['src', 'src/env', 'src/env/settings.ts'])
})
