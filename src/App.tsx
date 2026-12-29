import { LanguageStatus } from './components/LanguageTools'
import { goActions } from './workspace/goActions'
import { ToolWindows } from './components/MavenPanel'
import { tr, locale, setLocale, resolveLocale } from './i18n'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  Play,
  Pencil,
  Bookmark,
  BookmarkMinus,
  BookmarkPlus,
  ArrowDown,
  ArrowUp,
  ArrowLeft,
  ArrowRight,
  Scissors,
  TextAlignStart,
  FolderTree,
  Columns2,
  Rows2,
  PanelsTopLeft,
  XCircle,
  ArrowRightToLine,
  Copy,
  Undo2,
  Redo2,
  ArrowRightLeft,
  MapPin,
  FileCode2,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleX,
  File,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  ListTree,
  PanelBottom,
  PanelLeft,
  Search,
  Settings as Gear,
  TriangleAlert,
  X,
} from 'lucide-react'
import { formatDocument, formatter } from './language/format'
import { absolutePath, copyText, copyLocation } from './workspace/copy'
import { EditorArea } from './components/EditorArea'
import type { Pane } from './workspace/layout'
import { appearance, baseTheme, fontSize, readSettings, type Settings } from './editor/settings'
import { enabledPlugin } from './language/plugins'
import { acceptCompletion, startCompletion } from '@codemirror/autocomplete'
import { toggleComment } from '@codemirror/commands'
import { openSearchPanel } from '@codemirror/search'
import { useShortcuts } from './input/useShortcuts'
import { commands, hint, type Action, type Keymap } from './input/keymap'
import { Workbench, dirty, encode, lineInfo, type Buffer, type Panel } from './workspace/workbench'
import { desktop, mac, chooseStorage, download, type OpenSource } from './workspace/storage'
import { fileName, parent } from './language/model'
import { FileIcon, Tool } from './components/Icons'
import { NavigationPopup } from './components/NavigationPopup'
import { Sidebar, ResultRow } from './components/Sidebar'
import { Finder, Modal, NewItem, BookmarkPicker, BookmarkNumbers } from './components/Dialogs'
import { PythonOutput, PythonRename } from './components/Python'
import { isPython } from './workspace/python'
import { Preferences } from './components/Preferences'

const ExternalReview = lazy(() => import('./components/ExternalReview'))
const GitPanel = lazy(() => import('./components/GitPanel'))
const initialSettings = readSettings()
setLocale(resolveLocale(initialSettings.language))
async function syncLanguage() {
  if (desktop) await invoke('set_language', { locale: locale() })
}
// Resolve the desktop project before making the editable tabs available.
async function startWorkbench() {
  const { autoSave, disabledPlugins } = initialSettings
  await syncLanguage().catch(() => console.warn(tr('settings.languageFailed')))
  try {
    const project = desktop ? await chooseStorage('startup') : undefined
    return new Workbench(autoSave, disabledPlugins, project ?? undefined)
  } catch (error) {
    const fallback = new Workbench(autoSave, disabledPlugins)
    fallback.alert(error)
    return fallback
  }
}
const wb = await startWorkbench()
wb.trackCaret = initialSettings.trackCaret
type Popup = 'entry' | 'project' | 'gutter' | 'new' | 'code' | 'tab'
type Dialog =
  | 'services'
  | 'python'
  | 'rename'
  | 'goRun'
  | 'go'
  | 'font'
  | 'git'
  | 'external'
  | 'settings'
  | 'finder'
  | 'bookmarkList'
  | { folder: boolean; path: string }
type Confirmation = { buffers: Buffer[]; proceed: () => void }
const activities = [
  ['project', Folder, 'panel.project'],
  ['search', Search, 'panel.search'],
  ['structure', ListTree, 'panel.structure'],
  ['bookmarks', Bookmark, 'panel.bookmarks'],
] as const

