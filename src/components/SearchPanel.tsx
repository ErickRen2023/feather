import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Filter,
  History,
  RefreshCw,
  Square,
} from 'lucide-react'
import { tr } from '../i18n'
import { dirty, type Workbench } from '../workspace/workbench'
import { accumulate, readPage, search } from '../workspace/search'
import {
  empty,
  PAGE,
  pageTargets,
  type Group,
  type Hit,
  type Request,
  type Options,
} from '../workspace/searchModel'
import { FileIcon, Tool } from './Icons'
import './search.css'

const literalInput = {
  autoCapitalize: 'off',
  autoCorrect: 'off',
  autoComplete: 'off',
  spellCheck: false,
}

type Match = Hit & Pick<Group, 'path' | 'hash'>
const GroupRows = memo(function GroupRows({
  group: g,
  start,
  selected,
  jump,
}: {
  group: Group
  start: number
  selected: number
  jump: (at: number, hit: Match) => void
}) {
  return (
    <div className="search-group">
      <div className="result-path" title={g.path}>
        <FileIcon path={g.path} />
        <strong className="truncate">{g.path}</strong>
        <small>{g.count}</small>
      </div>
      {g.hits.map((h, i) => {
        const at = start + i
        return (
          <button
            key={at}
            title={g.path + ' · ' + h.line + ':' + h.column + '\n' + h.before + h.matched + h.after}
            className={'result-hit' + (selected === at ? ' selected' : '')}
            onClick={() => jump(at, { ...h, path: g.path, hash: g.hash })}
          >
            <small>
              {h.line}:{h.column}
            </small>
            <code className="truncate">
              <span>{h.before}</span>
              <mark>{h.matched || '│'}</mark>
              {h.to - h.from > h.matched.length ? '…' : h.after}
            </code>
          </button>
        )
      })}
    </div>
  )
})
function initial() {
  return {
    ...empty(),
    total: 0,
    state: 'idle' as 'idle' | 'running' | 'done' | 'partial' | 'cancelled' | 'failed',
    error: '',
  }
}
type Props = {
  wb: Workbench
  query: string
  setQuery: (q: string) => void
  options: Options
  setOptions: (o: Options) => void
}

