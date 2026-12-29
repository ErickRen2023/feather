import { isScript, family } from '../language/model'
import type { Storage } from './storage'
import type { LanguageClient } from '../language/client'

export function typePackages(documents: Map<string, string>) {
  const names = new Set<string>()
  for (const [path, text] of documents) {
    if (family(path) !== 'js') continue
    for (const [, module] of text.matchAll(
      /\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)['"]((?:@[\w.-]+\/)?[\w.-]+)/g,
    )) {
      if (module.startsWith('.')) continue
      names.add(module)
      if (!module.startsWith('@types/'))
        names.add('@types/' + module.replace(/^@/, '').replace('/', '__'))
    }
  }
  return [...names]
}

import { scriptLanguage as LANGUAGE, type ProjectRegistry, type Dependency } from './projects'
import type { ScriptPlan } from '../language/scriptGraph'
import { normalized } from './text'
import { tr } from '../i18n'

const isPackage = (path: string) => path.split('/').includes('node_modules')
function packageRoot(path: string) {
  return path.match(/^(.*\bnode_modules\/(?:@[^/]+\/)?[^/]+)(?:\/|$)/)?.[1]
}
export class ScriptTypes {
  readonly files = new Map<string, string>()
  private negative = new Set<string>()
  private pending?: Promise<void>
  private ready = new Map<string, number>()
  private size = 0
  private generation = 0
  partial = false
  readonly missing = new Set<string>()
  get loading() {
    return !!this.pending
  }
  constructor(
    private project: Storage,
    private client: LanguageClient,
    private registry: ProjectRegistry,
    private local: (path: string, text: string) => void,
    private enabled: (path: string) => boolean,
    private pinned: (path: string) => boolean = () => false,
  ) {}
  invalidate() {
    this.negative.clear()
    this.changed()
  }
  changed() {
    this.generation++
  }
  // Reserve space for an explicit lookup even after many unrelated entry
  // points. Never remove an open tab or an in-flight dependency graph.
  private trim(active: string) {
    if (this.size < 20 * 1024 * 1024) return
    const evicted = new Set<string>()
    for (const [name, text] of this.files) {
      if (name === active || !isPackage(name) || this.pinned(name)) continue
      this.size -= text.length
      evicted.add(name)
      this.files.delete(name)
      if (this.size < 16 * 1024 * 1024) break
    }
    if (!evicted.size) return
    this.client.forget([...evicted])
    this.ready.clear()
    this.partial = true
    for (const [key, d] of this.registry.dependencies) {
      if (d.language !== LANGUAGE || !d.files?.some((file) => evicted.has(file))) continue
      d.files = d.files.filter((file) => !evicted.has(file))
      if (!d.files.length) this.registry.dependencies.delete(key)
      else d.status = 'partial'
    }
  }
  async load(path: string, focus?: string) {
    if (this.project.single || !isScript(path) || path.startsWith('tslib:/')) return
    while (this.pending) await this.pending
    if (this.ready.get(path) === this.generation && (!focus || !this.partial)) return
    if (focus) this.trim(path)
    const rev = this.generation
    this.pending = this.expand(path, focus)
      .then(() => {
        this.ready.set(path, rev)
      })
      .finally(() => {
        this.pending = undefined
      })
    await this.pending
  }
  private async expand(path: string, focus?: string) {
    let plan: ScriptPlan
    let count = 0
    const start = this.size
    // Breadth first, stable module order, with extra room for explicit F12.
    // A fresh request can still target a different branch of a partial graph.
    for (let depth = 0; ; depth++) {
      plan = await this.client.ask('dependencies', path, 0, focus)
      const probes = plan.probes.filter(
        (p) =>
          !this.negative.has(p) &&
          !this.files.has(p) &&
          this.enabled(p) &&
          (isPackage(p) ? !!this.project.typeFiles : this.registry.paths.has(p)),
      )
      if (!probes.length) {
        if (plan.node) plan = await this.client.ask('dependencies', path, 1)
        break
      }
      if (
        depth >= 32 ||
        count >= (focus ? 24000 : 12000) ||
        this.size - start >= (focus ? 12 : 8) * 1024 * 1024 ||
        this.size > 32 * 1024 * 1024
      ) {
        this.partial = true
        break
      }
      const batch = probes.slice(0, 512)
      count += batch.length
      const external = batch.filter(isPackage)
      const incoming = external.length ? await this.project.typeFiles!(external) : {}
      const internal = batch.filter((p) => !isPackage(p))
      for (let i = 0; i < internal.length; i += 8) {
        await Promise.all(
          internal.slice(i, i + 8).map(async (p) => {
            try {
              incoming[p] = await this.project.read(p)
            } catch {
              /* Removed during resolution. */
            }
          }),
        )
      }
      for (const p of batch) {
        if (!Object.hasOwn(incoming, p)) {
          if (this.negative.size < 50000) this.negative.add(p)
          continue
        }
        const text = normalized(incoming[p])
        if (isPackage(p)) {
          this.size += text.length
          this.files.set(p, text)
          this.client.update(p, text)
        } else this.local(p, text)
      }
    }
    this.partial ||= plan.partial
    this.register(path, plan)
  }
  private register(path: string, plan: ScriptPlan) {
    const module = this.registry.owner(path)?.root ?? ''
    const project = this.project.root ?? this.project.name
    const base = { language: LANGUAGE, project, module }
    const filesByPackage = new Map<string, string[]>()
    for (const key of this.files.keys()) {
      const pkg = packageRoot(key)
      if (!pkg) continue
      if (!filesByPackage.has(pkg)) filesByPackage.set(pkg, [])
      filesByPackage.get(pkg)!.push(key)
    }
    this.registry.register({
      ...base,
      name: 'TypeScript',
      kind: 'stdlib',
      status: 'resolved',
      directory: 'tslib:',
      files: ['tslib:/lib.es5.d.ts', 'tslib:/lib.es2024.d.ts', 'tslib:/lib.dom.d.ts'],
    })
    if (plan.node && !Array.from(filesByPackage.keys()).some((k) => k.endsWith('@types/node')))
      this.registry.register({
        ...base,
        name: 'Node.js',
        kind: 'stdlib',
        status: 'resolved',
        directory: 'node_modules/@types/node',
        files: ['fs', 'path', 'http', 'url', 'crypto', 'stream', 'events', 'os'].map(
          (name) => 'node_modules/@types/node/' + name + '.d.ts',
        ),
      })
    for (const [directory, files] of filesByPackage) {
      const manifest = this.files.get(directory + '/package.json')
      let version: string | undefined
      if (manifest)
        try {
          version = JSON.parse(manifest).version
        } catch {
          /* malformed package.json */
        }
      const name = directory.split('node_modules/').pop()!
      const refs = plan.resolved.filter((r) => r.path && packageRoot(r.path) === directory)
      if (!refs.length && !name.startsWith('@types/node')) continue
      const direct = refs.some((r) => !isPackage(r.from))
      const declaration = refs.find((r) => /\.d\.[mc]?ts$/.test(r.path!))?.path
      const source = refs.find((r) => !/\.d\.[mc]?ts$/.test(r.path!))?.path
      const dep: Dependency = {
        ...base,
        name,
        version,
        directory,
        kind: 'package',
        direct,
        source,
        declaration,
        status: 'resolved',
        files: files.sort(),
      }
      this.registry.register(dep)
    }
    this.missing.delete(path)
    for (const [key, d] of this.registry.dependencies)
      if (
        d.language === LANGUAGE &&
        d.module === module &&
        d.status === 'missing' &&
        plan.resolved.some((r) => r.name === d.name && r.path)
      )
        this.registry.dependencies.delete(key)
    for (const r of plan.resolved) {
      if (r.path || r.name.startsWith('.') || r.name.startsWith('/') || isPackage(r.from)) continue
      this.missing.add(r.from)
      this.registry.register({
        ...base,
        name: r.name,
        kind: 'package',
        direct: true,
        status: 'missing',
        reason: tr('reading.missing'),
      })
    }
  }
}

export async function browserTypes(root: FileSystemDirectoryHandle, paths: string[]) {
  const files: Record<string, string> = {}
  let bytes = 0
  for (let i = 0; i < Math.min(512, paths.length); i += 12) {
    await Promise.all(
      paths.slice(i, i + 12).map(async (path) => {
        const parts = path.split('/')
        if (
          !isPackage(path) ||
          parts.some((p) => !p || p === '.' || p === '..' || p === '.git' || /[:\\]/.test(p))
        )
          return
        try {
          let dir = root
          for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part)
          const file = await (await dir.getFileHandle(parts.at(-1)!)).getFile()
          if (file.size + bytes > 8000000 || file.size > 5242880) return
          bytes += file.size
          files[path] = await file.text()
        } catch {
          /* The compiler tries several suffixes before resolving a file. */
        }
      }),
    )
  }
  return files
}
