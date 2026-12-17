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
import { Preferences } from './components/Preferences'

const GitPanel = lazy(() => import('./components/GitPanel'))
const initialSettings = readSettings()
// Resolve the desktop project before making the editable tabs available.
async function startWorkbench() {
  const { autoSave, disabledPlugins } = initialSettings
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
type Dialog = 'font' | 'git' | 'settings' | 'finder' | 'bookmarkList' | { folder: boolean; path: string }
type Confirmation = { buffers: Buffer[]; proceed: () => void }
const activities = [
  ['project', Folder, '项目'],
  ['search', Search, '全局搜索'],
  ['structure', ListTree, '文件结构'],
  ['bookmarks', Bookmark, '书签'],
] as const

function Results() {
  const { results, issues, active: b, matches } = wb
  if (!results) return null
  const title =
    results === 'issues'
      ? '问题'
      : results === 'definitions'
        ? '多个定义'
        : results === 'related'
          ? '相关代码'
          : '引用'
  return (
    <section className="results">
      <div className="results-heading">
        <strong>{title}</strong>
        <span>{results === 'issues' ? issues.length : matches.length}</span>
        <small>{results === 'issues' && b ? fileName(b.path) : wb.matchName}</small>
        <div className="spacer" />
        <Tool icon={X} label="关闭面板" onClick={() => wb.showResults(null)} />
      </div>
      <div className="scroll">
        {results === 'issues' && b ? (
          issues.length ? (
            issues.map((issue, i) => (
              <button
                key={i}
                className="issue"
                onClick={() => void wb.open(b.path, { ...issue, path: b.path })}
              >
                <CircleX size={15} />
                <span className="truncate">{issue.message}</span>
                <small>第 {lineInfo(b.text, issue.from).number} 行</small>
              </button>
            ))
          ) : (
            <div className="side-note">
              <CircleCheck size={15} /> 当前文件没有已知问题
            </div>
          )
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
        打开项目<kbd>{hint(keymap, 'open')}</kbd>
      </button>
      {!wb.project.single && (
        <button onClick={create}>
          <FilePlus2 size={17} />
          新建文件<kbd>{hint(keymap, 'new')}</kbd>
        </button>
      )}
      <button onClick={find}>
        <Search size={17} />
        查找文件<kbd>{hint(keymap, 'finder')}</kbd>
      </button>
    </div>
  )
}
function Status({ settings, configure }: { settings: Settings; configure: () => void }) {
  const b = wb.active
  return (
    <footer className="status">
      <button
        onClick={() => wb.showResults(wb.results === 'issues' ? null : 'issues')}
        title="当前文件问题"
      >
        <CircleX size={14} />
        {wb.issues.filter((i) => i.severity === 'error').length}
        <TriangleAlert size={14} />
        {wb.issues.filter((i) => i.severity === 'warning').length}
      </button>
      {wb.git.available && wb.git.mode !== 'off' && (
        <span title="Git 自动操作">
          <GitBranch size={14} />
          {wb.git.hasPending ? '等待 Git…' : wb.git.mode === 'stage' ? '自动暂存' : '自动提交'}
        </span>
      )}
      {wb.indexing ? (
        <span>正在索引…</span>
      ) : wb.partial ? (
        <span title="项目较大，已限制后台索引范围">部分索引</span>
      ) : null}
      {b && (
        <span className="save-status" title={b.saveError}>
          {b.library ? (
            b.path.startsWith('api:/') ? (
              '只读 · 类声明'
            ) : (
              '只读 · 库源码'
            )
          ) : wb.isSaving(b) ? (
            '保存中…'
          ) : b.saveError ? (
            <button className="error" onClick={() => void wb.save(b)}>
              <CircleAlert size={14} />
              未保存 · 点击重试
            </button>
          ) : dirty(b) ? (
            <>
              <i className="dot" />
              {wb.canAutoSave ? '等待自动保存' : '未保存'}
            </>
          ) : (
            <>
              <CircleCheck size={14} />
              已保存
            </>
          )}
        </span>
      )}
      <div className="spacer" />
      {b && (
        <>
          <span>
            行 {wb.cursor.line}，列 {wb.cursor.col}
          </span>
          <button onClick={configure}>空格 {settings.indent}</button>
          <span>UTF-8{b.original.startsWith('\uFEFF') ? ' BOM' : ''}</span>
          <span>{b.original.includes('\r\n') ? 'CRLF' : 'LF'}</span>
          <span className="status-language">
            <FileIcon path={b.path} />
            {enabledPlugin(b.path, settings.disabledPlugins)?.id ?? '纯文本'}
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
    latest.current = next
    wb.trackCaret = next.trackCaret
    if (patch.disabledPlugins) wb.setPlugins(patch.disabledPlugins)
    if (patch.autoSave !== undefined) wb.setAutoSave(patch.autoSave)
    setSettings(next)
    localStorage.setItem('feather.prefs', JSON.stringify(next))
  }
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
      try {
        await wb.git.flush()
        wb.busy = true
        const project = await chooseStorage(source)
        if (project) {
          await wb.load(project)
          setQuery('')
          if (project.mode === 'import') wb.alert('此浏览器以副本打开，保存时将下载文件。')
        }
      } catch (e) {
        wb.alert(e)
      } finally {
        wb.busy = false
      }
    })
  }
  function closeTabs(group: Pane, tabs: Buffer[]) {
    const closing = [...tabs]
    void protect(() => wb.closeTabs(group, closing), wb.closing(group, closing))
  }
  function newFile(path = '', folder = false) {
    if (!wb.project.single) setDialog({ path, folder })
    else wb.alert('请先打开一个项目文件夹')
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
  }, [b, wb.project.name])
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
    if (dialog || confirm) return
    if (action === 'drop') choose(action)
    else if (Object.hasOwn(commands, action)) run(action as Action)
  })
  useEffect(() => {
    const flush = () => void wb.flushAutoSave()
    const onVisibility = () => {
      if (document.hidden) flush()
    }
    window.addEventListener('blur', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('blur', flush)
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
        wb.alert('请先完成或关闭 Git 操作')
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
    blocked: !!(confirm || dialog || popup || wb.candidates),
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
  function menuItem(icon: ReactNode, title: string, click: () => void, hint?: string, disabled = false) {
    return (
      <button
        className="menu-item"
        aria-label={title}
        title={disabled && title.startsWith('复制绝对') ? '仅适用于桌面端打开的本地文件' : undefined}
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
      wb.project.root && !b?.library ? '复制绝对位置' : '复制相对位置',
      () => run('copyAbsolute', pos),
      shortcut('copyAbsolute'),
    )
  }
  function pathActions(path: string, library = false) {
    const root = wb.project.root
    return (
      <>
        {menuItem(<Copy />, '复制名称', () => void copyText(wb, fileName(path) || wb.project.name))}
        {!library && menuItem(<FolderTree />, '复制相对路径', () => void copyText(wb, path || '.'))}
        {menuItem(
          <MapPin />,
          '复制绝对路径',
          () => {
            if (root) void copyText(wb, absolutePath(root, path))
          },
          undefined,
          !root || library,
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
        {menuItem(<X />, '关闭标签页', () => closeTabs(group, [t]), shortcut('close'))}
        {menuItem(
          <PanelsTopLeft />,
          '关闭其他标签',
          () => closeTabs(group, others),
          shortcut('closeOthers'),
          !others.length,
        )}
        {menuItem(
          <ArrowRightToLine />,
          '关闭右侧所有标签',
          () => closeTabs(group, right),
          shortcut('closeRight'),
          !right.length,
        )}
        {menuItem(<XCircle />, '关闭所有标签', () => closeTabs(group, group.tabs), shortcut('closeAll'))}
        <hr />
        {menuItem(
          <Columns2 />,
          '向右拆分',
          () => wb.moveTab(group, t, group, 'right', 0, true),
          shortcut('splitRight'),
        )}
        {menuItem(
          <Rows2 />,
          '向下拆分',
          () => wb.moveTab(group, t, group, 'bottom', 0, true),
          shortcut('splitDown'),
        )}
        {wb.panes.length > 1 &&
          menuItem(<PanelsTopLeft />, '合并所有编辑区', () => wb.mergePanes(), shortcut('mergePanes'))}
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
          <button className="project-button" title="切换项目" onClick={(e) => openPopup('project', e)}>
            <Folder size={17} />
            <span className="truncate">{wb.project.name}</span>
            <ChevronDown size={13} />
          </button>
          {wb.project.branch && (
            <button className="title-branch" title="Git 更改与提交" onClick={() => setDialog('git')}>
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
                label={'返回上一光标位置  ' + shortcut('back')}
                disabled={!wb.history.past.length}
                onClick={() => wb.back()}
              />
              <Tool
                icon={ArrowRight}
                label={'前进  ' + shortcut('forward')}
                disabled={!wb.history.future.length}
                onClick={() => wb.back(true)}
              />
            </>
          )}
          <button className="quick-search" onClick={() => setDialog('finder')} aria-label="快速查找">
            <Search size={15} />
            搜索文件或符号
            <div className="spacer" />
            <kbd>{shortcut('finder')}</kbd>
          </button>
        </div>
        <div className="title-right" data-tauri-drag-region>
          <Tool icon={PanelLeft} label="切换侧栏" onClick={() => wb.toggle(wb.panel ?? 'project')} />
          <Tool
            icon={PanelBottom}
            label="切换底部面板"
            active={!!wb.results}
            onClick={() => wb.showResults(wb.results ? null : 'issues')}
          />
          <Tool icon={Gear} label="编辑器设置" onClick={() => setDialog('settings')} />
        </div>
      </header>
      <div className="workspace">
        <nav className="rail">
          {activities.map(([key, icon, label]) => (
            <Tool
              key={key}
              icon={icon}
              label={label + '  ' + shortcut(key)}
              active={wb.panel === key}
              onClick={() => traverse(key)}
              size={20}
            />
          ))}
          <Tool
            icon={GitBranch}
            label={'Git 更改与提交  ' + shortcut('git')}
            size={19}
            onClick={() => setDialog('git')}
          />
          <div className="spacer" />
          <Tool
            icon={CircleAlert}
            label="问题"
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
                    字号 <strong>{settings.zoomFont ?? settings.font} px</strong>
                  </span>
                  <button
                    disabled={settings.zoomFont === undefined}
                    title={'恢复所有编辑器的字号  ' + shortcut('resetSize')}
                    onClick={() => {
                      run('resetSize')
                      zoomNotice.pane.view?.focus()
                    }}
                  >
                    恢复到 {settings.font} px
                  </button>
                  <button aria-label="字体设置" title="字体设置" onClick={() => setDialog('font')}>
                    <Gear size={14} />
                  </button>
                </div>
              )
            }
            settings={settings}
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
      </div>
      {pending && (
        <div className="key-pending" role="status">
          {pending}　等待第二组合…
        </div>
      )}
      <Status settings={settings} configure={() => setDialog('settings')} />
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
            style={{ top: popup.y, left: popup.x }}
            ref={(el) => {
              if (el)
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
                  '返回上一光标位置',
                  () => run('back'),
                  shortcut('back'),
                  !wb.history.past.length,
                )}
                {menuItem(
                  <Redo2 />,
                  '前进',
                  () => run('forward'),
                  shortcut('forward'),
                  !wb.history.future.length,
                )}
                {menuItem(
                  <FileCode2 />,
                  '跳转到定义',
                  () => run('definition', popup.pos),
                  shortcut('definition'),
                )}
                {menuItem(
                  <ArrowRightLeft />,
                  '跳转到相关代码',
                  () => run('related', popup.pos),
                  shortcut('related'),
                )}
                {menuItem(
                  <Search />,
                  '查找引用',
                  () => run('references', popup.pos),
                  shortcut('references'),
                )}
                <hr />
                {menuItem(
                  <Copy />,
                  '复制引用',
                  () => run('copyReference', popup.pos),
                  shortcut('copyReference'),
                )}
                {enabledPlugin(popup.path, settings.disabledPlugins)?.id === 'Java' &&
                  menuItem(
                    <FileCode2 />,
                    '复制方法签名',
                    () => void copyLocation(wb, 'copySignature', popup.pos),
                  )}
                {locationActions(popup.pos)}
                <hr />
                {formatter(wb, b) &&
                  menuItem(<TextAlignStart />, '格式化代码', () => run('format'), shortcut('format'))}
                {menuItem(
                  <Scissors />,
                  '剪切',
                  () => {
                    wb.editor?.focus()
                    document.execCommand('cut')
                  },
                  mac ? '⌘X' : 'Ctrl+X',
                  wb.editor?.state.selection.main.empty,
                )}
                {menuItem(
                  <Copy />,
                  '复制',
                  () => {
                    wb.editor?.focus()
                    document.execCommand('copy')
                  },
                  mac ? '⌘C' : 'Ctrl+C',
                  wb.editor?.state.selection.main.empty,
                )}
                {menuItem(
                  <File />,
                  '粘贴',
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
            {popup.name === 'project' && (
              <>
                {menuItem(<FolderOpen />, '打开项目…', () => choose(), shortcut('open'))}
                {menuItem(<File />, '打开文件…', () => choose('file'), shortcut('file'))}
              </>
            )}
            {(popup.name === 'new' || popup.name === 'entry') && (
              <>
                <small className="truncate">{popup.path || wb.project.name}</small>
                {!wb.project.single && (
                  <>
                    {menuItem(<FilePlus2 />, '新建文件', () => newFile(createAt), shortcut('new'))}
                    {menuItem(<FolderPlus />, '新建文件夹', () => newFile(createAt, true))}
                    {popup.name === 'entry' && <hr />}
                  </>
                )}
                {popup.name === 'entry' && pathActions(popup.path)}
              </>
            )}
            {popup.name === 'gutter' && popup.pos !== undefined && wb.editor && (
              <>
                <small>第 {wb.editor.state.doc.lineAt(popup.pos).number} 行</small>
                {menuItem(
                  marked ? <BookmarkMinus /> : <BookmarkPlus />,
                  marked ? '移除书签' : '添加书签',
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
                  '快速跳转书签',
                  () => setDialog('bookmarkList'),
                  shortcut('bookmarkList'),
                )}
                {menuItem(
                  <ArrowUp />,
                  '上一个书签',
                  () => wb.stepBookmark(-1),
                  shortcut('prevBookmark'),
                  !wb.bookmarks.length,
                )}
                {menuItem(
                  <ArrowDown />,
                  '下一个书签',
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
      {(dialog === 'settings' || dialog === 'font') && (
        <Preferences
          initialPage={dialog === 'font' ? 'font' : 'general'}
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
        <Modal title="保存更改？" close={dismiss}>
          <div className="confirmation">
            <p>{confirm.buffers.map((b) => fileName(b.path)).join('、')} 的更改尚未保存。</p>
            <footer>
              <button onClick={dismiss}>取消</button>
              <button
                className="discard"
                onClick={() => {
                  setConfirm(null)
                  confirm.proceed()
                }}
              >
                不保存
              </button>
              <button
                className="primary"
                onClick={async () => {
                  for (const t of confirm.buffers) if (!(await wb.save(t))) return
                  setConfirm(null)
                  confirm.proceed()
                }}
              >
                保存
              </button>
            </footer>
          </div>
        </Modal>
      )}
      {wb.message && (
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