function Results() {
  const { results, issues, active: b, matches } = wb
  if (!results) return null
  if (results === 'python') return wb.python ? <PythonOutput wb={wb} py={wb.python} /> : null
  const other = wb.go?.problems.filter((p) => p.path !== b?.path) ?? []
  const title =
    results === 'issues'
      ? tr('panel.problems')
      : results === 'definitions'
        ? tr('nav.definitions')
        : results === 'related'
          ? tr('nav.related')
          : tr('nav.references')
  return (
    <section className="results">
      <div className="results-heading">
        <strong>{title}</strong>
        <span>{results === 'issues' ? issues.length + other.length : matches.length}</span>
        <small>{results === 'issues' && b ? fileName(b.path) : wb.matchName}</small>
        <div className="spacer" />
        <Tool icon={X} label={tr('panel.close')} onClick={() => wb.showResults(null)} />
      </div>
      <div className="scroll">
        {results === 'issues' ? (
          <>
            {b &&
              issues.map((issue, i) => (
                <button
                  key={i}
                  className="issue"
                  data-severity={issue.severity}
                  onClick={() => void wb.open(b.path, { ...issue, path: b.path })}
                >
                  {issue.severity === 'warning' ? (
                    <TriangleAlert size={15} role="img" aria-label={tr('problems.warning')} />
                  ) : (
                    <CircleX size={15} role="img" aria-label={tr('problems.error')} />
                  )}
                  <span className="truncate">{issue.message}</span>
                  <small>{tr('status.line', { line: lineInfo(b.text, issue.from).number })}</small>
                </button>
              ))}
            {other.map((problem, i) => (
              <button
                key={problem.path + i}
                className="issue"
                title={problem.path}
                onClick={() => void wb.go?.goTo(problem).catch((e) => wb.alert(e))}
              >
                <CircleX size={15} role="img" aria-label={tr('problems.error')} />
                <span className="truncate">{problem.message}</span>
                <small>
                  {problem.path}:{problem.line}:{problem.column}
                </small>
              </button>
            ))}
            {((!issues.length && !other.length) || wb.check !== 'ready') && (
              <div className="side-note">
                {wb.check === 'ready' && <CircleCheck size={15} />} {wb.checkLabel}
              </div>
            )}
          </>
        ) : wb.resultsStale ? (
          <div className="side-note">{tr('external.stale')}</div>
        ) : (
          matches.map((hit, i) => <ResultRow wb={wb} key={i} hit={hit} />)
        )}
      </div>
    </section>
  )
}
function Empty({
  choose,
  create,
  find,
  keymap,
}: {
  keymap: Keymap
  choose: () => void
  create: () => void
  find: () => void
}) {
  return (
    <div className="empty">
      <img src="/feather.svg" width={55} alt="" />
      <button onClick={choose}>
        <FolderOpen size={17} />
        {tr('file.openProject')}
        <kbd>{hint(keymap, 'open')}</kbd>
      </button>
      {!wb.project.single && (
        <button onClick={create}>
          <FilePlus2 size={17} />
          {tr('file.new')}
          <kbd>{hint(keymap, 'new')}</kbd>
        </button>
      )}
      <button onClick={find}>
        <Search size={17} />
        {tr('file.find')}
        <kbd>{hint(keymap, 'finder')}</kbd>
      </button>
    </div>
  )
}
function Status({
  settings,
  configure,
  tools,
}: {
  settings: Settings
  configure: (python?: boolean) => void
  tools: () => void
}) {
  const b = wb.active
  return (
    <footer className="status">
      <button
        onClick={() => wb.showResults(wb.results === 'issues' ? null : 'issues')}
        title={tr('problems.current')}
      >
        <CircleX size={14} />
        {wb.issues.filter((i) => i.severity === 'error').length +
          (wb.go?.problems.filter((p) => p.path !== b?.path).length ?? 0)}
        <TriangleAlert size={14} />
        {wb.issues.filter((i) => i.severity === 'warning').length}
      </button>
      {wb.git.available && wb.git.mode !== 'off' && (
        <span title={tr('git.auto')}>
          <GitBranch size={14} />
          {wb.git.hasPending
            ? tr('git.waiting')
            : wb.git.mode === 'stage'
              ? tr('git.autoStage')
              : tr('git.autoCommit')}
        </span>
      )}
      {wb.indexing ? (
        <span>{tr('status.indexing')}</span>
      ) : wb.indexLimited ? (
        <span title={tr('status.limitedHint')}>{tr('status.limited')}</span>
      ) : null}
      {!!wb.maven?.poms.length && !wb.maven.trusted && !wb.maven.open && (
        <button
          className="maven-notice"
          onClick={() => {
            wb.go?.setOpen(false)
            wb.maven?.setOpen(true)
          }}
        >
          {tr('maven.detected')}
        </button>
      )}
      {b && (
        <span className="save-status" title={b.saveError}>
          {b.library ? (
            b.path.startsWith('decompiled:/') ? (
              tr('libraries.decompiled')
            ) : b.path.startsWith('api:/') ? (
              tr('status.class')
            ) : (
              tr('status.library')
            )
          ) : wb.isSaving(b) ? (
            tr('status.saving')
          ) : b.saveError ? (
            <button className="error" onClick={() => void wb.save(b)}>
              <CircleAlert size={14} />
              {tr('status.retry')}
            </button>
          ) : dirty(b) ? (
            <>
              <i className="dot" />
              {wb.canAutoSave && !b.manualSave ? tr('status.pending') : tr('status.unsaved')}
            </>
          ) : (
            <>
              <CircleCheck size={14} />
              {tr('status.saved')}
            </>
          )}
        </span>
      )}
      <div className="spacer" />
      {b && (
        <>
          <LanguageStatus wb={wb} settings={tools} />
          <span>{tr('status.position', { line: wb.cursor.line, column: wb.cursor.col })}</span>
          {isPython(b.path) && wb.python && (
            <button
              onClick={() => configure(true)}
              title={
                wb.python.error ||
                (wb.python.missing
                  ? tr('py.missing')
                  : (wb.python.runtime?.interpreter ?? tr('py.settings')))
              }
            >
              {(wb.python.missing || wb.python.error) && <TriangleAlert size={14} />}
              {wb.python.label}
            </button>
          )}
          <button onClick={() => configure(isPython(b.path) && !!wb.python)}>
            {tr('status.spaces')} {wb.indent(b.path, settings)}
          </button>
          <span>UTF-8{b.original.startsWith('\uFEFF') ? ' BOM' : ''}</span>
          <span>{b.original.includes('\r\n') ? 'CRLF' : 'LF'}</span>
          <span className="status-language">
            <FileIcon path={b.path} />
            {enabledPlugin(b.path, settings.disabledPlugins)?.id ?? tr('language.text')}
          </span>
        </>
      )}
    </footer>
  )
}

