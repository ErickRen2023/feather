import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { StateEffect, StateField, type EditorState } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  showTooltip,
  type DecorationSet,
  type Tooltip,
  type ViewUpdate,
} from '@codemirror/view'
import type { Completion, CompletionContext, CompletionSource } from '@codemirror/autocomplete'
import type { Signature, Suggestion } from '../language/model'
import type { Workbench } from '../workspace/workbench'

export function inProse(state: EditorState, pos: number) {
  for (let node = syntaxTree(state).resolveInner(pos, -1); node;) {
    if (node.name === 'FormatReplacement') return false
    if (
      /^(?:String|FormatString|Comment|LineComment|BlockComment|StringLiteral|CharLiteral|TemplateString)$/.test(
        node.name,
      )
    )
      return true
    if (!node.parent) break
    node = node.parent
  }
  return false
}

// Preserve snippet apply functions and tab stops from the language package.
// Member and import contexts belong to the semantic provider alone.
export const pythonLocal: CompletionSource = async (ctx) => {
  const before = ctx.state.sliceDoc(ctx.state.doc.lineAt(ctx.pos).from, ctx.pos)
  if (inProse(ctx.state, ctx.pos) || /\.\w*$|^\s*(?:from|import)\s/.test(before)) return null
  const sources = ctx.state.languageDataAt<CompletionSource>('autocomplete', ctx.pos)
  const options: Completion[] = []
  const from = ctx.matchBefore(/[\w\u00c0-\uffff]*$/)?.from ?? ctx.pos
  for (const source of sources) {
    if (typeof source !== 'function') continue
    const result = await source(ctx)
    if (result?.from === from) options.push(...result.options)
  }
  return options.length ? { from, options, validFor: /^[\w\u00c0-\uffff]*$/ } : null
}

export function completion(item: Suggestion, ctx: CompletionContext): Completion {
  const { extra, insert, ...option } = item
  if (!extra?.length) return { ...option, apply: insert }
  return {
    ...option,
    apply(view, _, from, to) {
      // Auto-import offsets cannot be reused after another edit.
      if (view.state.doc !== ctx.state.doc || view.state.readOnly || view.composing) return
      const changes = view.state.changes([...extra, { from, to, insert: insert ?? item.label }])
      view.dispatch({
        changes,
        annotations: isolateHistory.of('full'),
        selection: { anchor: changes.mapPos(to, 1) },
        userEvent: 'input.complete',
      })
    },
  }
}

const updateHints = StateEffect.define<{ tooltip?: Tooltip; marks?: DecorationSet }>()
const hints = StateField.define<{ tooltip?: Tooltip; marks?: DecorationSet }>({
  create: () => ({}),
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(updateHints)) return effect.value
    return tr.docChanged || tr.selection ? {} : value
  },
  provide: (field) => [
    showTooltip.from(field, (value) => value.tooltip ?? null),
    EditorView.decorations.from(field, (value) => value.marks ?? Decoration.none),
  ],
})
function parameterTip(pos: number, info: Signature): Tooltip {
  return {
    pos,
    above: true,
    create() {
      const dom = document.createElement('div')
      dom.className = 'signature parameters'
      const { label, active } = info
      if (active) {
        const current = document.createElement('strong')
        current.textContent = label.slice(...active)
        dom.append(label.slice(0, active[0]), current, label.slice(active[1]))
      } else dom.textContent = label
      if (info.documentation) dom.append('\n' + info.documentation.split('\n')[0].slice(0, 200))
      return { dom }
    },
  }
}

function inCall(state: EditorState, pos: number) {
  const inner = syntaxTree(state).resolveInner(pos, -1)
  for (let node: typeof inner | null = inner; node; node = node.parent) {
    if (node.name === 'ArgList' || node.name === 'ArgumentList' || node.name === 'Arguments')
      return pos > node.from && (pos < node.to || state.sliceDoc(node.to - 1, node.to) !== ')')
  }
  return false
}
export function symbolHints(wb: Workbench, path: string, auto: boolean) {
  return [
    hints,
    ViewPlugin.fromClass(
      class {
        timer?: number
        revision = 0
        constructor(readonly view: EditorView) {}
        update(u: ViewUpdate) {
          if (!u.docChanged && !u.selectionSet && !u.focusChanged) return
          const rev = ++this.revision
          clearTimeout(this.timer)
          const { state, view } = u
          if (!view.hasFocus || !state.selection.main.empty || state.doc.length > 500000) return
          const pos = state.selection.main.head
          if (inProse(state, pos)) return
          const call = auto && inCall(state, pos)
          if (!call && !state.wordAt(pos)) return
          this.timer = window.setTimeout(
            async () => {
              if (rev !== this.revision || view !== wb.editor || view.composing) return
              wb.sync()
              const client = wb.client
              const info = call
                ? await wb.services.request('signatureHelp', path, pos).catch(() => undefined)
                : undefined
              const locations = call
                ? []
                : await wb.services.request('documentHighlight', path, pos).catch(() => [])
              if (rev !== this.revision || view !== wb.editor || client !== wb.client || !view.hasFocus)
                return
              const marks = Decoration.set(
                locations
                  .filter((h) => h.to > h.from && h.to <= state.doc.length)
                  .map((h) => Decoration.mark({ class: 'symbol-match' }).range(h.from, h.to)),
                true,
              )
              view.dispatch({
                effects: updateHints.of({ tooltip: info && parameterTip(pos, info), marks }),
              })
            },
            call ? 120 : 260,
          )
        }
        destroy() {
          ++this.revision
          clearTimeout(this.timer)
        }
      },
    ),
    EditorView.domEventHandlers({
      keydown(e, view) {
        if (e.key === 'Escape' && view.state.field(hints).tooltip) {
          view.dispatch({ effects: updateHints.of({}) })
          return true
        }
        return false
      },
    }),
  ]
}
