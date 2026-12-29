import { goGutter } from './goGutter'
import { tr, locale } from '../i18n'
import { memo, useLayoutEffect, useRef } from 'react'
import { EditorState, Compartment, Prec, RangeSet } from '@codemirror/state'
import {
  EditorView,
  keymap,
  lineNumbers,
  lineNumberMarkers,
  GutterMarker,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  drawSelection,
  rectangularSelection,
} from '@codemirror/view'
import {
  history,
  defaultKeymap,
  historyKeymap,
  indentWithTab,
  toggleComment,
} from '@codemirror/commands'
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit } from '@codemirror/language'
import {
  openSearchPanel,
  closeSearchPanel,
  searchPanelOpen,
  searchKeymap,
  highlightSelectionMatches,
  search,
} from '@codemirror/search'
import { lintKeymap, setDiagnostics } from '@codemirror/lint'
import {
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  acceptCompletion,
  startCompletion,
} from '@codemirror/autocomplete'
import { assistance, colors, guides, navigation } from './extensions'
import type { Settings } from './settings'
import { enabledPlugin } from '../language/plugins'
import { editorPosition, type Pane } from '../workspace/layout'
import type { Workbench, Buffer } from '../workspace/workbench'
import type { Bookmark, BookmarkDigit } from '../workspace/bookmarks'
import { stickyHeaders } from './sticky'
import { minimap, minimapRefresh } from './minimap'

const languageUI = new Compartment(),
  access = new Compartment(),
  lang = new Compartment(),
  prefs = new Compartment(),
  goActions = new Compartment(),
  markers = new Compartment()
