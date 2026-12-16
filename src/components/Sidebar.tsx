import { useState, useEffect, useLayoutEffect, memo, useMemo, useRef } from 'react'
import {
  ChevronRight,
  ChevronsDownUp,
  Plus,
  FolderOpen,
  RefreshCw,
  Minus,
  Search,
  Bookmark,
  X,
  LocateFixed,
} from 'lucide-react'
import { DirIcon, FileIcon, SymbolIcon, Tool } from './Icons'
import { dirty, lineInfo, type Workbench } from '../workspace/workbench'
import type { Entry } from '../workspace/storage'
import type { BookmarkDigit } from '../workspace/bookmarks'
import { hint, type Keymap } from '../input/keymap'
import { fileName, parent, type Location, type SymbolInfo } from '../language/model'

type TreeProps = {
  wb: Workbench
  entries: Entry[]
  active?: string
  expanded: string
  modified: string
  openMenu: (e: React.MouseEvent, path: string) => void
}
const Tree = memo(function Tree({ wb, entries, active, modified, expanded, openMenu }: TreeProps) {
  const container = useRef<HTMLDivElement>(null)
  const rows = useMemo(() => {
    const groups = new Map<string, Entry[]>()
    for (const item of entries) {
      const key = parent(item.path)
      const group = groups.get(key) ?? []
      group.push(item)
      groups.set(key, group)
    }
    const ordered: { item: Entry; depth: number }[] = []
    function descend(path: string, depth: number) {
      const children = groups.get(path) ?? []
      children.sort((a, b) => Number(b.folder) - Number(a.folder) || a.path.localeCompare(b.path))
      for (const item of children) {
        ordered.push({ item, depth })
        if (item.folder && wb.expanded.has(item.path)) descend(item.path, depth + 1)
      }
    }
    if (!wb.project.single) ordered.push({ item: { path: '', folder: true, size: 0 }, depth: 0 })
    if (wb.expanded.has('') || wb.project.single) descend('', wb.project.single ? 0 : 1)
    return ordered
  }, [entries, entries.length, expanded, wb])
  useEffect(() => {
    container.current
      ?.querySelector('.selected')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active])
  const changed = modified.split('\n')
  return (
    <div className="tree scroll" role="tree" ref={container} aria-label="项目文件">
      {rows.map(({ item: { folder, path }, depth }) => {
        const open = wb.expanded.has(path)
        return (
          <button
            role="treeitem"
            aria-expanded={folder ? open : undefined}
            aria-selected={active === path}
            title={path || wb.project.name}
            key={path}
            className={'tree-row ' + (active === path ? 'selected ' : '') + (!path ? 'root-row' : '')}
            style={{ paddingLeft: 7 + depth * 17 }}
            onContextMenu={(e) => {
              e.preventDefault()
              openMenu(e, path)
            }}
            onClick={() => {
              if (!folder) void wb.open(path)
              else {
                if (open) wb.expanded.delete(path)
                else wb.expanded.add(path)
                wb.notify()
              }
            }}
          >
            <span className="tree-arrow">
              {folder && <ChevronRight size={14} className={open ? 'down' : ''} />}
            </span>
            {folder ? <DirIcon open={open} root={!path} /> : <FileIcon path={path} />}
            <span className="truncate">{fileName(path) || wb.project.name}</span>
            {!path && wb.project.mode === 'example' && <span className="demo-badge">示例</span>}
            {path && changed.includes(path) && <span className="dot" />}
          </button>
        )
      })}
    </div>
  )
})

