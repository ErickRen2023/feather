import { describe, it, expect } from 'vitest'
import { ProjectRegistry } from '../src/workspace/projects'
import { pluginFor, plugins } from '../src/language/plugins'
import { prepareParser } from '../src/language/parsers'
import { ProjectIndex } from '../src/language/indexer'
import { operations } from '../src/language/capabilities'
const entry = (path: string) => ({ path, folder: false, size: 1 })
describe('reading providers', () => {
  it('uses the same registry for names, project markers, module ownership and enabled operations', () => {
    expect(plugins).toHaveLength(29)
    for (const plugin of plugins) {
      for (const name of plugin.profile.capabilities) expect(operations[name]).toBeDefined()
      expect(plugin.profile.capabilities).toContain('definition')
    }
    const registry = new ProjectRegistry(
      [
        'package.json',
        'pnpm-workspace.yaml',
        'a/package.json',
        'a/yarn.lock',
        'api/Cargo.toml',
        'api/read.rs',
        'build.gradle.kts',
        'src/Test.kt',
        'src/App.java',
        'other/view.csproj',
        'go.work',
      ].map(entry),
      ['Go'],
    )
    expect(registry.owner('a/name.ts')?.manager).toBe('yarn')
    expect(registry.owner('another/main.tsx')?.manager).toBe('pnpm')
    expect(registry.owner('api/read.rs')?.root).toBe('api')
    expect(registry.owner('src/Test.kt')?.manager).toBe('Gradle')
    expect(registry.owner('src/App.java')?.manager).toBe('Gradle')
    expect(registry.owner('other/Test.cs')?.manager).toBe('NuGet')
    expect(registry.owner('app.go')).toBeUndefined()
    expect(pluginFor('lib/header.hxx')?.profile.server).toBe('clangd')
  })
  it('preserves parallel versions and their resolution state', () => {
    const registry = new ProjectRegistry([])
    for (const [module, version] of [
      ['a', '1'],
      ['b', '2'],
      ['b', '3'],
    ])
      registry.register({
        language: 'Java',
        project: 'root',
        module,
        version,
        kind: 'package',
        name: 'net',
        status: 'resolved',
      })
    expect(registry.dependencies.size).toBe(3)
  })
  it('does not report arbitrary tokens or qualified standard library calls as local references', async () => {
    const idx = new ProjectIndex()
    await prepareParser('rs')
    idx.update('local.rs', 'pub fn read_to_string() {}')
    const call = 'fn main() { std::fs::read_to_string("any"); }'
    idx.update('main.rs', call)
    expect(idx.definitions('main.rs', call.indexOf('read'))).toEqual([])
    expect(idx.references('local.rs', 9)).toEqual([])
    idx.update('example.kt', '// comment\nval label="comment"')
    expect(idx.references('example.kt', 4)).toEqual([])
  })
})
it('respects include paths, Rust use aliases and module qualifiers without language servers', async () => {
  await Promise.all(['rs', 'cpp'].map(prepareParser))
  const index = new ProjectIndex()
  index.update('src/a.rs', 'pub fn scan() {}')
  index.update('src/b.rs', 'pub fn scan() {}')
  const main = 'mod a; mod b; use b::scan as read; fn main(){ a::scan(); read(); }'
  index.update('src/main.rs', main)
  for (const [name, module] of [
    ['scan', 'a'],
    ['read', 'b'],
  ]) {
    const hit = index.definitions('src/main.rs', main.lastIndexOf(name))
    expect(hit).toMatchObject([{ path: 'src/' + module + '.rs', name: 'scan', from: 7, to: 11 }])
  }
  index.update('one/api.hxx', 'int readSensor();')
  index.update('two/api.hxx', 'int readSensor();')
  const text = '#include "two/api.hxx"\nint main(){return readSensor();}'
  index.update('main.cpp', text)
  expect(index.definitions('main.cpp', text.indexOf('api'))).toMatchObject([
    { path: 'two/api.hxx', from: 0, to: 0 },
  ])
  expect(index.definitions('main.cpp', text.indexOf('read'))).toMatchObject([
    { path: 'two/api.hxx', from: 4, to: 14 },
  ])
})

it('uses Go module paths and aliases in fallback and never redirects a standard call locally', async () => {
  await prepareParser('go')
  const idx = new ProjectIndex()
  idx.update('go.mod', 'module example.org/app\n')
  const text =
    'package main\nimport left "example.org/app/a"\nimport "fmt"\nfunc main(){ left.Read(); fmt.Println() }'
  idx.update('main.go', text)
  idx.update('a/read.go', 'package a\nfunc Read(){}')
  idx.update('b/read.go', 'package b\nfunc Read(){}\nfunc Println(){}')
  expect(idx.definitions('main.go', text.indexOf('Read'))).toMatchObject([
    { path: 'a/read.go', from: 15, to: 19, name: 'Read' },
  ])
  expect(idx.definitions('main.go', text.indexOf('Println'))).toEqual([])
  expect(idx.references('a/read.go', 15)).toEqual([
    { path: 'main.go', from: text.indexOf('Read'), to: text.indexOf('Read') + 4 },
  ])
})
