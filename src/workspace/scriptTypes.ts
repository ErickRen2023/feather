import { family } from '../language/model'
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
  return [...names].slice(0, 120)
}

// Dependencies never enter the project tree, writable buffers or global search.
export class ScriptTypes {
  private requested = new Set<string>()
  private scanned = new Map<string, string>()
  readonly files = new Map<string, string>()
  private pending?: Promise<void>
  constructor(
    private project: Storage,
    private client: LanguageClient,
  ) {}
  async load(documents: Map<string, string>) {
    if (!this.project.typeFiles || this.project.single) return
    while (this.pending) await this.pending
    const changed = new Map<string, string>()
    for (const [path, text] of documents)
      if (family(path) === 'js' && this.scanned.get(path) !== text) changed.set(path, text)
    const packages = typePackages(changed).filter((name) => !this.requested.has(name))
    if (!packages.length) {
      for (const [path, text] of changed) this.scanned.set(path, text)
      return
    }
    this.pending = this.project
      .typeFiles(packages)
      .then((files) => {
        for (const name of packages) this.requested.add(name)
        for (const [path, text] of changed) this.scanned.set(path, text)
        for (const [path, text] of Object.entries(files)) {
          const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
          this.files.set(path, source)
          this.client.update(path, source)
        }
      })
      .finally(() => {
        this.pending = undefined
      })
    await this.pending
  }
}

export async function browserTypes(root: FileSystemDirectoryHandle, names: string[]) {
  const files: Record<string, string> = {}
  let count = 0,
    bytes = 0
  async function visit(dir: FileSystemDirectoryHandle, path: string, depth: number) {
    if (depth > 12) return
    for await (const handle of dir.values()) {
      if (++count > 5000 || bytes > 8000000) return
      const file = path + '/' + handle.name
      if (handle.kind === 'directory') {
        if (handle.name !== 'node_modules' && !handle.name.startsWith('.'))
          await visit(handle, file, depth + 1)
      } else if (handle.name === 'package.json' || /\.d\.[cm]?ts$/.test(file)) {
        const data = await handle.getFile()
        if (data.size > 2000000) continue
        bytes += data.size
        files[file] = await data.text()
      }
    }
  }
  const modules = await root.getDirectoryHandle('node_modules').catch(() => undefined)
  if (modules)
    for (const name of names) {
      try {
        let dir = modules
        for (const part of name.split('/')) dir = await dir.getDirectoryHandle(part)
        await visit(dir, 'node_modules/' + name, 0)
      } catch {
        /* Some packages provide no types or are not installed. */
      }
    }
  return files
}
