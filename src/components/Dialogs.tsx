import { tr } from '../i18n'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Bookmark, ChevronRight, FileSearch, Search, X } from 'lucide-react'
import { lineInfo } from '../workspace/workbench'
import { fileName, parent, type SymbolInfo } from '../language/model'
import type { Workbench } from '../workspace/workbench'
import { bookmarkDigits, type BookmarkDigit } from '../workspace/bookmarks'
import { bookmarkAction, hint, type Keymap } from '../input/keymap'
import { mac } from '../workspace/storage'
import { FileIcon, SymbolIcon, Tool } from './Icons'

export function Modal({
  title,
  close,
  children,
  variant = '',
}: {
  title: string
  close: () => void
  children: ReactNode
  variant?: string
}) {
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const el = panel.current
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true })
  }, [])
  return (
    <div
      className={'overlay ' + variant}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <section
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-label={title}
        aria-modal="true"
        className="dialog"
        onKeyDown={(e) => {
          if (e.key !== 'Tab' || e.defaultPrevented) return
          const nodes = e.currentTarget.querySelectorAll<HTMLElement>(
            'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea,[contenteditable="true"],[tabindex="0"]',
          )
          const first = nodes[0],
            last = nodes[nodes.length - 1]
          if (!first) return
          if (
            e.shiftKey &&
            (document.activeElement === first || document.activeElement === panel.current)
          ) {
            e.preventDefault()
            last.focus()
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault()
            first.focus()
          }
        }}
      >
        {variant !== 'finder' && (
          <header>
            <strong>{title}</strong>
            <Tool icon={X} label={tr('action.close')} onClick={close} />
          </header>
        )}
        {children}
      </section>
    </div>
  )
}

