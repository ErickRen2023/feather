import { invoke } from '@tauri-apps/api/core'
import { tr } from '../i18n'
import { parent } from '../language/model'
import { projectFile } from './demand'
import type { Workbench } from './workbench'
import type { Build } from './maven'

export class GradleSession {
  projects: Build[] = []
  busy = false
  error = ''
  private id: number
  private generation = 0
  constructor(private wb: Workbench) {
    this.id = wb.project.nativeId!
  }
  private listing?: typeof this.wb.project.entries
  private roots: string[] = []
  get builds() {
    if (this.wb.project.entries === this.listing) return this.roots
    this.listing = this.wb.project.entries
    const files = this.wb.project.entries
      .filter(
        (e) =>
          !e.folder && /(^|\/)(build|settings)\.gradle(\.kts)?$/.test(e.path) && projectFile(e.path),
      )
      .map((e) => e.path)
    const roots = files.filter((p) => /(^|\/)settings\./.test(p))
    return (this.roots = [
      ...roots,
      ...files.filter(
        (f) => !roots.includes(f) && !roots.some((p) => !parent(p) || f.startsWith(parent(p) + '/')),
      ),
    ])
  }
  get modules() {
    return this.projects.flatMap((p) => p.modules)
  }
  private call<T>(request: object) {
    return invoke<T>('maven_action', { id: this.id, request })
  }
  async load(options: { file: string; online: boolean; wrapper: boolean; executable: string }) {
    if (this.busy) return
    this.busy = true
    const generation = ++this.generation
    this.error = ''
    this.wb.notify()
    try {
      const model = await this.call<{ projects: Build[] } | null>({ kind: 'gradle', options })
      if (!model || this.wb.gradle !== this || generation !== this.generation) return
      this.projects = model.projects
      if (this.projects.some((p) => p.problems.length)) this.error = tr('gradle.partial')
      this.wb.invalidateLibraries()
    } catch (e) {
      this.error = String(e)
    } finally {
      this.busy = false
      this.wb.notify()
    }
  }
  stop() {
    void this.call({ kind: 'stop' }).catch((e) => this.wb.alert(e))
  }
  clear(stale = false) {
    if (!this.projects.length && !this.busy) return
    this.generation++
    if (this.busy) this.stop()
    this.projects = []
    this.error = stale ? tr('gradle.stale') : ''
    void this.call({ kind: 'clearGradle' }).catch((e) => this.wb.alert(e))
    this.wb.invalidateLibraries()
    this.wb.notify()
  }
}
