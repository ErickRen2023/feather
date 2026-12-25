import { tr } from '../i18n'
import { useEffect, useMemo, useState } from 'react'
import { ChevronRight, Repeat2 } from 'lucide-react'
import type { SymbolInfo } from '../language/model'
import type { Workbench } from '../workspace/workbench'
import { SymbolIcon } from './Icons'

type Node = { symbol: SymbolInfo; children: Node[] }
type FileOutline = { roots: Node[]; byPosition: Map<number, Node> }

function buildOutline(symbols: SymbolInfo[]): FileOutline {
  const parents: Node[] = []
  const roots: Node[] = []
  const byPosition = new Map<number, Node>()
  // Declaration ranges are in source order. Close the parent before adding its next sibling.
  for (const symbol of symbols) {
    while (parents.length && parents.at(-1)!.symbol.bodyEnd! <= symbol.from) parents.pop()
    const item = { symbol, children: [] }
    const siblings = parents.at(-1)?.children ?? roots
    siblings.push(item)
    byPosition.set(symbol.from, item)
    if (symbol.bodyEnd !== undefined) parents.push(item)
  }
  return { roots, byPosition }
}

type Props = {
  wb: Workbench
  node: Node
  file: FileOutline
  ancestors: SymbolInfo[]
  load: (path: string) => Promise<FileOutline>
}
function OutlineItem({ node, wb, file, ancestors, load }: Props) {
  const s = node.symbol
  const ref = node.children.length ? undefined : s.typeRef
  const [collapsed, setCollapsed] = useState(!!ref)
  const [linked, setLinked] = useState<FileOutline>()
  // Test the current path only. Two sibling fields may legitimately use the same type.
  const trail = s.kind === 'class' ? [...ancestors, s] : ancestors
  const cycle = ref && trail.some((a) => a.path === ref.path && a.from === ref.from)
  const external = ref && ref.path !== s.path ? ref.path : undefined
  useEffect(() => {
    setLinked(undefined)
    if (!external || collapsed || cycle) return
    let live = true
    load(external)
      .then((result) => {
        if (live) setLinked(result)
      })
      .catch((error) => {
        if (live) {
          setCollapsed(true)
          wb.alert(error)
        }
      })
    return () => {
      live = false
    }
  }, [external, collapsed, cycle, load, wb])
  const targetFile = external ? linked : file
  const target = ref && !cycle ? targetFile?.byPosition.get(ref.from) : undefined
  const alias = target?.symbol.typeRef && !target.children.length
  const children = target ? (alias ? [target] : target.children) : node.children
  const pending = external && !linked && !cycle
  const expandable = !cycle && (children.length > 0 || !!pending)
  const next = target && !alias ? [...trail, target.symbol] : trail
  const detail = s.detail ?? (ref ? ' → ' + ref.name : undefined)
  const title = cycle
    ? tr('outline.cycle') + ' · ' + [...trail, ref].map((t) => t.name).join(' → ')
    : s.name + (detail ?? '')
  return (
    <div
      role="treeitem"
      aria-label={s.name}
      aria-description={cycle ? title : undefined}
      aria-expanded={expandable ? !collapsed : undefined}
    >
      <div className="outline-row">
        {expandable ? (
          <button
            className="outline-toggle"
            aria-label={(collapsed ? tr('action.expand') + ' ' : tr('action.collapse') + ' ') + s.name}
            onClick={() => setCollapsed(!collapsed)}
          >
            <ChevronRight size={14} className={collapsed ? '' : 'down'} />
          </button>
        ) : (
          <span className="outline-toggle" />
        )}
        <button
          className="outline"
          aria-label={s.name}
          title={title}
          onClick={() => void wb.open(s.path, s)}
        >
          <SymbolIcon kind={s.kind} />
          <span className="truncate">
            {s.name}
            {!cycle && detail && <small>{detail}</small>}
          </span>
          {cycle && (
            <span className="outline-cycle">
              <Repeat2 size={12} />
              {tr('outline.cycle')}
            </span>
          )}
        </button>
      </div>
      {!collapsed && expandable && (
        <div role="group" className="outline-children">
          {pending && <small className="side-note">{tr('status.loading')}</small>}
          {children.map((child) => (
            <OutlineItem
              key={child.symbol.path + ':' + child.symbol.from}
              node={child}
              wb={wb}
              file={targetFile ?? file}
              ancestors={next}
              load={load}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export function Outline({ wb, symbols }: { wb: Workbench; symbols: SymbolInfo[] }) {
  const file = useMemo(() => buildOutline(symbols), [symbols])
  const load = useMemo(() => {
    // Read imported members only on expansion and share each result within this revision.
    const cache = new Map<string, Promise<FileOutline>>()
    return (path: string) => {
      let entry = cache.get(path)
      if (!entry) {
        entry = wb.services
          .request('documentSymbols', path)
          .then(buildOutline)
          .catch((error) => {
            cache.delete(path)
            throw error
          })
        cache.set(path, entry)
      }
      return entry
    }
  }, [wb, symbols])
  return (
    <div role="tree" aria-label={tr('panel.structure')} className="outline-tree">
      {file.roots.map((node) => (
        <OutlineItem key={node.symbol.from} node={node} file={file} wb={wb} ancestors={[]} load={load} />
      ))}
    </div>
  )
}