export default function App() {
  useSyncExternalStore(wb.subscribe, wb.snapshot)
  const [settings, setSettings] = useState(initialSettings)
  const [zoomNotice, setZoomNotice] = useState<{ pane: Pane; tab?: Buffer } | null>(null)
  const [holdZoom, setHoldZoom] = useState(false)
  const [popup, setPopup] = useState<{
    name: Popup
    x: number
    y: number
    path: string
    pos?: number
    group?: Pane
    tab?: Buffer
  } | null>(null)
  const [renameAt, setRenameAt] = useState(0)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [confirm, setConfirm] = useState<Confirmation | null>(null)
  const [query, setQuery] = useState('')
  const [width, setWidth] = useState(254)
  const [dragging, setDragging] = useState(false)
  const [full, setFull] = useState(false)
  const [macFrame, setMacFrame] = useState<CSSProperties>()
  useEffect(() => {
    if (!desktop || !mac || full) return
    let live = true
    let timer = 0
    function align() {
      window.clearTimeout(timer)
      timer = window.setTimeout(async () => {
        const frame = await invoke<[number, number] | null>('titlebar_metrics').catch(() => null)
        if (!live || !Array.isArray(frame)) return
        const [center, right] = frame
        if (center >= 16 && center <= 32 && right > 40 && right < 130) {
          setMacFrame({ height: Math.round(center * 2), paddingLeft: Math.round(right + 14) })
        }
      }, 100)
    }
    align()
    window.addEventListener('resize', align)
    window.addEventListener('focus', align)
    return () => {
      live = false
      window.clearTimeout(timer)
      window.removeEventListener('resize', align)
      window.removeEventListener('focus', align)
    }
  }, [full, wb.active?.path])
  const b = wb.active
  const compact = desktop && mac && !full
  const shortcut = (action: Action) => hint(settings.keymap, action)
  const latest = useRef(settings)
  useEffect(() => {
    if (!zoomNotice) return
    if (dialog || popup || confirm || !b || zoomNotice.tab !== zoomNotice.pane.active) {
      setZoomNotice(null)
      setHoldZoom(false)
      return
    }
    if (holdZoom) return
    const timer = window.setTimeout(() => setZoomNotice(null), 3500)
    return () => window.clearTimeout(timer)
  }, [zoomNotice, holdZoom, dialog, popup, confirm, b, zoomNotice?.pane.active])
  const change = (patch: Partial<Settings>) => {
    const next = { ...latest.current, ...patch }
    const language = resolveLocale(next.language)
    if (language !== locale()) {
      setLocale(language)
      void syncLanguage()
        .catch(() => wb.alert(tr('settings.languageFailed')))
        .finally(() => wb.inspect(0))
    }
    latest.current = next
    wb.trackCaret = next.trackCaret
    if (patch.disabledPlugins) wb.setPlugins(patch.disabledPlugins)
    if (patch.autoSave !== undefined) wb.setAutoSave(patch.autoSave)
    setSettings(next)
    localStorage.setItem('feather.prefs', JSON.stringify(next))
  }
  useEffect(() => {
    function onLanguageChange() {
      if (latest.current.language === 'system') change({})
    }
    window.addEventListener('languagechange', onLanguageChange)
    return () => window.removeEventListener('languagechange', onLanguageChange)
  }, [])
  function dismiss() {
    setPopup(null)
    setDialog(null)
    setConfirm(null)
    wb.editor?.focus()
  }
  const openPopup = useCallback((name: Popup, e: React.MouseEvent, path = '') => {
    const rect = e.currentTarget.getBoundingClientRect(),
      ctx = e.type === 'contextmenu'
    const x = ctx ? e.clientX : rect.left
    const y = ctx ? e.clientY : rect.bottom + 6
    setPopup({
      name,
      x: Math.min(window.innerWidth - 226, Math.max(6, x)),
      y: Math.min(window.innerHeight - 210, y),
      path,
    })
  }, [])
  const projectMenu = useCallback(
    (e: React.MouseEvent, path: string) => {
      openPopup(e.type === 'contextmenu' ? 'entry' : 'new', e, path)
    },
    [openPopup],
  )
  const protect = useCallback(async (proceed: () => void, buffers: Buffer[] = wb.tabs) => {
    if (buffers.some((b) => wb.needsSave(b))) await wb.flushAutoSave(buffers)
    const unsaved = buffers.filter(dirty)
    if (!unsaved.length) proceed()
    else setConfirm({ buffers: unsaved, proceed })
  }, [])
  function choose(source: OpenSource = 'project') {
    if (wb.busy) return
    protect(async () => {
      if (wb.busy) return
      // The picker and directory scan can outlive the save prompt. Keep the
      // outgoing workspace unchanged until the new one is ready or cancelled.
      wb.busy = true
      wb.notify()
      try {
        await wb.git.flush()
        const project = await chooseStorage(source)
        if (project) {
          await wb.load(project)
          setQuery('')
          if (project.mode === 'import') wb.alert(tr('project.copy'))
        }
      } catch (e) {
        wb.alert(e)
      } finally {
        wb.busy = false
        wb.notify()
        requestAnimationFrame(() => wb.editor?.focus())
      }
    })
  }
  function closeTabs(group: Pane, tabs: Buffer[]) {
    const closing = [...tabs]
    void protect(() => wb.closeTabs(group, closing), wb.closing(group, closing))
  }
  function newFile(path = '', folder = false) {
    if (!wb.project.single) setDialog({ path, folder })
    else wb.alert(tr('project.required'))
  }
  function openSearch() {
    const s = wb.editor?.state
    if (s && !s.selection.main.empty) setQuery(s.sliceDoc(s.selection.main.from, s.selection.main.to))
    if (wb.panel === 'search') {
      document.querySelector<HTMLInputElement>('.side-input input')?.select()
    } else {
      wb.panel = 'search'
      wb.notify()
    }
  }
  function traverse(key: Panel) {
    if (key === 'search' && wb.panel !== key) openSearch()
    else wb.toggle(key)
  }
  useEffect(() => {
    const title = (b ? fileName(b.path) + ' — ' : '') + wb.project.name + ' — Feather'
    document.title = title
    if (desktop) void getCurrentWindow().setTitle(title)
  }, [b, b?.path, wb.project.name])
  function run(action: Action, pos?: number, pane = wb.current) {
    const view = wb.editor
    if (action === 'accept') return !!view?.hasFocus && acceptCompletion(view)
    if (action === 'complete') return !!view && !!b && wb.pluginEnabled(b.path) && startCompletion(view)
    if (action === 'comment') return !!view && toggleComment(view)
    if (action === 'find') return !!view && openSearchPanel(view)
    if (action === 'back' || action === 'forward') {
      if (document.activeElement instanceof HTMLInputElement) return false
      wb.back(action === 'forward')
      return true
    }
    wb.dismissCandidates()
    setPopup(null)
    const command = commands[action]
    if ('digit' in command) {
      wb.jumpBookmark(command.digit)
      return true
    }
    switch (action) {
      case 'open':
        choose()
        break
      case 'file':
        choose('file')
        break
      case 'new':
        newFile()
        break
      case 'save':
        void wb.save()
        break
      case 'save-all':
        void wb.saveAll()
        break
      case 'close':
      case 'closeAll':
      case 'closeRight':
      case 'closeOthers': {
        const g = wb.current
        if (b)
          closeTabs(
            g,
            action === 'close'
              ? [b]
              : action === 'closeAll'
                ? g.tabs
                : action === 'closeRight'
                  ? g.tabs.slice(g.tabs.indexOf(b) + 1)
                  : g.tabs.filter((t) => t !== b),
          )
        break
      }
      case 'splitRight':
      case 'splitDown':
        if (b)
          wb.moveTab(wb.current, b, wb.current, action === 'splitRight' ? 'right' : 'bottom', 0, true)
        break
      case 'mergePanes':
        wb.mergePanes()
        break
      case 'lastEdit':
        wb.lastEdit()
        break
      case 'export':
        if (b) void download(b.path, encode(b)).catch((e) => wb.alert(e))
        break
      case 'wrap':
        change({ wrap: !settings.wrap })
        break
      case 'related':
        if (view)
          void wb.related(
            pos ?? view.state.selection.main.head,
            settings.relatedScope,
            settings.previewRelated,
          )
        break
      case 'format':
        void formatDocument(wb)
        break
      case 'copyAbsolute':
      case 'copyReference':
        void copyLocation(wb, action, pos)
        break
      case 'definition':
      case 'references':
        if (view) void wb.navigate(pos ?? view.state.selection.main.head, action === 'references')
        break
      case 'git':
      case 'finder':
      case 'bookmarkList':
      case 'settings':
        setDialog(action)
        break
      case 'bookmark':
        wb.bookmark(pos)
        break
      case 'nextBookmark':
        wb.stepBookmark(1)
        break
      case 'prevBookmark':
        wb.stepBookmark(-1)
        break
      case 'project':
      case 'bookmarks':
      case 'structure':
        traverse(action)
        break
      case 'search':
        openSearch()
        break
      case 'larger':
      case 'smaller': {
        const { font, zoomFont } = latest.current
        const size = fontSize((zoomFont ?? font) + (action === 'larger' ? 1 : -1))
        change({ zoomFont: size === font ? undefined : size })
        setZoomNotice({ pane, tab: pane.active })
        break
      }
      case 'resetSize':
        change({ zoomFont: undefined })
        setZoomNotice(null)
        setHoldZoom(false)
        break
    }
    return true
  }
  const nativeAction = useEffectEvent((action: string) => {
    if (dialog || confirm || wb.busy) return
    if (action === 'drop') choose(action)
    else if (Object.hasOwn(commands, action)) run(action as Action)
  })
  useEffect(() => {
    const flush = () => void wb.flushAutoSave()
    const checkPython = () => {
      void wb.checkDisk()
      if (wb.python?.runtime || wb.python?.projectVenv) void wb.python.discover()
    }
    window.addEventListener('focus', checkPython)
    const onVisibility = () => {
      if (document.hidden) flush()
    }
    window.addEventListener('blur', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('blur', flush)
      window.removeEventListener('focus', checkPython)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])
  useEffect(() => {
    function warn(e: BeforeUnloadEvent) {
      if (wb.tabs.some((b) => wb.needsSave(b))) {
        void wb.flushAutoSave()
        e.preventDefault()
        e.returnValue = true
      }
    }
    if (!desktop) {
      window.addEventListener('beforeunload', warn)
      return () => window.removeEventListener('beforeunload', warn)
    }
    const win = getCurrentWindow()
    const update = () => void win.isFullscreen().then(setFull)
    update()
    const resize = win.onResized(update)
    const actions = listen<string>('feather-action', (e) => nativeAction(e.payload))
    const stop = win.onCloseRequested((e) => {
      if (wb.git.dirty || wb.git.busy) {
        e.preventDefault()
        wb.alert(tr('git.busy'))
        return
      }
      if (wb.git.hasPending || wb.tabs.some((b) => wb.needsSave(b))) {
        e.preventDefault()
        void protect(async () => {
          await wb.git.flush()
          await win.destroy()
        })
      }
    })
    return () => {
      void actions.then((fn) => fn())
      void stop.then((fn) => fn())
      void resize.then((fn) => fn())
    }
  }, [protect])
  const pending = useShortcuts({
    wb,
    keymap: settings.keymap,
    wheelZoom: settings.wheelZoom,
    run,
    blocked: !!(wb.busy || confirm || dialog || popup || wb.candidates),
    escape() {
      if (document.querySelector('.binding-editor, .prefs [role="combobox"][aria-expanded="true"]'))
        return false
      const choosing = !!wb.candidates
      wb.dismissCandidates()
      if (choosing) {
        wb.editor?.focus()
        return true
      }
      if (dialog === 'git' && wb.git.dismiss) {
        wb.git.dismiss()
        return true
      }
      if (confirm || dialog || popup) {
        dismiss()
        return true
      }
      if (zoomNotice && !document.querySelector('.cm-tooltip-autocomplete,.cm-search')) {
        setZoomNotice(null)
        setHoldZoom(false)
        return true
      }
      if (wb.results && !document.querySelector('.cm-tooltip-autocomplete,.cm-search')) {
        wb.showResults(null)
        return true
      }
      return false
    },
  })
  function menuItem(
    icon: ReactNode,
    title: string,
    click: () => void,
    hint?: string,
    disabled = false,
    disabledTitle?: string,
  ) {
    return (
      <button
        className="menu-item"
        aria-label={title}
        title={disabled ? disabledTitle : undefined}
        disabled={disabled}
        onClick={() => {
          setPopup(null)
          click()
        }}
      >
        {icon}
        {title}
        <div className="spacer" />
        {hint && <kbd>{hint}</kbd>}
      </button>
    )
  }
  function locationActions(pos?: number) {
    return menuItem(
      <MapPin />,
      wb.project.root && !b?.library ? tr('copy.absoluteLocation') : tr('copy.relativeLocation'),
      () => run('copyAbsolute', pos),
      shortcut('copyAbsolute'),
    )
  }
  function goMenu(path: string, origin: 'entry' | 'code') {
    const actions = goActions(wb, path, origin)
    return actions.length ? (
      <>
        <hr />
        {actions.map(({ label, run, icon: Icon, disabled }) => (
          <div key={label} style={{ display: 'contents' }}>
            {menuItem(<Icon />, label, run, undefined, disabled)}
          </div>
        ))}
      </>
    ) : null
  }
  function pathActions(path: string, library = false) {
    const root = wb.project.root
    return (
      <>
        {menuItem(<Copy />, tr('copy.name'), () => void copyText(wb, fileName(path) || wb.project.name))}
        {!library &&
          menuItem(<FolderTree />, tr('copy.relativePath'), () => void copyText(wb, path || '.'))}
        {menuItem(
          <MapPin />,
          tr('copy.absolutePath'),
          () => {
            if (root) void copyText(wb, absolutePath(root, path))
          },
          undefined,
          !root || library,
          tr('copy.desktop'),
        )}
      </>
    )
  }
  function tabMenu(group: Pane, t: Buffer) {
    const right = group.tabs.slice(group.tabs.indexOf(t) + 1)
    const others = group.tabs.filter((b) => b !== t)
    return (
      <>
        <small className="truncate">{fileName(t.path)}</small>
        {menuItem(<X />, tr('tab.close'), () => closeTabs(group, [t]), shortcut('close'))}
        {menuItem(
          <PanelsTopLeft />,
          tr('tab.closeOthers'),
          () => closeTabs(group, others),
          shortcut('closeOthers'),
          !others.length,
        )}
        {menuItem(
          <ArrowRightToLine />,
          tr('tab.closeRight'),
          () => closeTabs(group, right),
          shortcut('closeRight'),
          !right.length,
        )}
        {menuItem(
          <XCircle />,
          tr('tab.closeAll'),
          () => closeTabs(group, group.tabs),
          shortcut('closeAll'),
        )}
        <hr />
        {menuItem(
          <Columns2 />,
          tr('split.right'),
          () => wb.moveTab(group, t, group, 'right', 0, true),
          shortcut('splitRight'),
        )}
        {menuItem(
          <Rows2 />,
          tr('split.down'),
          () => wb.moveTab(group, t, group, 'bottom', 0, true),
          shortcut('splitDown'),
        )}
        {wb.panes.length > 1 &&
          menuItem(<PanelsTopLeft />, tr('split.merge'), () => wb.mergePanes(), shortcut('mergePanes'))}
        <hr />
        {pathActions(t.path, t.library)}
      </>
    )
  }
  const createAt =
    popup?.path && wb.project.entries.find((e) => e.path === popup.path)?.folder === false
      ? parent(popup.path)
      : (popup?.path ?? '')
  const marked =
    popup?.name === 'gutter' && wb.bookmarks.some((m) => m.path === b?.path && m.from === popup.pos)
  return (
    <div
      className={'app' + (dragging ? ' resizing' : '')}
      inert={wb.busy}
      aria-busy={wb.busy}
      data-theme={baseTheme(settings)}
      onPointerDownCapture={(e) => {
        if (!(e.target as Element).closest('.navigation-popup')) wb.dismissCandidates()
      }}
      style={
        {
          ...appearance(settings),
          '--indent': settings.indent + 'ch',
          '--side': width + 'px',
        } as CSSProperties
      }
    >
      <header
        className={'titlebar' + (compact ? ' mac' : '')}
        style={compact ? macFrame : undefined}
        data-tauri-drag-region
      >
        <div className="title-left" data-tauri-drag-region>
          <div className="brand" data-tauri-drag-region>
            <img src="/feather.svg" width={26} alt="Feather" />
          </div>
          <i className="divider" />
          <button
            className="project-button"
            title={tr('project.switch')}
            onClick={(e) => openPopup('project', e)}
          >
            <Folder size={17} />
            <span className="truncate">{wb.project.name}</span>
            <ChevronDown size={13} />
          </button>
          {wb.project.branch && (
            <button className="title-branch" title={tr('git.title')} onClick={() => setDialog('git')}>
              <GitBranch size={15} />
              <span className="truncate">{wb.project.branch}</span>
            </button>
          )}
        </div>
        <div className="quick" data-tauri-drag-region>
          {settings.navigationButtons && (
            <>
              <Tool
                icon={ArrowLeft}
                label={tr('nav.previousCursor') + '  ' + shortcut('back')}
                disabled={!wb.history.past.length}
                onClick={() => wb.back()}
              />
              <Tool
                icon={ArrowRight}
                label={tr('nav.forward') + '  ' + shortcut('forward')}
                disabled={!wb.history.future.length}
                onClick={() => wb.back(true)}
              />
            </>
          )}
          <button
            className="quick-search"
            onClick={() => setDialog('finder')}
            aria-label={tr('nav.quick')}
          >
            <Search size={15} />
            {tr('nav.search')}
            <div className="spacer" />
            <kbd>{shortcut('finder')}</kbd>
          </button>
        </div>
        <div className="title-right" data-tauri-drag-region>
          <Tool
            icon={PanelLeft}
            label={tr('panel.toggleSide')}
            onClick={() => wb.toggle(wb.panel ?? 'project')}
          />
          <Tool
            icon={PanelBottom}
            label={tr('panel.toggleBottom')}
            active={!!wb.results}
            onClick={() => wb.showResults(wb.results ? null : 'issues')}
          />
          <Tool icon={Gear} label={tr('settings.title')} onClick={() => setDialog('settings')} />
        </div>
      </header>
      <div className="workspace">
        <nav className="rail">
          {activities.map(([key, icon, label]) => (
            <Tool
              key={key}
              icon={icon}
              label={tr(label) + '  ' + shortcut(key)}
              active={wb.panel === key}
              onClick={() => traverse(key)}
              size={20}
            />
          ))}
          <Tool
            icon={GitBranch}
            label={tr('git.title') + '  ' + shortcut('git')}
            size={19}
            onClick={() => setDialog('git')}
          />
          <div className="spacer" />
          <Tool
            icon={CircleAlert}
            label={tr('panel.problems')}
            size={20}
            active={wb.results === 'issues'}
            onClick={() => wb.showResults(wb.results === 'issues' ? null : 'issues')}
          />
        </nav>
        <Sidebar
          keymap={settings.keymap}
          pickBookmark={() => setDialog('bookmarkList')}
          wb={wb}
          choose={() => choose()}
          openMenu={projectMenu}
          query={query}
          setQuery={setQuery}
        />
        {wb.panel && (
          <div
            className="resizer"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              setDragging(true)
            }}
            onPointerMove={(e) => {
              if (dragging) setWidth(Math.max(185, Math.min(window.innerWidth * 0.42, e.clientX - 49)))
            }}
            onLostPointerCapture={() => setDragging(false)}
            onDoubleClick={() => setWidth(254)}
          />
        )}
        <main>
          <EditorArea
            wb={wb}
            layout={wb.layout}
            zoomPane={zoomNotice?.pane}
            zoom={
              zoomNotice && (
                <div
                  className="zoom-notice"
                  role="status"
                  onMouseEnter={() => setHoldZoom(true)}
                  onMouseLeave={() => setHoldZoom(false)}
                  onFocus={() => setHoldZoom(true)}
                  onBlur={() => setHoldZoom(false)}
                >
                  <span>
                    {tr('font.sizeShort')} <strong>{settings.zoomFont ?? settings.font} px</strong>
                  </span>
                  <button
                    disabled={settings.zoomFont === undefined}
                    title={tr('font.resetAll') + '  ' + shortcut('resetSize')}
                    onClick={() => {
                      run('resetSize')
                      zoomNotice.pane.view?.focus()
                    }}
                  >
                    {tr('font.resetTo', { size: settings.font })}
                  </button>
                  <button
                    aria-label={tr('font.settings')}
                    title={tr('font.settings')}
                    onClick={() => setDialog('font')}
                  >
                    <Gear size={14} />
                  </button>
                </div>
              )
            }
            settings={settings}
            compare={() => setDialog('external')}
            close={closeTabs}
            menu={(name, x, y, tab, group, pos) =>
              setPopup({
                name,
                path: tab.path,
                tab,
                group,
                pos,
                x: Math.max(6, Math.min(window.innerWidth - 300, x)),
                y: Math.max(6, Math.min(window.innerHeight - (name === 'gutter' ? 272 : 392), y)),
              })
            }
            empty={
              <Empty
                keymap={settings.keymap}
                choose={() => choose()}
                create={() => newFile()}
                find={() => setDialog('finder')}
              />
            }
          />
          <Results />
        </main>
        <ToolWindows wb={wb} settings={(run) => setDialog(run ? 'goRun' : 'go')} />
      </div>
      {pending && (
        <div className="key-pending" role="status">
          {pending}　{tr('keymap.waiting')}
        </div>
      )}
      <Status
        settings={settings}
        tools={() => setDialog('services')}
        configure={(python) => setDialog(python ? 'python' : 'settings')}
      />
      {wb.candidates && <NavigationPopup wb={wb} list={wb.candidates} />}
      {popup && (
        <div
          className="menu-shade"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) dismiss()
          }}
        >
          <div
            className={['gutter', 'code', 'tab'].includes(popup.name) ? 'menu gutter-menu' : 'menu'}
            style={{ top: popup.y, left: popup.x, maxHeight: 'calc(100vh - 12px)', overflowY: 'auto' }}
            ref={(el) => {
              if (!el) return
              el.style.left =
                Math.max(6, Math.min(popup.x, window.innerWidth - el.offsetWidth - 6)) + 'px'
              el.style.top =
                Math.max(6, Math.min(popup.y, window.innerHeight - el.offsetHeight - 6)) + 'px'
            }}
            role="menu"
          >
            {popup.name === 'tab' && popup.group && popup.tab && tabMenu(popup.group, popup.tab)}
            {popup.name === 'code' && (
              <>
                {menuItem(
                  <Undo2 />,
                  tr('nav.previousCursor'),
                  () => run('back'),
                  shortcut('back'),
                  !wb.history.past.length,
                )}
                {menuItem(
                  <Redo2 />,
                  tr('nav.forward'),
                  () => run('forward'),
                  shortcut('forward'),
                  !wb.history.future.length,
                )}
                {menuItem(
                  <FileCode2 />,
                  tr('nav.definition'),
                  () => run('definition', popup.pos),
                  shortcut('definition'),
                )}
                {b &&
                  wb.services.supports(b.path, 'implementation') &&
                  menuItem(
                    <ArrowRightLeft />,
                    tr('go.implementation'),
                    () => void wb.navigate(popup.pos ?? 0, false, true),
                  )}
                {menuItem(
                  <ArrowRightLeft />,
                  tr('nav.goRelated'),
                  () => run('related', popup.pos),
                  shortcut('related'),
                )}
                {menuItem(
                  <Search />,
                  tr('nav.findReferences'),
                  () => run('references', popup.pos),
                  shortcut('references'),
                )}
                <hr />
                {menuItem(
                  <Copy />,
                  tr('copy.reference'),
                  () => run('copyReference', popup.pos),
                  shortcut('copyReference'),
                )}
                {enabledPlugin(popup.path, settings.disabledPlugins)?.id === 'Java' &&
                  menuItem(
                    <FileCode2 />,
                    tr('copy.signature'),
                    () => void copyLocation(wb, 'copySignature', popup.pos),
                  )}
                {locationActions(popup.pos)}
                <hr />
                {formatter(wb, b) &&
                  menuItem(
                    <TextAlignStart />,
                    tr('format.code'),
                    () => run('format'),
                    shortcut('format'),
                  )}
                {b && wb.python && isPython(b.path) && !b.library && (
                  <>
                    {menuItem(
                      <TextAlignStart />,
                      tr('py.organize'),
                      () => void wb.python?.format(b, true).catch((e) => wb.alert(e)),
                    )}
                    {menuItem(<Pencil />, tr('py.rename'), () => {
                      setRenameAt(popup.pos ?? 0)
                      setDialog('rename')
                    })}
                    {wb.issues
                      .filter(
                        (d) => d.fix && popup.pos != null && d.from <= popup.pos && d.to >= popup.pos,
                      )
                      .map((d, i) => (
                        <div key={i}>{menuItem(<Pencil />, d.fix!.label, () => wb.quickFix(b, d))}</div>
                      ))}
                    {menuItem(<Gear />, tr('py.settings'), () => setDialog('python'))}
                    {wb.python.native &&
                      (['file', 'pytest', 'unittest'] as const).map((a) => (
                        <div key={a}>
                          {menuItem(
                            <Play />,
                            tr(`py.run.${a}`),
                            () => (wb.python?.runtime ? void wb.python.run(a) : setDialog('python')),
                            undefined,
                            wb.python?.busy ||
                              wb.python?.status === 'running' ||
                              (a === 'file' && b.path.endsWith('.pyi')),
                          )}
                        </div>
                      ))}
                    {wb.python.status !== 'idle' &&
                      menuItem(<PanelBottom />, tr('py.output'), () => wb.showResults('python'))}
                    <hr />
                  </>
                )}
                {menuItem(
                  <Scissors />,
                  tr('edit.cut'),
                  () => {
                    wb.editor?.focus()
                    document.execCommand('cut')
                  },
                  mac ? '⌘X' : 'Ctrl+X',
                  wb.editor?.state.selection.main.empty,
                )}
                {menuItem(
                  <Copy />,
                  tr('edit.copy'),
                  () => {
                    wb.editor?.focus()
                    document.execCommand('copy')
                  },
                  mac ? '⌘C' : 'Ctrl+C',
                  wb.editor?.state.selection.main.empty,
                )}
                {menuItem(
                  <File />,
                  tr('edit.paste'),
                  async () => {
                    try {
                      const view = wb.editor,
                        text = await navigator.clipboard.readText()
                      if (view && wb.editor === view) {
                        view.dispatch(view.state.replaceSelection(text))
                        view.focus()
                      }
                    } catch (e) {
                      wb.alert(e)
                    }
                  },
                  mac ? '⌘V' : 'Ctrl+V',
                )}
              </>
            )}
            {popup.name === 'code' && b && goMenu(b.path, 'code')}
            {popup.name === 'project' && (
              <>
                {menuItem(
                  <FolderOpen />,
                  tr('file.openProjectDialog'),
                  () => choose(),
                  shortcut('open'),
                )}
                {menuItem(<File />, tr('file.openDialog'), () => choose('file'), shortcut('file'))}
              </>
            )}
            {(popup.name === 'new' || popup.name === 'entry') && (
              <>
                <small className="truncate">{popup.path || wb.project.name}</small>
                {!wb.project.single && (
                  <>
                    {menuItem(<FilePlus2 />, tr('file.new'), () => newFile(createAt), shortcut('new'))}
                    {menuItem(<FolderPlus />, tr('file.newFolder'), () => newFile(createAt, true))}
                    {popup.name === 'entry' && <hr />}
                  </>
                )}
                {popup.name === 'entry' && pathActions(popup.path)}
                {popup.name === 'entry' && goMenu(popup.path, 'entry')}
              </>
            )}
            {popup.name === 'gutter' && popup.pos !== undefined && wb.editor && (
              <>
                <small>
                  {tr('status.line', { line: wb.editor.state.doc.lineAt(popup.pos).number })}
                </small>
                {menuItem(
                  marked ? <BookmarkMinus /> : <BookmarkPlus />,
                  marked ? tr('bookmark.remove') : tr('bookmark.add'),
                  () => wb.bookmark(popup.pos),
                  shortcut('bookmark'),
                )}
                <BookmarkNumbers
                  wb={wb}
                  keymap={settings.keymap}
                  pos={popup.pos}
                  assign={(n) => {
                    setPopup(null)
                    wb.bookmark(popup.pos, n)
                  }}
                />
                <hr />
                {menuItem(
                  <Bookmark />,
                  tr('bookmark.quick'),
                  () => setDialog('bookmarkList'),
                  shortcut('bookmarkList'),
                )}
                {menuItem(
                  <ArrowUp />,
                  tr('bookmark.previous'),
                  () => wb.stepBookmark(-1),
                  shortcut('prevBookmark'),
                  !wb.bookmarks.length,
                )}
                {menuItem(
                  <ArrowDown />,
                  tr('bookmark.next'),
                  () => wb.stepBookmark(1),
                  shortcut('nextBookmark'),
                  !wb.bookmarks.length,
                )}
                <hr />
                {locationActions(popup.pos)}
              </>
            )}
          </div>
        </div>
      )}
      {dialog === 'external' && (
        <Suspense fallback={<div className="overlay" />}>
          <ExternalReview wb={wb} close={dismiss} />
        </Suspense>
      )}
      {dialog === 'git' && (
        <Suspense fallback={<div className="overlay" />}>
          <GitPanel
            wb={wb}
            close={dismiss}
            choose={() => {
              dismiss()
              choose()
            }}
          />
        </Suspense>
      )}
      {dialog === 'rename' && <PythonRename wb={wb} pos={renameAt} close={dismiss} />}
      {(dialog === 'services' ||
        dialog === 'python' ||
        dialog === 'settings' ||
        dialog === 'font' ||
        dialog === 'go' ||
        dialog === 'goRun') && (
        <Preferences
          wb={wb}
          initialPage={dialog === 'settings' ? 'general' : dialog}
          settings={settings}
          change={change}
          close={dismiss}
          onJdkChange={() => wb.jdkChanged()}
        />
      )}
      {dialog === 'finder' && <Finder wb={wb} close={dismiss} />}
      {dialog === 'bookmarkList' && <BookmarkPicker wb={wb} keymap={settings.keymap} close={dismiss} />}
      {dialog && typeof dialog === 'object' && <NewItem wb={wb} close={dismiss} {...dialog} />}
      {confirm && (
        <Modal title={tr('file.saveChanges')} close={dismiss}>
          <div className="confirmation">
            <p>
              {tr('file.unsaved', {
                files: new Intl.ListFormat(locale()).format(
                  confirm.buffers.map((b) => fileName(b.path)),
                ),
              })}
            </p>
            <footer>
              <button onClick={dismiss}>{tr('action.cancel')}</button>
              <button
                className="discard"
                onClick={() => {
                  setConfirm(null)
                  confirm.proceed()
                }}
              >
                {tr('action.discard')}
              </button>
              <button
                className="primary"
                onClick={async () => {
                  for (const t of confirm.buffers) if (!(await wb.save(t))) return
                  setConfirm(null)
                  confirm.proceed()
                }}
              >
                {tr('file.save')}
              </button>
            </footer>
          </div>
        </Modal>
      )}
      {wb.busy && <div className="toast">{tr('status.loading')}</div>}
      {!wb.busy && wb.message && (
        <button
          role="status"
          className="toast"
          onClick={() => {
            wb.message = ''
            wb.notify()
          }}
        >
          {wb.message}
          <X size={13} />
        </button>
      )}
    </div>
  )
}
