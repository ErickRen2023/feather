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
            <Tool icon={X} label="关闭" onClick={close} />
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
    ? '悬停查看快捷键'
    : mac
      ? '⌘⌥ + 数字跳转'
      : 'Ctrl+Alt+数字跳转'
  const shortcut = digit === undefined ? '' : hint(keymap, bookmarkAction(digit))
  useLayoutEffect(() => group.current?.focus({ preventScroll: true }), [])
  return (
    <div
      ref={group}
      className="bookmark-numbers"
      tabIndex={-1}
      role="group"
      aria-label="数字书签"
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
        数字书签
        <kbd className="truncate">
          {digit === undefined ? general : shortcut ? shortcut + ' 跳转' : '未设置快捷键'}
        </kbd>
      </small>
      <div>
        {bookmarkDigits.map((n) => {
          const owner = wb.bookmarks.find((m) => m.digit === n)
          const selected = n === current
          const title = selected
            ? '取消编号，保留书签'
            : owner
              ? '将编号从 ' + owner.path + ':' + owner.line + ' 移到本行'
              : '设为书签 ' + n
          return (
            <button
              key={n}
              className={owner && !selected ? 'assigned' : ''}
              aria-pressed={selected}
              aria-label={'数字书签 ' + n}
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
      text: lineInfo(wb.documents.get(mark.path) ?? '', mark.from).line,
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
    <Modal title="快速跳转书签" close={close} variant="finder">
      <div className="find-input">
        <Bookmark size={18} />
        <input
          autoFocus
          aria-label="查找书签"
          placeholder="按编号（如 #1）、文件、行号或代码查找书签"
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
            <small className="truncate">{text || '空行'}</small>
            <div className="spacer" />
            {mark.digit !== undefined && <kbd>{hint(keymap, bookmarkAction(mark.digit))}</kbd>}
            {i === index && <ChevronRight size={15} />}
          </button>
        ))}
        {!list.length && (
          <div className="no-match">{query ? '未找到匹配的书签' : '右键点击行号可添加书签'}</div>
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
    wb.sync()
    void wb.client
      .ask('symbols', '', 0, q)
      .then((list) => {
        if (current) setSymbols(list)
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [bySymbol, q, wb])
  const list = bySymbol
    ? symbols
    : wb.project.entries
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
    <Modal title="快速查找" variant="finder" close={close}>
      <div className="find-input">
        <Search size={19} />
        <input
          autoFocus
          aria-label="查找文件或符号"
          placeholder="输入文件名或 @符号"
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
        {['文件', '符号'].map((label, i) => (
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
            未找到匹配项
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
  const label = folder ? '文件夹' : '文件'
  return (
    <Modal title={'新建' + label} close={close}>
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
          aria-label={label + '名'}
          placeholder={folder ? '文件夹名称' : '文件名，如 hello.py'}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        {error && <p className="error">{error}</p>}
        <footer>
          <button type="button" onClick={close}>
            取消
          </button>
          <button disabled={!name.trim() || saving} className="primary">
            创建
          </button>
        </footer>
      </form>
    </Modal>
  )
}
