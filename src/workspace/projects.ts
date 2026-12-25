import { projectFile } from './demand'
import { fileName, parent } from '../language/model'
import { pluginFor, plugins } from '../language/plugins'
import type { Entry } from './storage'
export type Project = {
  language: string
  root: string
  markers: string[]
  source?: string
  manager?: string
  sdk?: string
}
export type Dependency = {
  language: string
  project: string
  module: string
  name: string
  version?: string
  kind: 'sdk' | 'package' | 'workspace' | 'header' | 'stdlib'
  directory?: string
  source?: string
  declaration?: string
  direct?: boolean
  status: 'resolved' | 'missing' | 'partial' | 'failed' | 'binary'
  reason?: string
  root?: string
  files?: string[]
}
const managers: Record<string, RegExp> = {
  pnpm: /^pnpm-/,
  yarn: /^yarn\.lock$/,
  npm: /^(?:package|package-lock)\.json$/,
  Gradle: /gradle/,
  Maven: /^pom\.xml$/,
  Cargo: /^Cargo\./,
  Go: /^go\./,
  Poetry: /^poetry\.lock$/,
  uv: /^uv\.lock$/,
  Pipenv: /^Pipfile/,
  pip: /^(?:requirements|pyproject)/,
  Xcode: /project\.pbxproj$/,
  SwiftPM: /^Package\.swift$/,
  Composer: /^composer\./,
  Bundler: /^Gemfile/,
  NuGet: /\.(?:csproj|slnx?)$/,
  vcpkg: /^vcpkg/,
  Conan: /^conanfile/,
  CMake: /^CMakeLists/,
  Make: /^Makefile$/,
}
function tool(files: string[]) {
  return Object.keys(managers).find((name) => files.some((f) => managers[name].test(fileName(f))))
}
function sourceRank(path: string) {
  const name = fileName(path)
  if (/^main\./i.test(name)) return 0
  if (/^(index|app|lib)\./i.test(name)) return 1
  return /\.d\.[mc]?ts$/i.test(name) ? 3 : 2
}
export const scriptLanguage = 'JavaScript / TypeScript'
export const jvmBuild = /(^|\/)(pom\.xml|build\.gradle(\.kts)?)$/
const gradleSettings = /(^|\/)settings\.gradle(\.kts)?$/
export class ProjectRegistry {
  projects: Project[] = []
  readonly dependencies = new Map<string, Dependency>()
  readonly paths = new Set<string>()
  constructor(entries: Entry[], disabled: readonly string[] = []) {
    this.scan(entries, disabled)
  }
  scan(entries: Entry[], disabled: readonly string[]) {
    this.paths.clear()
    const profiles = new Map(
      plugins.filter((p) => !disabled.includes(p.id)).map((p) => [p.profile.group, p.profile]),
    )
    const sources = new Map<string, string[]>()
    const modules = new Map<string, Project>()
    function get(language: string, root: string) {
      const key = language + '\0' + root
      let project = modules.get(key)
      if (!project) {
        project = { language, root, markers: [], sdk: profiles.get(language)?.sdk }
        modules.set(key, project)
      }
      return project
    }
    for (const entry of entries) {
      if (entry.folder) continue
      const path = entry.path,
        name = fileName(path)
      this.paths.add(path)
      if (!projectFile(path)) continue
      const plugin = pluginFor(path)
      if (plugin && !disabled.includes(plugin.id) && !name.endsWith('.gradle.kts')) {
        const group = plugin.profile.group
        if (!sources.has(group)) sources.set(group, [])
        sources.get(group)!.push(path)
      }
      for (const [language, profile] of profiles) {
        if (!profile.markers.test(name)) continue
        const root = name === 'project.pbxproj' ? parent(parent(path)) : parent(path)
        get(language, root).markers.push(path)
      }
    }
    // A sibling's source files cannot identify the language of a shared
    // build format (e.g. Kotlin and Java both use Gradle). Match after all
    // markers have been collected, regardless of directory traversal order.
    const marked = new Set([...modules.values()].map((p) => p.language))
    for (const [language, paths] of sources) {
      for (const path of paths) {
        let dir = parent(path)
        let project: Project | undefined
        while (true) {
          const candidate = modules.get(language + '\0' + dir)
          if (candidate?.markers.length) {
            if (!project) project = candidate
            // A settings file also owns the Kotlin language service for its submodules.
            else if (candidate.markers.some((m) => gradleSettings.test(m))) candidate.source ??= path
            if (language !== 'Kotlin' && language !== 'Java') break
          }
          if (!dir) break
          dir = parent(dir)
        }
        if (!project) {
          const jvm = language === 'Java' || language === 'Kotlin'
          if (!jvm && marked.has(language)) continue
          const root = jvm ? path.match(/^(.*)\/src\//)?.[1] : undefined
          project = get(language, root ?? '')
        }
        if (!project.source || sourceRank(path) < sourceRank(project.source)) project.source = path
      }
    }
    this.projects = []
    for (const p of modules.values()) {
      if (!p.source) {
        if (p.language === 'Kotlin') continue
        if (
          p.language === 'Java' &&
          (modules.get('Kotlin\0' + p.root)?.source || !p.markers.some((m) => jvmBuild.test(m)))
        )
          continue
        if (p.language === 'C / C++' && p.markers.every((m) => fileName(m) === 'Makefile')) continue
      }
      p.manager = tool(p.markers)
      this.projects.push(p)
    }
    this.projects.sort((a, b) => b.root.length - a.root.length)
  }
  owner(path: string, language = pluginFor(path)?.profile.group) {
    return this.projects.find(
      (p) => p.language === language && (!p.root || path.startsWith(p.root + '/')),
    )
  }
  serviceRoot(path: string, language: string, documents: Map<string, string>) {
    const relevant = this.projects.filter(
      (p) => p.language === language && (!p.root || path.startsWith(p.root + '/')),
    )
    const workspace = relevant.find((p) =>
      p.markers.some((m) => {
        if (language === 'C#') return /\.slnx?$/i.test(m)
        if (language === 'Kotlin') return gradleSettings.test(m)
        if (language === 'Rust')
          return fileName(m) === 'Cargo.toml' && /^\s*\[workspace\]/m.test(documents.get(m) ?? '')
        return false
      }),
    )
    return (workspace ?? relevant[0])?.root ?? ''
  }
  register(dep: Dependency) {
    const key = JSON.stringify([
      dep.language,
      dep.project,
      dep.module,
      dep.kind,
      dep.name,
      dep.version,
      dep.directory,
    ])
    this.dependencies.set(key, dep)
  }
}

// Adapters keep existing Maven/Go/Python sessions authoritative. No cached
// snapshot survives a revocation or a change of active interpreter.
export function* dependencies(wb: import('./workbench').Workbench): Generator<Dependency> {
  yield* wb.registry.dependencies.values()
  for (const project of [...(wb.maven?.projects ?? []), ...(wb.gradle?.projects ?? [])])
    for (const module of project.modules) {
      for (const d of module.dependencies)
        yield {
          language: 'Java',
          project: project.root,
          module: module.pom,
          name: d.id,
          version: d.version,
          kind: d.module ? 'workspace' : 'package',
          directory: d.binary ?? undefined,
          source: d.source ?? d.module ?? undefined,
          direct: d.depth === 1,
          status:
            d.source || d.module || d.classifier === 'platform'
              ? 'resolved'
              : d.binary
                ? 'binary'
                : 'missing',
        }
    }
  for (const module of wb.go?.modules ?? []) {
    const project = module.work || module.dir
    const sdk = module.env.GOROOT
    if (sdk)
      yield {
        language: 'Go',
        project,
        module: module.dir,
        name: 'Go SDK',
        kind: 'sdk',
        directory: sdk,
        version: module.env.GOVERSION,
        source: sdk + '/src',
        status: 'resolved',
      }
    for (const d of module.dependencies)
      yield {
        language: 'Go',
        project,
        module: module.dir,
        name: d.path,
        version: d.version,
        kind: d.local ? 'workspace' : 'package',
        source: d.dir,
        directory: d.dir,
        status: d.dir ? 'resolved' : 'missing',
      }
  }
  for (const session of wb.environments?.values() ?? []) {
    const py = session.runtime
    if (!py) continue
    const module = session.module || py.prefix,
      project = wb.project.root ?? ''
    yield {
      language: 'Python',
      project,
      module,
      name: 'Python',
      version: py.version,
      kind: 'stdlib',
      source: py.roots[0],
      directory: module,
      status: 'resolved',
    }
    for (const [name, version] of py.packages)
      yield {
        language: 'Python',
        project,
        module,
        name,
        version,
        kind: 'package',
        directory: module,
        status: 'resolved',
      }
  }
}