export function SearchPanel({ wb, query, setQuery, options, setOptions }: Props) {
  const [filters, setFilters] = useState(
    !!(options.directory || options.include || options.exclude || options.ignored),
  )
  const [recent, showRecent] = useState(false)
  const [revision, refresh] = useState(0)
  const [result, setResult] = useState(initial)
  const [page, setPage] = useState<{ start: number; groups: Group[] }>()
  const [selected, select] = useState(-1)
  const [loading, setLoading] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const job = useRef<AbortController | null>(null)
  const snapshot = useRef<Request | null>(null)
  const project = wb.project
  const openFiles = options.open ? JSON.stringify(wb.tabs.map((t) => t.path)) : ''
  const update = (values: Partial<Options>) => setOptions({ ...options, ...values })
  const pendingStep = useRef(0)
  const remember = useCallback(() => {
    if (query.trim() && query.length <= 512)
      wb.searchHistory = [query, ...wb.searchHistory.filter((s) => s !== query)].slice(0, 20)
  }, [wb, query])
  useLayoutEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])
  useLayoutEffect(() => {
    const controller = new AbortController()
    job.current = controller
    const { signal } = controller
    const all = initial()
    pendingStep.current = 0
    setPage(undefined)
    select(-1)
    setLoading(false)
    if (scroll.current) scroll.current.scrollTop = 0
    if (!query) {
      setResult(all)
      return
    }
    all.state = 'running'
    setResult({ ...all })
    const timer = window.setTimeout(() => {
      const request: Request = {
        ...options,
        query,
        directory: options.directory.trim().replace(/^\.\//, '').replace(/\/+$/, ''),
        buffers: Object.fromEntries(
          wb.tabs.filter((b) => !b.library && (dirty(b) || options.open)).map((b) => [b.path, b.text]),
        ),
      }
      snapshot.current = request
      void search(project, request, signal, (batch) => {
        if (signal.aborted) return
        accumulate(all, batch)
        for (const file of batch.files) all.total += file.count
        if (batch.done) all.state = all.failed || all.large ? 'partial' : 'done'
        setResult({ ...all })
      }).catch((e) => {
        if (!signal.aborted) setResult({ ...all, state: 'failed', error: String(e) })
      })
    }, 110)
    const history = window.setTimeout(remember, 900)
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(history)
      controller.abort()
      job.current?.abort()
    }
  }, [query, options, wb, project, wb.searchRevision, openFiles, revision])

  const running = result.state === 'running'
  const start = page?.start ?? 0
  const groups = page?.groups ?? result.files.slice(0, PAGE).filter((f) => f.hits.length)
  const rows = groups.flatMap((g) => g.hits.map((hit) => ({ ...hit, path: g.path, hash: g.hash })))
  function cancel() {
    pendingStep.current = 0
    job.current?.abort()
    if (running) setResult({ ...result, state: 'cancelled' })
    setLoading(false)
  }
  const jump = useCallback(
    (at: number, hit: Match) => {
      if (!hit) return
      remember()
      select(at)
      void wb.open(hit.path, hit)
    },
    [remember, wb],
  )
  async function turn(offset: number, go?: number) {
    if (!snapshot.current || running || loading || offset < 0 || offset >= result.total) return
    if (offset === start) {
      if (go !== undefined) jump(go, rows[go - start])
      return
    }
    const controller = new AbortController()
    job.current = controller
    setLoading(true)
    try {
      const targets = pageTargets(result.files, offset)
      const files = await readPage(project, { ...snapshot.current, targets }, controller.signal)
      if (controller.signal.aborted) return
      setPage({ start: offset, groups: files })
      if (scroll.current) scroll.current.scrollTop = 0
      if (go !== undefined)
        jump(
          go,
          files.flatMap((g) => g.hits.map((h) => ({ ...h, path: g.path, hash: g.hash })))[go - offset],
        )
      else select(-1)
    } catch {
      if (!controller.signal.aborted) {
        wb.alert(tr('search.stale'))
        refresh((n) => n + 1)
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }
  function step(delta: number) {
    if (running && (!result.total || (delta < 0 && selected < 1))) {
      pendingStep.current = delta
      return
    }
    if (!result.total || loading) return
    const at =
      ((selected < 0 ? (delta > 0 ? start - 1 : start) : selected) + delta + result.total) % result.total
    if (at >= start && at < start + rows.length) jump(at, rows[at - start])
    else if (!running) void turn(Math.floor(at / PAGE) * PAGE, at)
  }
  useLayoutEffect(() => {
    scroll.current?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' })
  }, [selected, page])
  useLayoutEffect(() => {
    const direction = pendingStep.current
    if (direction && (!running || (direction > 0 && result.total))) {
      pendingStep.current = 0
      step(direction)
    }
  }, [running, result.total])
  useLayoutEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (
        e.key !== 'F4' ||
        e.isComposing ||
        e.altKey ||
        e.metaKey ||
        e.ctrlKey ||
        e.defaultPrevented ||
        document.querySelector('.overlay') ||
        !query
      )
        return
      e.preventDefault()
      step(e.shiftKey ? -1 : 1)
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
  const stats = tr('search.total', {
    count: result.total,
    files: result.files.length,
    scanned: result.scanned,
  })
  let index = start
  return (
    <div
      className="search-panel"
      data-search-state={result.state}
      data-search-total={result.total}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') {
          if (recent) showRecent(false)
          else if (running || loading) cancel()
          else wb.editor?.focus()
        }
      }}
    >
      <div className="side-input">
        <input
          {...literalInput}
          aria-label={tr('panel.search')}
          ref={input}
          value={query}
          placeholder={tr('search.project')}
          onChange={(e) => {
            setQuery(e.target.value)
            showRecent(false)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') {
              e.preventDefault()
              step(e.shiftKey ? -1 : 1)
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              if (e.altKey) showRecent(!recent)
              else step(e.key === 'ArrowDown' ? 1 : -1)
            }
          }}
        />
        <Tool
          label={tr('search.case')}
          active={options.sensitive}
          onClick={() => update({ sensitive: !options.sensitive })}
        >
          Aa
        </Tool>
        <Tool
          label={tr('search.word')}
          active={options.word}
          onClick={() => update({ word: !options.word })}
        >
          <u>ab</u>
        </Tool>
        <Tool
          label={tr('search.regex')}
          active={options.regex}
          onClick={() => update({ regex: !options.regex })}
        >
          .*
        </Tool>
      </div>
      <div className="search-tools">
        <button
          className="search-scope truncate"
          title={tr('search.scope')}
          aria-pressed={options.open}
          onClick={() => update({ open: !options.open })}
        >
          {tr(options.open ? 'search.open' : 'search.all')}
        </button>
        <Tool
          size={14}
          icon={Filter}
          label={tr('search.filters')}
          active={
            filters || !!(options.directory || options.include || options.exclude || options.ignored)
          }
          onClick={() => setFilters(!filters)}
        />
        <Tool
          size={15}
          icon={History}
          label={tr('search.history')}
          onClick={() => showRecent(!recent)}
        />
        <div className="spacer" />
        <Tool
          size={15}
          icon={ArrowUp}
          label={tr('search.previous')}
          disabled={!result.total || loading}
          onClick={() => step(-1)}
        />
        <Tool
          size={15}
          icon={ArrowDown}
          label={tr('search.next')}
          disabled={!result.total || loading}
          onClick={() => step(1)}
        />
        {running || loading ? (
          <Tool size={13} icon={Square} label={tr('search.cancel')} onClick={cancel} />
        ) : (
          <Tool
            size={14}
            icon={RefreshCw}
            label={tr('search.run')}
            disabled={!query}
            onClick={() => refresh((n) => n + 1)}
          />
        )}
      </div>
      {recent && (
        <div className="search-history scroll">
          {!wb.searchHistory.length && <small>{tr('search.noHistory')}</small>}
          {wb.searchHistory.map((s) => (
            <button
              className="truncate"
              key={s}
              onClick={() => {
                setQuery(s)
                showRecent(false)
                input.current?.focus()
              }}
            >
              {s}
            </button>
          ))}
        </div>
      )}
      {filters && (
        <div className="search-filters scroll">
          {(['directory', 'include', 'exclude'] as const).map((key) => (
            <label key={key}>
              {tr(`search.${key}`)}
              <input
                {...literalInput}
                value={options[key]}
                onChange={(e) => update({ [key]: e.target.value })}
                placeholder={{ directory: 'src', include: '*.ts, *.go', exclude: '**/test/**' }[key]}
              />
            </label>
          ))}
          <label>
            <input
              type="checkbox"
              checked={options.ignored}
              onChange={(e) => update({ ignored: e.target.checked })}
            />
            {tr('search.ignore')}
          </label>
          <small>{tr('search.rules')}</small>
        </div>
      )}
      {result.state === 'idle' ? (
        <div className="side-note">{tr('search.help')}</div>
      ) : (
        <div className="search-status" role="status">
          <strong>
            {tr(
              loading
                ? 'search.running'
                : result.state === 'done' && !result.total
                  ? 'search.empty'
                  : `search.${result.state}`,
            )}
          </strong>
          {result.state !== 'failed' && <span>{stats}</span>}
          {result.error && <div className="search-error scroll">{result.error}</div>}
          {!!(result.failed || result.large || result.binary) && (
            <div className="search-skipped" title={result.errors.join('\n')}>
              {tr('search.skipped', {
                failed: result.failed,
                binary: result.binary,
                large: result.large,
              })}
              {!!result.errors.length && <div className="truncate">{result.errors[0]}</div>}
            </div>
          )}
        </div>
      )}
      <div className="scroll search-rows" ref={scroll}>
        {groups.map((group) => {
          const row = (
            <GroupRows key={group.path} group={group} start={index} selected={selected} jump={jump} />
          )
          index += group.hits.length
          return row
        })}
      </div>
      {result.total > PAGE && (
        <div className="search-pages">
          <Tool
            icon={ChevronLeft}
            size={16}
            label={tr('search.prevPage')}
            disabled={running || loading || !start}
            onClick={() => void turn(start - PAGE)}
          />
          <span>
            {start + 1}–{start + rows.length} / {result.total}
          </span>
          <Tool
            icon={ChevronRight}
            size={16}
            label={tr('search.nextPage')}
            disabled={running || loading || start + PAGE >= result.total}
            onClick={() => void turn(start + PAGE)}
          />
        </div>
      )}
    </div>
  )
}
