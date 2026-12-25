import { parent } from '../language/model'
import { projectFile } from './demand'
import type { GoSession } from './go'
import { jvmBuild, scriptLanguage, type Dependency, type Project } from './projects'
import type { PythonSession } from './python'
import type { Workbench } from './workbench'

export type LibraryModule = {
  root: string
  name?: string
  project?: Project
  javaContext?: string
  go?: GoSession
  python?: PythonSession
  dependencies: Dependency[]
}

// Discovered roots are available before opening a file or granting trust.
// Overlay the live models so revoking trust cannot leave cached libraries.
export function libraryGroups(wb: Workbench) {
  const groups = new Map<string, Map<string, LibraryModule>>()
  function get(language: string, root: string) {
    let group = groups.get(language)
    if (!group) groups.set(language, (group = new Map()))
    let module = group.get(root)
    if (!module) group.set(root, (module = { root, dependencies: [] }))
    return module
  }

  if (wb.project.single) return []
  const desktop = wb.project.nativeId !== undefined
  const go = wb.go?.trusted && wb.go.modules.length ? wb.go : undefined
  const java = desktop && wb.pluginEnabled('Main.java')
  for (const p of wb.registry.projects) {
    if (!p.sdk || (!desktop && p.language !== scriptLanguage)) continue
    if (p.language === 'Go') {
      // go.work describes the workspace, not an additional module.
      if (go || (!p.source && !p.markers.some((m) => m.endsWith('go.mod')))) continue
    } else if (p.language !== 'Java' && p.language !== 'Kotlin' && !p.markers.length) continue
    const module = get(p.language, p.root)
    module.project = p
    if (java && (p.language === 'Java' || p.language === 'Kotlin')) {
      module.javaContext = p.markers.find((m) => jvmBuild.test(m)) ?? p.source ?? p.markers[0]
    }
  }

  if (java) {
    for (const m of [...(wb.maven?.modules ?? []), ...(wb.gradle?.modules ?? [])]) {
      if (!projectFile(m.pom)) continue
      const root = parent(m.pom)
      const languages = ['Java', 'Kotlin'].filter((l) => groups.get(l)?.has(root))
      for (const language of languages.length ? languages : ['Java']) {
        const module = get(language, root)
        module.name = m.name
        module.javaContext = m.pom
      }
    }
  }
  for (const m of go?.modules ?? []) {
    const module = get('Go', m.dir)
    module.name = m.path
    module.go = go
  }
  for (const py of wb.environments.values()) {
    if (py.runtime) get('Python', py.module).python = py
  }
  for (const dep of wb.registry.dependencies.values()) {
    const module = groups.get(dep.language)?.get(dep.module)
    if (module) module.dependencies.push(dep)
    else {
      const owner = wb.registry.owner(dep.module + '/', dep.language)
      get(dep.language, owner?.root ?? dep.module).dependencies.push(dep)
    }
  }
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([language, modules]) => ({
      language,
      modules: [...modules.values()].sort((a, b) => a.root.localeCompare(b.root)),
    }))
}
