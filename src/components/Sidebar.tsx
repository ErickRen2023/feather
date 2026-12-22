import { ExternalLibraries } from './ExternalLibraries'
import { tr, locale, type Locale } from '../i18n'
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
import { DirIcon, FileIcon, Tool } from './Icons'
import { Outline } from './Outline'
import { dirty, lineInfo, type Workbench } from '../workspace/workbench'
import type { Entry } from '../workspace/storage'
import type { BookmarkDigit } from '../workspace/bookmarks'
import { hint, type Keymap } from '../input/keymap'
import { sourceLabel, fileName, parent, type Location } from '../language/model'

type TreeProps = {
  language: Locale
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
    <div className="tree scroll" role="tree" ref={container} aria-label={tr('project.files')}>
      {rows.map(({ item: { folder, path }, depth }) => {
        const open = wb.expanded.has(path)
        const inactive = wb.go?.inactive(path)
        return (
          <button
            role="treeitem"
            aria-expanded={folder ? open : undefined}
            aria-selected={active === path}
            title={inactive ? path + ' · ' + tr('go.inactive') : path || wb.project.name}
            key={path}
            className={'tree-row ' + (active === path ? 'selected ' : '') + (!path ? 'root-row' : '')}
            style={{ paddingLeft: 7 + depth * 17, opacity: inactive ? 0.5 : undefined }}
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
            {!path && wb.project.mode === 'example' && (
              <span className="demo-badge">{tr('project.demo')}</span>
            )}
            {path && changed.includes(path) && <span className="dot" />}
          </button>
        )
      })}
      <ExternalLibraries wb={wb} />
    </div>
  )
})

export function ResultRow({
  wb,
  hit,
  remove,
}: {
  wb: Workbench
  hit: Location & { digit?: BookmarkDigit; line?: number; column?: number; preview?: string }
  remove?: () => void
}) {
  const { line, number, column } = lineInfo(wb.documents.get(hit.path) ?? '', hit.from)
  return (
    <div className="result-line">
      <button
        className="result-hit"
        onClick={() => void wb.open(hit.path, hit)}
        title={sourceLabel(hit.path)}
      >
        <span className="result-path">
          {hit.digit !== undefined && <span className="bookmark-digit">{hit.digit}</span>}
          <FileIcon path={hit.path} />
          <span className="truncate">{sourceLabel(hit.path)}</span>
          <small>
            {hit.to > hit.from
              ? (hit.line ?? number) + ':' + (hit.column ?? column)
              : (hit.line ?? number)}
          </small>
        </span>
        <code className="truncate">{line || hit.preview || tr('bookmark.emptyLine')}</code>
      </button>
      {remove && <Tool icon={X} label={tr('bookmark.remove')} onClick={remove} size={14} />}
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
  const titles = {
    project: tr('panel.project'),
    search: tr('panel.search'),
    structure: tr('panel.structure'),
    bookmarks: tr('panel.bookmarks'),
  }
  return (
    <aside className="sidebar">
      <div className="side-heading">
        <strong>{titles[wb.panel]}</strong>
        <div className="spacer" />
        {wb.panel === 'project' && (
          <>
            <Tool
              icon={FolderOpen}
              label={tr('file.openProject') + '  ' + hint(keymap, 'open')}
              onClick={choose}
            />
            {!wb.project.single && (
              <Tool icon={Plus} label={tr('file.newItem')} onClick={(e) => openMenu(e, '')} />
            )}
            <Tool
              icon={RefreshCw}
              size={15}
              label={tr('project.refresh')}
              onClick={() => void wb.refresh()}
            />
            {!wb.project.single && (
              <Tool
                icon={ChevronsDownUp}
                label={tr('project.collapse')}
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
              label={tr('bookmark.quick') + ' ' + hint(keymap, 'bookmarkList')}
              onClick={pickBookmark}
            />
            <Tool icon={Bookmark} label={tr('bookmark.toggle')} onClick={() => wb.bookmark()} />
          </>
        )}
        <Tool icon={Minus} label={tr('panel.hide')} onClick={() => wb.toggle(wb.panel!)} />
      </div>
      {wb.panel === 'project' && (
        <Tree
          language={locale()}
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
              aria-label={tr('panel.search')}
              value={query}
              ref={input}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tr('search.project')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && matches[0]) void wb.open(matches[0].path, matches[0])
              }}
            />
            <Tool label={tr('search.case')} active={sensitive} onClick={() => setSensitive(!sensitive)}>
              Aa
            </Tool>
          </div>
          <div className="side-note">
            {query
              ? tr('search.matches', { count: matches.length + (matches.length === 150 ? '+' : '') })
              : tr('search.indexed', { count: wb.documents.size })}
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
          {!wb.symbols.length && <div className="side-note">{tr('outline.empty')}</div>}
        </div>
      )}
      {wb.panel === 'bookmarks' && (
        <div className="scroll">
          {!wb.bookmarks.length && <div className="side-note">{tr('bookmark.help')}</div>}
          {wb.bookmarks.map((hit, i) => (
            <ResultRow wb={wb} key={i} hit={hit} remove={() => wb.removeBookmark(hit)} />
          ))}
        </div>
      )}
    </aside>
  )
}
