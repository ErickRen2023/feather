import { tr } from '../i18n'
import type { Buffer, Workbench } from '../workspace/workbench'
import { assist } from './assistance'
import { operations, type Operation } from './capabilities'
import { analyzeJava, library } from './java'
import { isScript, family, type Location, type RequestMap } from './model'
import { pluginFor } from './plugins'
import type { RelatedHit } from './related'

export type Target = RelatedHit & { text?: string; context?: string; associated?: Location }
type Response<T extends Operation> = RequestMap[(typeof operations)[T]]
type Navigation = 'definition' | 'references' | 'implementation'

// Providers return offsets in normalized snapshots. Only Workbench owns tabs,
// history and the final check that the requesting editor is still current.
export class LanguageServices {
  constructor(private wb: Workbench) {}
  supports(path: string, op: Operation) {
    return this.wb.pluginEnabled(path) && !!pluginFor(path)?.profile.capabilities.includes(op)
  }
  async request<T extends Operation>(
    op: T,
    path: string,
    pos = 0,
    query?: string,
  ): Promise<Response<T>> {
    const wb = this.wb,
      client = wb.client,
      b = wb.active
    const action = operations[op]
    if (path && !wb.pluginEnabled(path)) throw Error(tr('language.off'))
    const native = b && wb.native.owner(b.path)
    if (b && native?.trusted && (b.path === path || op === 'workspaceSymbols')) {
      const ask = (operation: Operation) => native.request(operation, b.path, b.text, pos, query)
      if (op === 'diagnostics') {
        const local = await client.ask('inspect', path)
        const symbols = (await ask('documentSymbols').catch(() => undefined)) as
          RequestMap['outline'] | undefined
        const issues = (await ask(op).catch(() => undefined)) as
          RequestMap['inspect']['issues'] | undefined
        return {
          ...local,
          symbols: symbols?.length ? symbols : local.symbols,
          issues: issues ?? local.issues,
          check: issues ? 'ready' : 'partial',
        } as Response<T>
      }
      if (op === 'workspaceSymbols') {
        const [local, additional] = await Promise.all([
          client.ask('symbols', '', 0, query),
          ask(op).catch(() => []) as Promise<RequestMap['symbols']>,
        ])
        const seen = new Set<string>()
        return [...additional, ...local]
          .filter((s) => {
            const key = s.path + ':' + s.from
            if (seen.has(key)) return false
            seen.add(key)
            return true
          })
          .slice(0, 100) as Response<T>
      }
      const fallback = !['rust', 'c', 'cpp'].includes(native.language)
      const result = await ask(op).catch((e) => {
        if (!fallback) throw e
      })
      const empty = result == null || result === '' || (Array.isArray(result) && !result.length)
      if (result !== undefined && !(fallback && empty)) return result as Response<T>
    }
    if (action === 'complete' || action === 'signature' || action === 'highlight' || action === 'hover')
      return assist(wb, action, path, pos) as Promise<Response<T>>
    if (op === 'definition' || op === 'implementation' || op === 'references') {
      if (!b || b.path !== path) throw Error(tr('project.changed'))
      return this.locations(op, b, pos) as Promise<Response<T>>
    }
    return client.ask(action, path, pos, query)
  }
  private async locations(op: Navigation, b: Buffer, pos: number): Promise<Target[]> {
    const wb = this.wb,
      client = wb.client,
      { path, text } = b,
      context = b.context ?? path,
      lang = family(path)
    const go = wb.go
    if (lang === 'go' && go?.trusted && go.sdk?.gopls && go.owner(context)) {
      const result = await go.query({ operation: op, path, context, pos, text })
      return (result.targets ?? []).map((hit) => ({ ...hit, context }))
    }
    if (isScript(path))
      await wb.scriptTypes.load(
        path,
        text.slice(Math.max(0, pos - 100), pos).match(/[\w$]+$/)?.[0] ?? '',
      )
    else if (op === 'definition') await wb.loadTargets(path, text, pos)
    if (lang === 'py') await wb.python?.prepare()
    if (wb.client !== client || wb.active !== b || text !== b.text) return []
    let hits = await client.ask(op, path, pos)
    if (
      op === 'definition' &&
      /\.kts?$/.test(path) &&
      wb.project.nativeId !== undefined &&
      wb.pluginEnabled('Main.java')
    ) {
      // The server may have no sources, especially in an offline workspace.
      // Only consult the selected JDK and the module's existing attachments.
      if (!hits.length) {
        const before = text.slice(Math.max(0, pos - 300), pos)
        const name =
          (before.match(/\w*$/)?.[0] ?? '') + (text.slice(pos, pos + 300).match(/^\w*/)?.[0] ?? '')
        const imported = [...text.matchAll(/^\s*import\s+([\w.]+)(?:\s+as\s+(\w+))?/gm)].find(
          (m) => (m[2] || m[1].split('.').at(-1)) === name,
        )
        if ((name && !/\.\w*$/.test(before)) || imported) {
          const report = await library(
            wb.project.nativeId,
            context,
            'kotlinSources',
            imported?.[1] ?? name,
          )
          for (const entry of report?.entries ?? []) {
            if (wb.client !== client || wb.active !== b) return []
            const source = (await library(wb.project.nativeId, context, 'open', entry.path))?.target
            if (source && wb.pluginEnabled(source.path)) client.update(source.path, source.text)
          }
          hits = await client.ask(op, path, pos)
        }
      }
      return Promise.all(
        hits.map(async (h) =>
          h.path.includes(':/') ? { ...h, text: await client.ask('source', h.path), context } : h,
        ),
      )
    }
    if (op === 'definition' && lang === 'py' && wb.python) {
      const session = wb.python
      const targets = hits.filter(
        (h) => !h.path.endsWith('.pyi') || !hits.some((t) => t.path === h.path.slice(0, -1)),
      )
      return Promise.all(
        targets.map(async (h) => {
          const location = await session.implementation(h)
          return location.path.startsWith('py:/')
            ? { ...location, text: await session.source(location.path) }
            : location
        }),
      )
    }
    if (
      lang === 'java' &&
      (op !== 'definition' || !hits.some((h) => h.path === path && h.from <= pos && pos <= h.to))
    ) {
      try {
        const snapshots: Record<string, string> = {}
        let size = 0
        for (const [name, source] of wb.documents) {
          if (!name.endsWith('.java') || name === path || name.includes(':/')) continue
          if ((size += source.length) > 8 * 1024 * 1024) break
          snapshots[name] = source
        }
        const report = await analyzeJava(
          wb.project.nativeId,
          path,
          text,
          pos,
          context,
          op === 'definition' ? 'analyze' : op,
          snapshots,
        )
        if (op !== 'definition' && report?.resolved)
          return [...report.locations, ...hits.filter((h) => /\.kts?$/.test(h.path))]
        if (!report && !hits.length) throw Error(tr('java.requiresDesktop'))
        const target = report?.target
        if (target) {
          const associated = report.related
            ? { path: target.path, from: report.related[0], to: report.related[1] }
            : undefined
          return [{ ...target, context, associated }]
        }
        if (report?.resolved) return hits.filter((h) => /\.kts?$/.test(h.path))
      } catch (error) {
        if (!hits.length) throw error
      }
    }
    return hits
  }
}
