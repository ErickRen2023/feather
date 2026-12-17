import { tr, locale } from '../i18n'
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, indentOnInput, indentUnit } from '@codemirror/language'
import { Compartment, EditorState } from '@codemirror/state'
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view'
import { colors } from '../editor/extensions'
import type { Settings } from '../editor/settings'
import { enabledPlugin } from '../language/plugins'

const language = new Compartment()
const layout = new Compartment()
function sampleText() {
  return `// ${tr('preview.weather')}
function forecast(city: string) {
  return city !== "Tokyo" ? 22 : 18
}`
}
function initialState() {
  const sample = sampleText()
  return EditorState.create({
    doc: sample,
    selection: { anchor: sample.indexOf('return') },
    extensions: [
      lineNumbers(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      history(),
      colors,
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      language.of([]),
      layout.of([]),
      keymap.of([
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...historyKeymap,
        indentWithTab,
        { key: 'Mod-s', preventDefault: true },
      ]),
    ],
  })
}

// Keep the sample and its undo history inside this settings dialog, outside project buffers.
export type PreviewDraft = RefObject<EditorState | null>
export function CodePreview({ draft, settings }: { draft: PreviewDraft; settings: Settings }) {
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const uiLanguage = locale()
  useLayoutEffect(() => {
    const view = new EditorView({ parent: host.current!, state: draft.current ?? initialState() })
    editor.current = view
    return () => {
      draft.current = view.state.doc.toString() === sampleText() ? null : view.state
      editor.current = null
      view.destroy()
    }
  }, [draft])
  useLayoutEffect(() => {
    const view = editor.current!
    const plugin = enabledPlugin('preview.ts', settings.disabledPlugins)
    // A disabled or unavailable grammar leaves an editable plain-text sample.
    const loading = plugin?.load().catch(() => []) ?? Promise.resolve([])
    loading.then((support) => {
      if (editor.current === view) view.dispatch({ effects: language.reconfigure(support) })
    })
  }, [settings.disabledPlugins])
  useLayoutEffect(() => {
    editor.current!.dispatch({
      effects: layout.reconfigure([
        EditorView.contentAttributes.of({
          lang: uiLanguage,
          'aria-label': tr('preview.code'),
          spellcheck: 'false',
        }),
        indentUnit.of(' '.repeat(settings.indent)),
        EditorState.tabSize.of(settings.indent),
        settings.wrap ? EditorView.lineWrapping : [],
      ]),
    })
  }, [settings.indent, settings.wrap, uiLanguage])
  useLayoutEffect(() => {
    editor.current?.requestMeasure()
  }, [settings])
  return <div className="editor code-preview" ref={host} />
}
