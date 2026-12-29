import { download } from '../workspace/storage'
import { encode } from '../workspace/text'
import { tr } from '../i18n'
import { createPortal } from 'react-dom'
import {
  lazy,
  Suspense,
  useRef,
  useLayoutEffect,
  useState,
  type PointerEvent,
  type ReactNode,
} from 'react'
import {
  X,
  Check,
  CircleDashed,
  Clock3,
  CircleAlert,
  ChevronRight,
  LockKeyhole,
  CodeXml,
  Columns2,
  Eye,
  Link2,
  Unlink2,
} from 'lucide-react'
import { Editor } from '../editor/Editor'
import type { Settings } from '../editor/settings'
import { enabledPlugin } from '../language/plugins'
import { sourceLabel, fileName, parent } from '../language/model'
import { dirty, type Buffer, type Workbench } from '../workspace/workbench'
import type { Edge, Layout, Pane } from '../workspace/layout'
import { FileIcon } from './Icons'
import './panes.css'

const MarkdownPreview = lazy(() => import('./MarkdownPreview'))
const markdownModes = [
  ['source', 'markdown.edit', CodeXml],
  ['split', 'markdown.split', Columns2],
  ['preview', 'markdown.preview', Eye],
] as const
type MarkdownMode = (typeof markdownModes)[number][0]