export function BookmarkNumbers({
  wb,
  keymap,
  pos,
  assign,
}: {
  wb: Workbench
  keymap: Keymap
  pos: number
  assign: (digit: BookmarkDigit) => void
}) {
  const group = useRef<HTMLDivElement>(null)
  const [preview, setPreview] = useState<BookmarkDigit>()
  const current = wb.bookmarks.find((m) => m.path === wb.active?.path && m.from === pos)?.digit
  const digit = preview ?? current
  const general = bookmarkDigits.some((n) => keymap[bookmarkAction(n)])
    ? tr('bookmark.hover')
    : mac
      ? tr('bookmark.jumpMac')
      : tr('bookmark.jumpOther')
  const shortcut = digit === undefined ? '' : hint(keymap, bookmarkAction(digit))
  useLayoutEffect(() => group.current?.focus({ preventScroll: true }), [])
  return (
    <div
      ref={group}
      className="bookmark-numbers"
      tabIndex={-1}
      role="group"
      aria-label={tr('bookmark.numbered')}
      onKeyDown={(e) => {
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.nativeEvent.isComposing) return
        const n = bookmarkDigits.find((value) => String(value) === e.key)
        if (n !== undefined) {
          e.preventDefault()
          assign(n)
        }
      }}
      onMouseLeave={() => setPreview(undefined)}
      onBlur={() => setPreview(undefined)}
    >
      <small>
        {tr('bookmark.numbered')}
        <kbd className="truncate">
          {digit === undefined
            ? general
            : shortcut
              ? shortcut + ' ' + tr('bookmark.jump')
              : tr('keymap.unbound')}
        </kbd>
      </small>
      <div>
        {bookmarkDigits.map((n) => {
          const owner = wb.bookmarks.find((m) => m.digit === n)
          const selected = n === current
          const title = selected
            ? tr('bookmark.unnumber')
            : owner
              ? tr('bookmark.move', { location: owner.path + ':' + owner.line })
              : tr('bookmark.set', { number: n })
          return (
            <button
              key={n}
              className={owner && !selected ? 'assigned' : ''}
              aria-pressed={selected}
              aria-label={tr('bookmark.numbered') + ' ' + n}
              title={title}
              onFocus={() => setPreview(n)}
              onMouseEnter={() => setPreview(n)}
              onClick={() => assign(n)}
            >
              {n}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function BookmarkPicker({
  wb,
  keymap,
  close,
}: {
  wb: Workbench
  keymap: Keymap
  close: () => void
}) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const rows = useRef<HTMLDivElement>(null)
  const list = wb.bookmarks
    .map((mark) => ({
      mark,
      text: lineInfo(wb.snapshotText(mark.path) ?? '', mark.from).line,
    }))
    .filter(({ mark, text }) =>
      ('#' + (mark.digit ?? '') + ' ' + mark.path + ':' + mark.line + ' ' + text)
        .toLowerCase()
        .includes(query.toLowerCase()),
    )
  function go(i: number) {
    const entry = list[i]
    if (!entry) return
    close()
    void wb.open(entry.mark.path, entry.mark)
  }
  useEffect(() => {
    rows.current?.children[index]?.scrollIntoView({ block: 'nearest' })
  }, [index, query])
  return (
    <Modal title={tr('bookmark.quick')} close={close} variant="finder">
      <div className="find-input">
        <Bookmark size={18} />
        <input
          autoFocus
          aria-label={tr('bookmark.find')}
          placeholder={tr('bookmark.hint')}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setIndex(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              go(index)
            }
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault()
              setIndex((index + (e.key === 'ArrowUp' ? -1 : 1) + list.length) % Math.max(1, list.length))
            }
          }}
        />
        <kbd>esc</kbd>
      </div>
      <div className="find-list scroll" ref={rows}>
        {list.map(({ mark, text }, i) => (
          <button
            key={mark.path + ':' + mark.line}
            className={i === index ? 'selected' : ''}
            onClick={() => go(i)}
            onMouseMove={() => setIndex(i)}
          >
            {mark.digit !== undefined && <span className="bookmark-digit">{mark.digit}</span>}
            <FileIcon path={mark.path} />
            <span className="truncate" title={mark.path}>
              {fileName(mark.path)}:{mark.line}
            </span>
            <small className="truncate">{text || tr('bookmark.emptyLine')}</small>
            <div className="spacer" />
            {mark.digit !== undefined && <kbd>{hint(keymap, bookmarkAction(mark.digit))}</kbd>}
            {i === index && <ChevronRight size={15} />}
          </button>
        ))}
        {!list.length && (
          <div className="no-match">{query ? tr('bookmark.noResults') : tr('bookmark.help')}</div>
        )}
      </div>
    </Modal>
  )
}

export function Finder({ wb, close }: { wb: Workbench; close: () => void }) {
  const [query, setQuery] = useState(''),
    [index, setIndex] = useState(0),
    [symbols, setSymbols] = useState<SymbolInfo[]>([])
  const results = useRef<HTMLDivElement>(null)
  const bySymbol = query.startsWith('@')
  const q = (bySymbol ? query.slice(1) : query).toLowerCase().trim()
  useEffect(() => {
    if (!bySymbol) return
    let current = true
    setSymbols([])
    wb.sync()
    void wb.services
      .request('workspaceSymbols', '', 0, q)
      .then((list) => {
        if (current) setSymbols(list)
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [bySymbol, q, wb, wb.searchRevision, wb.indexing])
  const list = bySymbol
    ? symbols
    : [
        ...wb.project.entries,
        ...(q ? [...wb.libraryFiles].map((path) => ({ path, folder: false })) : []),
      ]
        .filter((e) => !e.folder && e.path.toLowerCase().includes(q))
        .sort(
          (a, b) =>
            Number(fileName(b.path).toLowerCase().startsWith(q)) -
              Number(fileName(a.path).toLowerCase().startsWith(q)) || a.path.localeCompare(b.path),
        )
        .slice(0, 100)
  function go(i: number) {
    const entry = list[i]
    if (!entry) return
    close()
    void wb.open(entry.path, 'from' in entry ? entry : undefined)
  }
  useEffect(() => {
    results.current?.children[index]?.scrollIntoView({ block: 'nearest' })
  }, [index, query])
  return (
    <Modal title={tr('nav.quick')} variant="finder" close={close}>
      <div className="find-input">
        <Search size={19} />
        <input
          autoFocus
          aria-label={tr('nav.find')}
          placeholder={tr('nav.placeholder')}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setIndex(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              go(index)
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setIndex(
                (index + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % Math.max(1, list.length),
              )
            }
          }}
        />
        <kbd>esc</kbd>
      </div>
      <div className="find-tabs">
        {[tr('file.file'), tr('nav.symbol')].map((label, i) => (
          <button
            key={label}
            className={Number(bySymbol) === i ? 'selected' : ''}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setQuery((i ? '@' : '') + q)
              setIndex(0)
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div ref={results} className="find-list scroll">
        {list.map((entry, i) => (
          <button
            key={i}
            className={i === index ? 'selected' : ''}
            onClick={() => go(i)}
            onMouseMove={() => setIndex(i)}
          >
            {'kind' in entry ? <SymbolIcon kind={entry.kind} /> : <FileIcon path={entry.path} />}
            <span className="truncate">{'name' in entry ? entry.name : fileName(entry.path)}</span>
            <small className="truncate">{'name' in entry ? entry.path : parent(entry.path)}</small>
            <div className="spacer" />
            {i === index && <ChevronRight size={15} />}
          </button>
        ))}
        {!list.length && (
          <div className="no-match">
            <FileSearch size={20} />
            {tr('search.empty')}
          </div>
        )}
      </div>
    </Modal>
  )
}

export function NewItem({
  wb,
  close,
  path,
  folder,
}: {
  wb: Workbench
  close: () => void
  path: string
  folder: boolean
}) {
  const [name, setName] = useState(''),
    [error, setError] = useState(''),
    [saving, setSaving] = useState(false)
  return (
    <Modal title={folder ? tr('file.newFolder') : tr('file.new')} close={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (!name.trim() || saving) return
          setSaving(true)
          try {
            await wb.create([path, name.trim()].filter(Boolean).join('/'), folder)
            close()
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e))
            setSaving(false)
          }
        }}
      >
        <small>{[wb.project.name, path].filter(Boolean).join(' / ')}</small>
        <input
          autoFocus
          aria-label={folder ? tr('file.folderNameLabel') : tr('file.name')}
          placeholder={folder ? tr('file.folderName') : tr('file.nameHint')}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        {error && <p className="error">{error}</p>}
        <footer>
          <button type="button" onClick={close}>
            {tr('action.cancel')}
          </button>
          <button disabled={!name.trim() || saving} className="primary">
            {tr('action.create')}
          </button>
        </footer>
      </form>
    </Modal>
  )
}