function OutlineItem({ node, wb }: { node: OutlineNode; wb: Workbench }) {
  const [collapsed, setCollapsed] = useState(false)
  const { symbol: s, children } = node
  return (
    <div role="treeitem" aria-label={s.name} aria-expanded={children.length ? !collapsed : undefined}>
      <div className="outline-row">
        {children.length ? (
          <button
            className="outline-toggle"
            aria-label={(collapsed ? '展开 ' : '折叠 ') + s.name}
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
          title={s.name + (s.detail ?? '')}
          onClick={() => void wb.open(s.path, s)}
        >
          <SymbolIcon kind={s.kind} />
          <span className="truncate">
            {s.name}
            <small>{s.detail}</small>
          </span>
        </button>
      </div>
      {!collapsed && children.length > 0 && (
        <div role="group" className="outline-children">
          {children.map((child) => (
            <OutlineItem key={child.symbol.from} node={child} wb={wb} />
          ))}
        </div>
      )}
    </div>
  )
}

type OutlineNode = { symbol: SymbolInfo; children: OutlineNode[] }
function Outline({ wb, symbols }: { wb: Workbench; symbols: SymbolInfo[] }) {
  const roots = useMemo(() => {
    const parents: OutlineNode[] = []
    const items: OutlineNode[] = []
    // The index emits names in source order. A closed declaration cannot own a later sibling.
    for (const symbol of symbols) {
      while (parents.length && parents.at(-1)!.symbol.bodyEnd! <= symbol.from) parents.pop()
      const item = { symbol, children: [] }
      const siblings = parents.at(-1)?.children ?? items
      siblings.push(item)
      if (symbol.bodyEnd !== undefined) parents.push(item)
    }
    return items
  }, [symbols])
  return (
    <div role="tree" aria-label="文件结构" className="outline-tree">
      {roots.map((node) => (
        <OutlineItem key={node.symbol.from} node={node} wb={wb} />
      ))}
    </div>
  )
}

export function ResultRow({
  wb,
  hit,
  remove,
}: {
  wb: Workbench
  hit: Location & { digit?: BookmarkDigit; line?: number }
  remove?: () => void
}) {
  const { line, number, column } = lineInfo(wb.documents.get(hit.path) ?? '', hit.from)
  return (
    <div className="result-line">
      <button className="result-hit" onClick={() => void wb.open(hit.path, hit)} title={hit.path}>
        <span className="result-path">
          {hit.digit !== undefined && <span className="bookmark-digit">{hit.digit}</span>}
          <FileIcon path={hit.path} />
          <span className="truncate">{hit.path}</span>
          <small>{hit.to > hit.from ? number + ':' + column : (hit.line ?? number)}</small>
        </span>
        <code className="truncate">{line || '空行'}</code>
      </button>
      {remove && <Tool icon={X} label="移除书签" onClick={remove} size={14} />}
    </div>
  )
}
type Props = {
  keymap: Keymap
  pickBookmark: () => void
  wb: Workbench
  choose: () => void
  openMenu: TreeProps['openMenu']
  query: string
  setQuery: (q: string) => void
}
export function Sidebar({ wb, choose, openMenu, query, setQuery, keymap, pickBookmark }: Props) {
  const [sensitive, setSensitive] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const matches = useMemo(() => {
    const hits: Location[] = []
    const needle = sensitive ? query : query.toLowerCase()
    if (!needle || wb.panel !== 'search') return hits
    for (const [path, text] of wb.documents) {
      const hay = sensitive ? text : text.toLowerCase()
      let pos = -1
      while ((pos = hay.indexOf(needle, pos < 0 ? 0 : pos + needle.length)) >= 0) {
        hits.push({ path, from: pos, to: pos + query.length })
        if (hits.length === 150) return hits
      }
    }
    return hits
  }, [query, wb, sensitive, wb.panel, wb.active?.text, wb.indexing, wb.documents.size])
  useLayoutEffect(() => {
    if (wb.panel === 'search') {
      input.current?.focus()
      input.current?.select()
    }
  }, [wb.panel])
  if (!wb.panel) return null
  const titles = { project: '项目', search: '全局搜索', structure: '文件结构', bookmarks: '书签' }
  return (
    <aside className="sidebar">
      <div className="side-heading">
        <strong>{titles[wb.panel]}</strong>
        <div className="spacer" />
        {wb.panel === 'project' && (
          <>
            <Tool icon={FolderOpen} label={'打开项目  ' + hint(keymap, 'open')} onClick={choose} />
            {!wb.project.single && <Tool icon={Plus} label="新建" onClick={(e) => openMenu(e, '')} />}
            <Tool icon={RefreshCw} size={15} label="刷新项目" onClick={() => void wb.refresh()} />
            {!wb.project.single && (
              <Tool
                icon={ChevronsDownUp}
                label="全部折叠"
                onClick={() => {
                  wb.expanded.clear()
                  wb.expanded.add('')
                  wb.notify()
                }}
              />
            )}
          </>
        )}
        {wb.panel === 'bookmarks' && (
          <>
            <Tool
              icon={Search}
              label={'快速跳转书签 ' + hint(keymap, 'bookmarkList')}
              onClick={pickBookmark}
            />
            <Tool icon={Bookmark} label="切换当前行书签" onClick={() => wb.bookmark()} />
          </>
        )}
        <Tool icon={Minus} label="隐藏侧栏" onClick={() => wb.toggle(wb.panel!)} />
      </div>
      {wb.panel === 'project' && (
        <Tree
          wb={wb}
          entries={wb.project.entries}
          expanded={[...wb.expanded].join('\n')}
          active={wb.active?.path}
          modified={wb.tabs
            .filter(dirty)
            .map((t) => t.path)
            .join('\n')}
          openMenu={openMenu}
        />
      )}
      {wb.panel === 'search' && (
        <>
          <div className="side-input">
            <Search size={16} />
            <input
              aria-label="全局搜索"
              value={query}
              ref={input}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索项目内容"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && matches[0]) void wb.open(matches[0].path, matches[0])
              }}
            />
            <Tool label="区分大小写" active={sensitive} onClick={() => setSensitive(!sensitive)}>
              Aa
            </Tool>
          </div>
          <div className="side-note">
            {query
              ? matches.length + (matches.length === 150 ? '+' : '') + ' 个匹配结果'
              : wb.documents.size + ' 个已索引文件'}
          </div>
          <div className="scroll">
            {matches.map((hit) => (
              <ResultRow key={hit.path + ':' + hit.from} wb={wb} hit={hit} />
            ))}
          </div>
        </>
      )}
      {wb.panel === 'structure' && (
        <div className="scroll">
          {wb.active && (
            <div className="side-note">
              <LocateFixed size={14} /> {fileName(wb.active.path)}
            </div>
          )}
          <Outline key={wb.active?.path} wb={wb} symbols={wb.symbols} />
          {!wb.symbols.length && <div className="side-note">当前文件没有可显示的符号</div>}
        </div>
      )}
      {wb.panel === 'bookmarks' && (
        <div className="scroll">
          {!wb.bookmarks.length && <div className="side-note">右键点击行号可添加书签</div>}
          {wb.bookmarks.map((hit, i) => (
            <ResultRow wb={wb} key={i} hit={hit} remove={() => wb.removeBookmark(hit)} />
          ))}
        </div>
      )}
    </aside>
  )
}
