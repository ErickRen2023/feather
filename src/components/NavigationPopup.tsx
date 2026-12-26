import { tr } from '../i18n'
import { Text } from '@codemirror/state'
import { CornerDownLeft, PanelBottomOpen, X } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { sourceLabel, fileName, parent, type Location } from '../language/model'
import type { NavigationCandidates, Workbench } from '../workspace/workbench'
import { FileIcon, Tool } from './Icons'

// Hits are grouped by file. Build its line index just once, including for same-line calls.
function previews(hits: NavigationCandidates['hits'], wb: Workbench) {
  let path: string | undefined
  let doc: Text
  return hits.map((hit) => {
    if (path !== hit.path) {
      path = hit.path
      doc = Text.of((wb.snapshotText(path) ?? (hit as { text?: string }).text ?? '').split('\n'))
    }
    if (!doc.length && hit.preview !== undefined) {
      const col = Math.max(0, (hit.column ?? 1) - 1)
      return {
        hit,
        number: hit.line ?? 1,
        column: col + 1,
        before: hit.preview.slice(0, col).trimStart(),
        match: hit.preview.slice(col, col + hit.to - hit.from),
        after: hit.preview.slice(col + hit.to - hit.from),
      }
    }
    const from = Math.min(hit.from, doc.length)
    const line = doc.lineAt(from)
    const column = from - line.from
    const prefix = line.text.slice(0, column).trimStart()
    const end = hit.to - line.from
    return {
      hit,
      number: line.number,
      column: column + 1,
      before: prefix.length > 30 ? '…' + prefix.slice(-28) : prefix,
      match: line.text.slice(column, end),
      after: line.text.slice(end, end + 100),
    }
  })
}

type Props = { wb: Workbench; list: NavigationCandidates }
export function NavigationPopup({ wb, list }: Props) {
  const popup = useRef<HTMLDivElement>(null)
  const options = useRef<HTMLDivElement>(null)
  const [selected, select] = useState(0)
  const rows = useMemo(() => previews(list.hits, wb), [list, wb])
  const count = tr(
    list.kind === 'references'
      ? 'nav.referenceCount'
      : list.kind === 'related'
        ? 'nav.relatedCount'
        : 'nav.definitionCount',
    { count: rows.length },
  )
  const open = (hit: Location) => void wb.open(hit.path, hit)
  useLayoutEffect(() => {
    const view = wb.editor
    const el = popup.current!
    if (!view) return
    const place = () => {
      const rect = view.coordsAtPos(list.anchor)
      const bounds = view.scrollDOM.getBoundingClientRect()
      if (!rect || rect.bottom < bounds.top || rect.top > bounds.bottom) {
        wb.dismissCandidates()
        return
      }
      const below = window.innerHeight - rect.bottom - 14
      const above = rect.top - 14
      el.style.maxHeight = Math.min(384, Math.max(above, below)) + 'px'
      el.style.left = Math.max(8, Math.min(rect.left - 8, window.innerWidth - el.offsetWidth - 8)) + 'px'
      el.style.top = (el.offsetHeight <= below ? rect.bottom + 6 : rect.top - el.offsetHeight - 6) + 'px'
    }
    place()
    options.current!.focus({ preventScroll: true })
    window.addEventListener('resize', place)
    view.scrollDOM.addEventListener('scroll', place)
    return () => {
      window.removeEventListener('resize', place)
      view.scrollDOM.removeEventListener('scroll', place)
    }
  }, [wb, list])

  return (
    <div
      ref={popup}
      className="navigation-popup"
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) wb.dismissCandidates()
      }}
    >
      <div className="navigation-header">
        <strong className="truncate">{list.name}</strong>
        <small>{count}</small>
        <div className="spacer" />
        <button className="navigation-pin" onClick={() => wb.pinCandidates()}>
          <PanelBottomOpen size={14} />
          {tr('nav.show')}
        </button>
        <Tool
          icon={X}
          size={15}
          label={tr('nav.close')}
          onClick={() => {
            wb.dismissCandidates()
            wb.editor?.focus()
          }}
        />
      </div>
      <div
        ref={options}
        className="navigation-options scroll"
        role="listbox"
        aria-label={list.name + ' ' + count}
        aria-activedescendant={'candidate-' + selected}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            open(rows[selected].hit)
            return
          }
          const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
          if (!step) return
          e.preventDefault()
          const next = (selected + step + rows.length) % rows.length
          select(next)
          options.current?.children[next].scrollIntoView({ block: 'nearest' })
        }}
      >
        {rows.map(({ hit, number, column, before, match, after }, i) => (
          <button
            key={i}
            id={'candidate-' + i}
            role="option"
            tabIndex={-1}
            aria-selected={selected === i}
            className={'navigation-hit' + (selected === i ? ' selected' : '')}
            title={sourceLabel(hit.path) + ':' + number + ':' + column}
            onMouseMove={() => select(i)}
            onClick={() => open(hit)}
          >
            <FileIcon path={hit.path} />
            <span className="navigation-info">
              <span>
                {hit.relation && <small className="relation">{tr(hit.relation)}</small>}
                <span className="truncate">{fileName(hit.path)}</span>
                <small>
                  {number}:{column}
                </small>
                <small className="truncate">{parent(sourceLabel(hit.path))}</small>
              </span>
              <code className="truncate">
                {before}
                <mark>{match}</mark>
                {after}
              </code>
            </span>
            {selected === i && <CornerDownLeft size={14} />}
          </button>
        ))}
      </div>
    </div>
  )
}
