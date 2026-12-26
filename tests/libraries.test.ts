import { expect, it } from 'vitest'
import { libraryGroups } from '../src/workspace/libraries'
import { ProjectRegistry } from '../src/workspace/projects'
import type { Workbench } from '../src/workspace/workbench'
import type { PythonSession } from '../src/workspace/python'
import { isPom } from '../src/workspace/maven'

const entry = (path: string) => ({ path, folder: false, size: 1 })
function workspace(paths: string[], disabled: string[] = []) {
  return {
    project: { nativeId: 1 },
    registry: new ProjectRegistry(paths.map(entry), disabled),
    environments: new Map(),
    pluginEnabled: () => !disabled.includes('Java'),
  } as unknown as Workbench
}

it('scans nested project markers independently of index limits, hidden tools and plain Makefiles', () => {
  const paths = [
    ...Array.from({ length: 810 }, (_, i) => 'notes/' + i + '.md'),
    'Makefile',
    '.kepler/runtime/examples/Person.java',
    '.kepler/runtime/examples/go/go.mod',
    'lib/.cache/samples/sample.kt',
    'vendor/gradle/build.gradle.kts',
    'vendor/sub/pom.xml',
    'third_party/impl/app.java',
    'testdata/Cargo.toml',
    'server/go.mod',
    'server/cmd/main.go',
    'apps/web/src/main.tsx',
    'apps/web/package.json',
    'apps/web/tsconfig.json',
    'services/api/v2/go.mod',
    'go.work',
  ]
  for (const ordered of [paths, [...paths].reverse()]) {
    const wb = workspace(ordered)
    const groups = libraryGroups(wb)
    expect(groups.map((g) => [g.language, g.modules.map((m) => m.root)])).toEqual([
      ['Go', ['server', 'services/api/v2']],
      ['JavaScript / TypeScript', ['apps/web']],
    ])
    expect(groups[1].modules[0].project?.source).toBe('apps/web/src/main.tsx')
    expect(wb.registry.paths.has('.kepler/runtime/examples/Person.java')).toBe(true)
    expect(isPom('vendor/sub/pom.xml')).toBe(false)
  }
})

it('keeps Maven, Gradle and standalone JVM sources scoped to their own subprojects', () => {
  const wb = workspace([
    'api/pom.xml',
    'api/src/main/java/Api.java',
    'tools/build.gradle.kts',
    'tools/src/main/java/Tool.java',
    'mobile/settings.gradle.kts',
    'mobile/client/build.gradle.kts',
    'mobile/client/src/main/kotlin/Main.kt',
    'reports/src/Main.java',
  ])
  expect(wb.registry.serviceRoot('mobile/client/src/main/kotlin/Main.kt', 'Kotlin', new Map())).toBe(
    'mobile',
  )
  const groups = libraryGroups(wb)
  expect(groups.map((g) => g.language)).toEqual(['Java', 'Kotlin'])
  expect(groups[0].modules.map((m) => m.javaContext)).toEqual([
    'api/pom.xml',
    'reports/src/Main.java',
    'tools/build.gradle.kts',
  ])
  expect(groups[1].modules.map((m) => m.root)).toEqual(['mobile', 'mobile/client'])
  expect(libraryGroups(workspace(['Main.java']))[0].modules[0].javaContext).toBe('Main.java')
  expect(libraryGroups(workspace(['api/pom.xml', 'api/Main.java'], ['Java']))).toEqual([])
})

it('keeps both Python environments and same-name packages in different modules separate', () => {
  const wb = workspace(['a/package.json', 'a/b/package.json', 'p/pyproject.toml', 'q/Pipfile'])
  for (const root of ['p', 'q'])
    wb.environments.set(root, { module: root, runtime: { version: '3.12' } } as PythonSession)
  for (const module of ['a', 'a/b'])
    wb.registry.register({
      project: 'demo',
      module,
      language: 'JavaScript / TypeScript',
      name: 'weather',
      kind: 'package',
      status: 'resolved',
      version: module === 'a' ? '1' : '2',
    })
  const [scripts, python] = libraryGroups(wb)
  expect(scripts.modules.map((m) => m.dependencies.map((d) => d.version))).toEqual([['1'], ['2']])
  expect(python.modules.map((m) => m.python?.module)).toEqual(['p', 'q'])
  wb.environments.delete('q')
  expect(libraryGroups(wb)[1].modules[1].python).toBeUndefined()
  wb.project.single = true
  expect(libraryGroups(wb)).toEqual([])
})

it('updates project detection on file creation without resetting loaded libraries', () => {
  const wb = workspace(['app/package.json'])
  wb.registry.register({
    project: 'root',
    module: 'app',
    language: 'JavaScript / TypeScript',
    name: 'dep',
    kind: 'package',
    status: 'resolved',
  })
  wb.registry.scan(['app/package.json', 'src/Main.java'].map(entry), [])
  expect(libraryGroups(wb).map((g) => g.language)).toEqual(['Java', 'JavaScript / TypeScript'])
  expect(libraryGroups(wb)[1].modules[0].dependencies[0].name).toBe('dep')
})
