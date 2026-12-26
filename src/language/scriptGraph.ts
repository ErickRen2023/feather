import ts from 'typescript'
import { family, parent, isScript } from './model'

export type ScriptPlan = {
  probes: string[]
  resolved: { from: string; name: string; path?: string }[]
  node: boolean
  partial: boolean
}
export const scriptRoot = '/project/'
export const library = (path: string) =>
  path.split('/').includes('node_modules') || path.startsWith('tslib:/')
export const scriptName = (path: string) =>
  path.startsWith('tslib:/') ? path.slice(6) : scriptRoot + path + (path.endsWith('.vue') ? '.ts' : '')
export const scriptPath = (name: string) =>
  name.startsWith(scriptRoot)
    ? name.slice(scriptRoot.length).replace(/\.vue\.ts$/, '.vue')
    : 'tslib:' + name
const builtin =
  /^(?:node:|(?:assert|async_hooks|buffer|child_process|cluster|console|constants|crypto|dgram|diagnostics_channel|dns|domain|events|fs|http|http2|https|inspector|module|net|os|path|perf_hooks|process|punycode|querystring|readline|repl|stream|string_decoder|sys|test|timers|tls|trace_events|tty|url|util|v8|vm|wasi|worker_threads|zlib)(?:\/|$))/
export function moduleName(spec: string) {
  return spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]
}
function local(base: string, name: string) {
  const parts = base.split('/').filter(Boolean)
  for (const part of name.split('/')) {
    if (part === '..') {
      if (!parts.length) return
      parts.pop()
    } else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

// Trace compiler lookups against snapshots. A miss asks the host for that
// exact file in the next round, never for the contents of the directory.
export class ScriptGraph {
  readonly sources = new Map<string, string[]>()
  private imports = new Map<string, { text: string; names: string[] }>()
  constructor(private contents: Map<string, string>) {}
  private names(path: string, text: string) {
    const previous = this.imports.get(path)
    if (previous?.text === text) return previous.names
    const info = ts.preProcessFile(text, true, true)
    const names = [
      ...new Set([
        ...info.importedFiles.map((ref) => ref.fileName),
        ...info.referencedFiles.map((ref) =>
          ref.fileName.startsWith('.') ? ref.fileName : './' + ref.fileName,
        ),
        ...info.typeReferenceDirectives.map((ref) => '@types/' + ref.fileName),
      ]),
    ].sort()
    this.imports.set(path, { text, names })
    return names
  }
  plan(path: string, options: ts.CompilerOptions, focus?: string): ScriptPlan {
    const probes = new Set<string>()
    const resolved: ScriptPlan['resolved'] = []
    const plan = { probes: [] as string[], resolved, node: false, partial: false }
    const probe = (name: string) => {
      if (!name.startsWith(scriptRoot) || name.length > 2048) return
      const key = scriptPath(name)
      if (!this.contents.has(key)) probes.add(key)
      return this.contents.get(key)
    }
    const host: ts.ModuleResolutionHost = {
      getCurrentDirectory: () => scriptRoot,
      fileExists: (name) => probe(name) !== undefined,
      readFile: probe,
    }
    const queue = [path]
    const visited = new Set<string>()
    const cache = ts.createModuleResolutionCache(scriptRoot, (name) => name, options)
    const workspace = new Map<string, string>()
    for (const [key, text] of this.contents)
      if (/(^|\/)package\.json$/.test(key) && !library(key)) {
        const pkg = ts.parseConfigFileTextToJson(key, text).config
        if (typeof pkg?.name === 'string') workspace.set(pkg.name, parent(key))
      }
    const first = this.contents.get(path)
    if (first && focus) {
      // Give the import under the caret the first slot on a bounded retry.
      const file = ts.createSourceFile(path, first, ts.ScriptTarget.Latest)
      for (const s of file.statements)
        if (
          ts.isImportDeclaration(s) &&
          ts.isStringLiteral(s.moduleSpecifier) &&
          s.getText(file).includes(focus)
        )
          focus = s.moduleSpecifier.text
    }
    for (let i = 0; i < queue.length; i++) {
      const from = queue[i]
      if (visited.has(from)) continue
      visited.add(from)
      if (visited.size > 512 || resolved.length > 1600) {
        plan.partial = true
        break
      }
      const text = this.contents.get(from)
      if (text === undefined || !isScript(from)) continue
      const names = this.names(from, text)
      for (const name of from === path && focus
        ? [...names].sort((a, b) => Number(b === focus) - Number(a === focus))
        : names) {
        if (!name || name.startsWith('/') || name.includes('\\') || name.length > 500) continue
        if (builtin.test(name)) {
          plan.node = true
          let dir = parent(from)
          while (true) {
            const base = scriptRoot + (dir ? dir + '/' : '') + 'node_modules/@types/node/'
            const manifest = probe(base + 'package.json')
            if (probe(base + 'index.d.ts')) queue.push(scriptPath(base + 'index.d.ts'))
            if (manifest || !dir) break
            dir = parent(dir)
          }
          continue
        }
        if (name.includes(':')) continue
        let target = ts.resolveModuleName(name, scriptName(from), options, host, cache).resolvedModule
          ?.resolvedFileName
        const pkg = moduleName(name),
          folder = workspace.get(pkg)
        if (!target && folder !== undefined) {
          const prefix = scriptRoot + (folder ? folder + '/' : '')
          const sub = name.slice(pkg.length + 1)
          for (const entry of sub ? [sub] : ['src/index', 'index']) {
            target = ts.resolveModuleName(prefix + entry, scriptName(from), options, host, cache)
              .resolvedModule?.resolvedFileName
            if (target) break
          }
        }
        const value = target?.startsWith(scriptRoot) ? scriptPath(target) : undefined
        resolved.push({ from, name, path: value })
        if (value) queue.push(value)
        if (value && library(value) && /\.d\.[cm]?ts$/.test(value)) {
          const directory = value.match(/^(.*\bnode_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1]
          if (directory) {
            const manifest = probe(scriptRoot + directory + '/package.json')
            const pkg = manifest && ts.parseConfigFileTextToJson('package.json', manifest).config
            const candidates = new Set<string>()
            const add = (base: string, source: unknown) => {
              if (typeof source !== 'string' || /[:\\]/.test(source)) return
              const key = local(base, source)
              if (key && key.startsWith(directory + '/') && key !== value && family(key) === 'js')
                candidates.add(key)
            }
            if (!name.startsWith('.') && moduleName(name) === name) {
              add(directory, pkg?.source)
              if (!pkg?.source) add(directory, pkg?.main)
            }
            const map = probe(scriptRoot + value + '.map')
            if (map) {
              const data = ts.parseConfigFileTextToJson('source-map.json', map).config
              if (Array.isArray(data?.sources))
                for (const source of data.sources.slice(0, 8))
                  add(parent(value), (data.sourceRoot || '') + source)
            }
            add(
              parent(value),
              value
                .split('/')
                .pop()!
                .replace(/\.d\.([cm]?)ts$/, '.$1ts'),
            )
            this.sources.set(
              value,
              [...candidates].filter((key) => probe(scriptRoot + key) !== undefined),
            )
          }
        }
        if (probes.size > 24000) {
          plan.partial = true
          break
        }
      }
    }
    for (const config of this.contents.keys())
      if (/(^|\/)[tj]sconfig\.json$/.test(config) && !library(config)) {
        const data = ts.parseConfigFileTextToJson(config, this.contents.get(config)!).config
        for (const ext of Array.isArray(data?.extends) ? data.extends : [data?.extends]) {
          if (typeof ext !== 'string') continue
          const target = local(parent(config), ext.startsWith('.') ? ext : 'node_modules/' + ext)
          if (target) {
            probe(scriptRoot + target + (target.endsWith('.json') ? '' : '.json'))
            probe(scriptRoot + target + '/tsconfig.json')
          }
        }
      }
    plan.probes = [...probes]
    return plan
  }
}