const restricted = [
  EditorState.readOnly.of(true),
  EditorView.editable.of(false),
  EditorView.contentAttributes.of({ tabindex: '0', 'aria-readonly': 'true' }),
  EditorState.transactionFilter.of((tr) => (tr.docChanged ? [] : tr)),
]
const marker = new (class extends GutterMarker {
  elementClass = 'cm-bookmarked'
})()
class NumberedBookmark extends GutterMarker {
  elementClass = 'cm-bookmarked cm-numbered'
  readonly title = tr('bookmark.numbered')
  constructor(
    readonly line: number,
    readonly digit: BookmarkDigit,
  ) {
    super()
  }
  eq(other: NumberedBookmark) {
    return this.line === other.line && this.digit === other.digit && this.title === other.title
  }
  toDOM() {
    const number = document.createElement('span')
    number.textContent = String(this.line)
    number.dataset.digit = String(this.digit)
    number.title = this.title + ' ' + this.digit
    return number
  }
}
function preferences(wb: Workbench, path: string, settings: Settings, library = false) {
  const indent = wb.indent(path, settings)
  return [
    indentUnit.of(' '.repeat(indent)),
    EditorState.tabSize.of(indent),
    settings.wrap ? EditorView.lineWrapping : [],
    wb.pluginEnabled(path)
      ? [library ? [] : assistance(wb, path, settings.suggest), navigation(wb, path, settings.keymap)]
      : [],
    settings.sticky && wb.pluginEnabled(path) ? stickyHeaders : [],
    settings.minimap ? minimap : [],
  ]
}
function editorLanguage() {
  return [
    EditorView.contentAttributes.of({
      lang: locale(),
      'aria-label': tr('editor.label'),
      spellcheck: 'false',
    }),
    EditorState.phrases.of({
      Find: tr('search.find'),
      Replace: tr('search.replace'),
      next: tr('search.next'),
      previous: tr('search.previous'),
      all: tr('filter.all'),
      'match case': tr('search.case'),
      'by word': tr('search.word'),
      regexp: tr('search.regex'),
      replace: tr('search.replace'),
      'replace all': tr('search.replaceAll'),
      close: tr('action.close'),
      'current match': tr('search.current'),
      'Fold line': tr('editor.fold'),
      'Unfold line': tr('editor.unfold'),
      'on line': tr('editor.onLine'),
      Completions: tr('editor.completions'),
      'Folded lines': tr('editor.folded'),
      'Unfolded lines': tr('editor.unfolded'),
      'folded code': tr('editor.foldedCode'),
      unfold: tr('editor.unfoldAction'),
      to: tr('editor.to'),
      Diagnostics: tr('editor.diagnostics'),
      'No diagnostics': tr('editor.noDiagnostics'),
      'Go to line': tr('editor.goToLine'),
      go: tr('bookmark.jump'),
      'replaced $ matches': tr('editor.replaced'),
      'replaced match on line $': tr('editor.replacedLine'),
      'Control character': tr('editor.control'),
    }),
  ]
}
type Props = {
  wb: Workbench
  buffer: Buffer
  path: string
  readOnly: boolean
  settings: Settings
  group: Pane
  goRevision?: number
  marks: readonly Bookmark[]
  onMenu: (type: 'gutter' | 'code', x: number, y: number, pos: number) => void
}
export const Editor = memo(function Editor({
  wb,
  buffer: b,
  path,
  readOnly,
  settings,
  marks,
  group,
  onMenu,
  goRevision,
}: Props) {
  const host = useRef<HTMLDivElement>(null)
  const language = locale()
  const indent = wb.indent(b.path, settings)
  useLayoutEffect(() => {
    const saved = group.positions.get(b)
    group.positions.delete(b)
    let state =
      saved?.state ??
      EditorState.create({
        doc: b.beforeFormat ?? b.text,
        extensions: [
          languageUI.of(editorLanguage()),
          access.of(readOnly ? restricted : []),
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          EditorState.allowMultipleSelections.of(true),
          drawSelection(),
          foldGutter({
            markerDOM: (open) => {
              const icon = document.createElement('span')
              icon.className = 'fold-marker' + (open ? ' expanded' : '')
              return icon
            },
          }),
          colors,
          guides,
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          rectangularSelection(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          search({ top: true }),
          lang.of([]),
          prefs.of([]),
          markers.of([]),
          goActions.of([]),
          Prec.highest(
            keymap.of(
              completionKeymap.filter((k) => k.run !== acceptCompletion && k.run !== startCompletion),
            ),
          ),
          keymap.of([
            ...closeBracketsKeymap,
            ...defaultKeymap.filter((k) => k.run !== toggleComment),
            ...historyKeymap,
            ...searchKeymap.filter((k) => k.run !== openSearchPanel && k.key !== 'F3'),
            ...foldKeymap,
            ...lintKeymap,
            indentWithTab,
          ]),
          EditorView.domEventObservers({
            compositionstart: () => wb.composition(b, true),
            compositionend: () => wb.composition(b, false),
          }),
          EditorView.updateListener.of((u) => wb.onEdit(b, u)),
        ],
      })
    if (!saved && b.beforeFormat !== undefined) {
      state = state.update({
        changes: { from: 0, to: state.doc.length, insert: b.text },
        selection: { anchor: 0 },
        userEvent: 'input.format',
      }).state
      b.beforeFormat = undefined
    }
    const view = new EditorView({ state, parent: host.current!, scrollTo: saved?.scroll })
    group.view = view
    group.viewBuffer = b
    if (group === wb.current) {
      wb.updateCursor()
      if (!wb.git.manual) wb.position()
      wb.notify()
    }
    return () => {
      b.composing = false
      if (group.tabs.includes(b)) group.positions.set(b, editorPosition(view))
      if (group.view === view) {
        group.view = undefined
        group.viewBuffer = undefined
      }
      view.destroy()
    }
  }, [b, wb, group])
  useLayoutEffect(() => {
    const view = group.view
    if (view && view.state.readOnly !== readOnly)
      view.dispatch({ effects: access.reconfigure(readOnly ? restricted : []) })
  }, [b, group, readOnly])
  useLayoutEffect(() => {
    const view = group.view
    if (!view || view.contentDOM.lang === language) return
    // CodeMirror creates its search controls once. Rebuild just the panel,
    // preserving the document, undo history, query and settings dialog focus.
    const searchOpen = searchPanelOpen(view.state)
    const focused = document.activeElement
    if (searchOpen) closeSearchPanel(view)
    view.dispatch({ effects: languageUI.reconfigure(editorLanguage()) })
    if (searchOpen) {
      openSearchPanel(view)
      if (focused instanceof HTMLElement && focused.isConnected) focused.focus({ preventScroll: true })
    }
  }, [b, group, language])
  useLayoutEffect(() => {
    const view = group.view
    if (view) view.dispatch({ effects: goActions.reconfigure(goGutter(wb, b.path)) })
  }, [wb, b, path, group, goRevision, language, settings.disabledPlugins])
  useLayoutEffect(() => {
    const view = group.view
    if (view) view.dispatch({ effects: prefs.reconfigure(preferences(wb, b.path, settings, b.library)) })
  }, [
    b,
    wb,
    indent,
    path,
    settings.minimap,
    settings.sticky,
    settings.wrap,
    settings.suggest,
    settings.disabledPlugins,
    settings.keymap,
  ])
  useLayoutEffect(() => {
    const view = group.view
    if (!view) return
    let active = true
    const plugin = enabledPlugin(b.path, settings.disabledPlugins)
    view.dispatch({ effects: lang.reconfigure([]) })
    if (!wb.pluginEnabled(b.path)) view.dispatch(setDiagnostics(view.state, []))
    plugin
      ?.load()
      .then((support) => {
        if (active && group.view === view) view.dispatch({ effects: lang.reconfigure(support) })
      })
      .catch(() => {
        if (active) wb.alert(tr('plugin.failed', { name: plugin.id }))
      })
    return () => {
      active = false
    }
  }, [b, path, wb, settings.disabledPlugins])
  useLayoutEffect(() => {
    const view = group.view
    if (!view) return
    const ranges = marks
      .filter((m) => m.path === b.path)
      .map(({ digit, line, from }) =>
        (digit === undefined ? marker : new NumberedBookmark(line, digit)).range(from),
      )
    view.dispatch({ effects: markers.reconfigure(lineNumberMarkers.of(RangeSet.of(ranges, true))) })
  }, [b, path, wb, marks, language])
  useLayoutEffect(() => {
    const view = group.view
    view?.requestMeasure()
    if (view) minimapRefresh(view)
  }, [
    b,
    wb,
    settings.font,
    settings.zoomFont,
    settings.fontFamily,
    settings.fontWeight,
    settings.lineHeight,
    settings.theme,
    settings.palettes,
  ])
  return (
    <div
      className="editor"
      style={{ '--indent': indent + 'ch' } as React.CSSProperties}
      ref={host}
      onContextMenu={(e) => {
        const view = group.view
        if (!view) return
        const target = e.target as Element
        if (target.closest('.cm-gutters')) {
          e.preventDefault()
          const block = view.lineBlockAtHeight(e.clientY - view.documentTop)
          onMenu('gutter', e.clientX, e.clientY, block.from)
        } else if (target.closest('.cm-content')) {
          e.preventDefault()
          const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head
          const { from, to } = view.state.selection.main
          if (pos < from || pos > to)
            view.dispatch({ selection: { anchor: pos }, userEvent: 'select.pointer' })
          onMenu('code', e.clientX, e.clientY, pos)
        }
      }}
    />
  )
})