type Props = {
  wb: Workbench
  settings: Settings
  layout: Layout
  empty: ReactNode
  zoomPane?: Pane
  zoom: ReactNode
  compare: () => void
  close: (group: Pane, tabs: Buffer[]) => void
  menu: (
    name: 'gutter' | 'code' | 'tab',
    x: number,
    y: number,
    tab: Buffer,
    group: Pane,
    pos?: number,
  ) => void
}
type Drop = {
  group: Pane
  edge?: Edge
  index?: number
  rect: { top: number; left: number; width: number; height: number }
}
function dropTarget(wb: Workbench, x: number, y: number): Drop | undefined {
  const host = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-pane]')
  if (!host) return
  const group = wb.panes.find((g) => g.id === Number(host.dataset.pane))
  if (!group) return
  const rect = host.getBoundingClientRect()
  const strip = host.querySelector('.tabs')!.getBoundingClientRect()
  if (y <= strip.bottom) {
    const tabs = [...host.querySelectorAll('.tab')].map((el) => el.getBoundingClientRect())
    const index = tabs.filter((t) => x > t.left + t.width / 2).length
    const line = tabs[index]?.left ?? tabs.at(-1)?.right ?? rect.left
    return {
      group,
      index,
      rect: { top: strip.top, left: Math.min(line, strip.right - 3), width: 3, height: strip.height },
    }
  }
  const box = {
    left: rect.left,
    top: strip.bottom,
    width: rect.width,
    height: rect.bottom - strip.bottom,
  }
  const dx = (x - box.left) / box.width,
    dy = (y - box.top) / box.height
  const nearest = Math.min(dx, 1 - dx, dy, 1 - dy)
  if (nearest > 0.26) return { group, rect: box }
  const edge = nearest === dx ? 'left' : nearest === 1 - dx ? 'right' : nearest === dy ? 'top' : 'bottom'
  if (edge === 'left' || edge === 'right') {
    box.width /= 2
    if (edge === 'right') box.left += box.width
  } else {
    box.height /= 2
    if (edge === 'bottom') box.top += box.height
  }
  return { group, edge, rect: box }
}
function EditorGroup({
  wb,
  settings,
  layout: g,
  empty,
  close,
  compare,
  menu,
  zoom,
  zoomPane,
}: Props & { layout: Pane }) {
  const strip = useRef<HTMLDivElement>(null)
  const b = g.active
  const [mdMode, setMdMode] = useState<MarkdownMode>('split')
  const [sync, setSync] = useState(true)
  const markdown = b && enabledPlugin(b.path, settings.disabledPlugins)?.id === 'Markdown'
  const active = wb.current === g
  const [drop, setDrop] = useState<Drop>()
  const drag = useRef<{ x: number; y: number; tab: Buffer; dragged: boolean } | undefined>(undefined)
  const suppress = useRef(false)
  useLayoutEffect(() => {
    strip.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [b, g.tabs.length, active])
  function finish(e: PointerEvent) {
    const start = drag.current
    drag.current = undefined
    setDrop(undefined)
    if (!start || (!start.dragged && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 6)) return
    suppress.current = true
    const target = dropTarget(wb, e.clientX, e.clientY)
    if (!target) return
    wb.moveTab(g, start.tab, target.group, target.edge, target.index, e.altKey)
  }
  return (
    <section
      className={'editor-group' + (active ? ' current' : '')}
      data-pane={g.id}
      onFocusCapture={() => wb.selectPane(g)}
      onPointerDownCapture={(e) => {
        if (!(e.target as Element).closest('.tabs')) wb.beginPointer(g)
      }}
    >
      <div className="tab-row">
        <div
          className="tabs"
          ref={strip}
          role="tablist"
          onWheel={(e) => {
            if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY
          }}
          onPointerMove={(e) => {
            const start = drag.current
            if (!start) return
            if (!start.dragged && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 6) return
            start.dragged = true
            setDrop(dropTarget(wb, e.clientX, e.clientY))
          }}
          onPointerUp={finish}
          onLostPointerCapture={() => {
            drag.current = undefined
            setDrop(undefined)
          }}
        >
          {g.tabs.map((t) => (
            <div
              key={t.path}
              className={'tab' + (t === b ? ' active' : '') + (dirty(t) ? ' modified' : '')}
              onContextMenu={(e) => {
                e.preventDefault()
                menu('tab', e.clientX, e.clientY, t, g)
              }}
              onAuxClick={(e) => {
                if (e.button === 1) close(g, [t])
              }}
              onClick={(e) => {
                if (!suppress.current && !(e.target as Element).closest('.close-tab'))
                  void wb.open(t.path, undefined, true, g)
                suppress.current = false
              }}
              onPointerDown={(e) => {
                if (e.button === 0 && !(e.target as Element).closest('.close-tab')) {
                  e.preventDefault()
                  suppress.current = false
                  e.currentTarget.setPointerCapture(e.pointerId)
                  drag.current = { tab: t, x: e.clientX, y: e.clientY, dragged: false }
                }
              }}
            >
              <button role="tab" aria-selected={t === b} title={sourceLabel(t.path)}>
                {t.external ? (
                  <CircleAlert
                    className="external-icon"
                    size={14}
                    aria-label={tr(`external.${t.external.kind}`)}
                  />
                ) : (
                  <FileIcon path={t.path} />
                )}
                {fileName(t.path)}
              </button>
              <button
                className="close-tab"
                title={tr('action.close') + ' ' + fileName(t.path)}
                aria-label={tr('action.close') + ' ' + sourceLabel(t.path)}
                onClick={() => close(g, [t])}
              >
                <X size={14} />
                {dirty(t) && <i className="dot" />}
              </button>
            </div>
          ))}
        </div>
      </div>
      {b ? (
        <>
          <div className="breadcrumb">
            <div className="crumbs">
              {b.library ? (
                <span title={sourceLabel(b.path)}>
                  <LockKeyhole size={13} />{' '}
                  {parent(sourceLabel(b.path)).replace(/\/[a-f0-9-]{36}\//, '/')}{' '}
                  <ChevronRight size={13} />
                </span>
              ) : (
                !wb.project.single && (
                  <>
                    <button
                      onClick={() => {
                        wb.panel = 'project'
                        wb.reveal(b.path)
                        wb.notify()
                      }}
                    >
                      {wb.project.name}
                    </button>
                    {parent(b.path)
                      .split('/')
                      .filter(Boolean)
                      .map((part, i) => (
                        <span key={i}>
                          <ChevronRight size={13} />
                          {part}
                        </span>
                      ))}
                    <ChevronRight size={13} />
                  </>
                )
              )}
              <span>
                <FileIcon path={b.path} />
                {fileName(b.path)}
              </span>
            </div>
            <div className="spacer" />
            {markdown && (
              <div role="group" aria-label={tr('markdown.view')} className="md-toolbar">
                {markdownModes.map(([value, label, Icon]) => (
                  <button
                    key={value}
                    title={tr(label)}
                    aria-label={tr(label)}
                    aria-pressed={mdMode === value}
                    onClick={() => setMdMode(value)}
                  >
                    <Icon size={15} />
                  </button>
                ))}
                {mdMode === 'split' && (
                  <button
                    title={sync ? tr('markdown.syncOff') : tr('markdown.syncOn')}
                    aria-label={tr('markdown.sync')}
                    aria-pressed={sync}
                    onClick={() => setSync(!sync)}
                  >
                    {sync ? <Link2 size={15} /> : <Unlink2 size={15} />}
                  </button>
                )}
              </div>
            )}
            {active && wb.associated?.path === b.path && (
              <button className="java-associated" onClick={() => void wb.open(b.path, wb.associated)}>
                <span className="truncate">
                  {tr('libraries.associated', {
                    name: b.text.slice(wb.associated.from, wb.associated.to),
                  })}
                </span>
              </button>
            )}
            {active && !b.library && (
              <button
                className={
                  'check-code ' +
                  (wb.issues.length || wb.check === 'failed'
                    ? 'warning'
                    : wb.check === 'ready'
                      ? ''
                      : 'pending')
                }
                title={wb.checkLabel}
                aria-label={wb.checkLabel}
                data-check={wb.check}
                onClick={() => wb.showResults(wb.results === 'issues' ? null : 'issues')}
              >
                {wb.issues.length ? (
                  <>
                    <CircleAlert size={15} />
                    {wb.issues.length}
                  </>
                ) : wb.check === 'ready' ? (
                  <Check size={16} />
                ) : wb.check === 'checking' ? (
                  <Clock3 size={15} />
                ) : wb.check === 'failed' ? (
                  <CircleAlert size={15} />
                ) : (
                  <CircleDashed size={15} />
                )}
              </button>
            )}
          </div>
          {b.external && (
            <div className="external-notice" role="status">
              <span>{tr(`external.${b.external.kind}`)}</span>
              {b.external.kind === 'changed' ? (
                <>
                  <button onClick={compare}>{tr('external.compare')}</button>
                  <button onClick={() => wb.keepLocal(b)}>{tr('external.local')}</button>
                  <button onClick={compare}>{tr('external.reload')}</button>
                </>
              ) : (
                <>
                  {b.external.kind === 'deleted' && (
                    <>
                      {!b.external.kept && (
                        <button onClick={() => wb.keepLocal(b)}>{tr('external.keep')}</button>
                      )}
                      {!(wb.project.single && wb.project.webSource) && (
                        <button disabled={wb.isSaving(b)} onClick={() => void wb.restoreFile(b)}>
                          {tr('external.restore')}
                        </button>
                      )}
                    </>
                  )}
                  <button onClick={() => void download(b.path, encode(b)).catch((e) => wb.alert(e))}>
                    {tr('external.export')}
                  </button>
                </>
              )}
            </div>
          )}
          <div className="editor-body">
            <div className="editor-source" hidden={markdown && mdMode === 'preview'}>
              <Editor
                path={b.path}
                readOnly={!!b.library || (!dirty(b) && wb.isReadOnly(b.path))}
                wb={wb}
                group={g}
                buffer={b}
                settings={markdown && mdMode === 'split' ? { ...settings, wrap: true } : settings}
                goRevision={wb.go?.revision}
                marks={wb.bookmarks}
                onMenu={(name, x, y, pos) => {
                  wb.selectPane(g)
                  menu(name, x, y, b, g, pos)
                }}
              />
              {zoomPane === g && zoom}
            </div>
            {markdown && mdMode !== 'source' && (
              <Suspense fallback={<div className="spacer" />}>
                <MarkdownPreview
                  key={b.path}
                  path={b.path}
                  wb={wb}
                  text={b.text}
                  group={g}
                  sync={mdMode === 'split' && sync}
                  previewOnly={mdMode === 'preview'}
                />
              </Suspense>
            )}
          </div>
        </>
      ) : (
        empty
      )}
      {drop &&
        createPortal(
          <div
            className={'drop-hint' + (drop.index !== undefined ? ' insert' : '')}
            style={drop.rect}
          />,
          document.querySelector('.app')!,
        )}
    </section>
  )
}
export function EditorArea(props: Props) {
  const { wb, layout } = props
  if ('tabs' in layout) return <EditorGroup {...props} layout={layout} key={layout.id} />
  const horizontal = layout.axis === 'row'
  return (
    <div className={'editor-split ' + layout.axis}>
      <div style={{ flex: layout.ratio }}>
        <EditorArea {...props} layout={layout.first} />
      </div>
      <div
        role="separator"
        aria-label={tr('split.resize')}
        aria-orientation={horizontal ? 'vertical' : 'horizontal'}
        className="split-handle"
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
          const rect = e.currentTarget.parentElement!.getBoundingClientRect()
          const v = horizontal ? (e.clientX - rect.x) / rect.width : (e.clientY - rect.y) / rect.height
          layout.ratio = Math.max(0.12, Math.min(0.88, v))
          wb.notify()
        }}
        onDoubleClick={() => {
          layout.ratio = 0.5
          wb.notify()
        }}
      />
      <div style={{ flex: 1 - layout.ratio }}>
        <EditorArea {...props} layout={layout.second} />
      </div>
    </div>
  )
}
