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
import { openSearchPanel, searchKeymap, highlightSelectionMatches, search } from '@codemirror/search'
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
import type { Pane } from '../workspace/layout'
import type { Workbench, Buffer } from '../workspace/workbench'
import type { Bookmark, BookmarkDigit } from '../workspace/bookmarks'
import { stickyHeaders } from './sticky'
import { minimap, minimapRefresh } from './minimap'

const lang = new Compartment(),
  prefs = new Compartment(),
  markers = new Compartment()
const marker = new (class extends GutterMarker {
  elementClass = 'cm-bookmarked'
})()
class NumberedBookmark extends GutterMarker {
  elementClass = 'cm-bookmarked cm-numbered'
  constructor(
    readonly line: number,
    readonly digit: BookmarkDigit,
  ) {
    super()
  }
  eq(other: NumberedBookmark) {
    return this.line === other.line && this.digit === other.digit
  }
  toDOM() {
    const number = document.createElement('span')
    number.textContent = String(this.line)
    number.dataset.digit = String(this.digit)
    number.title = '数字书签 ' + this.digit
    return number
  }
}
function preferences(wb: Workbench, path: string, settings: Settings, library = false) {
  return [
    indentUnit.of(' '.repeat(settings.indent)),
    EditorState.tabSize.of(settings.indent),
    settings.wrap ? EditorView.lineWrapping : [],
    !library && wb.pluginEnabled(path)
      ? [assistance(wb, path, settings.suggest), navigation(wb, path, settings.keymap)]
      : [],
    settings.sticky && wb.pluginEnabled(path) ? stickyHeaders : [],
    settings.minimap ? minimap : [],
  ]
}
const phrases: Record<string, string> = {
  Find: '查找',
  Replace: '替换',
  next: '下一个',
  previous: '上一个',
  all: '全部',
  'match case': '区分大小写',
  'by word': '全词',
  regexp: '正则表达式',
  replace: '替换',
  'replace all': '全部替换',
  close: '关闭',
  'current match': '当前匹配',
  'fold line': '折叠行',
  'unfold line': '展开行',
  'on line': '行',
}
type Props = {
  wb: Workbench
  buffer: Buffer
  settings: Settings
  group: Pane
  marks: readonly Bookmark[]
  onMenu: (type: 'gutter' | 'code', x: number, y: number, pos: number) => void
}
export const Editor = memo(function Editor({ wb, buffer: b, settings, marks, group, onMenu }: Props) {
  const host = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const revision = b.reload
    const saved = group.positions.get(b)
    group.positions.delete(b)
    const state =
      saved?.state ??
      EditorState.create({
        doc: b.text,
        extensions: [
          EditorState.phrases.of(phrases),
          b.library
            ? [
                EditorState.readOnly.of(true),
                EditorView.editable.of(false),
                EditorView.contentAttributes.of({ tabindex: '0', 'aria-readonly': 'true' }),
                EditorState.transactionFilter.of((tr) => (tr.docChanged ? [] : tr)),
              ]
            : [],
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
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
          EditorView.contentAttributes.of({ 'aria-label': '代码编辑器', spellcheck: 'false' }),
          EditorView.domEventObservers({
            compositionstart: () => wb.composition(b, true),
            compositionend: () => wb.composition(b, false),
          }),
          EditorView.updateListener.of((u) => wb.onEdit(b, u)),
        ],
      })
    const view = new EditorView({ state, parent: host.current! })
    group.view = view
    if (saved) {
      view.scrollDOM.scrollTop = saved.top
      view.scrollDOM.scrollLeft = saved.left
    }
    if (group === wb.current) {
      wb.updateCursor()
      if (!wb.git.manual) wb.position()
      wb.notify()
    }
    return () => {
      b.composing = false
      if (revision === b.reload && group.tabs.includes(b))
        group.positions.set(b, {
          state: view.state,
          top: view.scrollDOM.scrollTop,
          left: view.scrollDOM.scrollLeft,
        })
      if (group.view === view) group.view = undefined
      view.destroy()
    }
  }, [b, wb, group])
  useLayoutEffect(() => {
    const view = group.view
    if (view) view.dispatch({ effects: prefs.reconfigure(preferences(wb, b.path, settings, b.library)) })
  }, [
    b,
    wb,
    settings.indent,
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
        if (active) wb.alert('未能加载 ' + plugin.id + ' 插件')
      })
    return () => {
      active = false
    }
  }, [b, wb, settings.disabledPlugins])
  useLayoutEffect(() => {
    const view = group.view
    if (!view) return
    const ranges = marks
      .filter((m) => m.path === b.path)
      .map(({ digit, line, from }) =>
        (digit === undefined ? marker : new NumberedBookmark(line, digit)).range(from),
      )
    view.dispatch({ effects: markers.reconfigure(lineNumberMarkers.of(RangeSet.of(ranges, true))) })
  }, [b, wb, marks])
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
