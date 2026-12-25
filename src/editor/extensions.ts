import { bindings, stroke, type Keymap } from '../input/keymap'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'
import { StateEffect, StateField, EditorState, type Extension } from '@codemirror/state'
import {
  EditorView,
  Decoration,
  type DecorationSet,
  ViewPlugin,
  MatchDecorator,
  hoverTooltip,
} from '@codemirror/view'
import { autocompletion, type CompletionContext } from '@codemirror/autocomplete'
import { family } from '../language/model'
import { completion, inProse, pythonLocal, symbolHints } from './intelligence'
import { hasAnalysis } from '../language/plugins'
import type { Workbench } from '../workspace/workbench'

export const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword], class: 'tok-keyword' },
  { tag: [t.variableName, t.name], class: 'tok-variable' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], class: 'tok-function' },
  {
    tag: [t.className, t.typeName, t.namespace, t.standard(t.variableName), t.tagName],
    class: 'tok-type',
  },
  { tag: [t.propertyName, t.attributeName], class: 'tok-property' },
  { tag: [t.number, t.bool, t.null, t.constant(t.variableName), t.atom, t.unit], class: 'tok-number' },
  { tag: [t.string, t.attributeValue, t.regexp, t.special(t.string)], class: 'tok-string' },
  { tag: [t.comment, t.meta], class: 'tok-comment' },
  { tag: [t.operator, t.punctuation, t.bracket], class: 'tok-punctuation' },
  { tag: [t.heading, t.link, t.url, t.strong], class: 'tok-heading' },
  { tag: [t.emphasis], class: 'tok-italic' },
])
export const colors = syntaxHighlighting(highlight)
const indents = new MatchDecorator({
  regexp: /^ {2,}/g,
  decoration: Decoration.mark({ class: 'indent-guide' }),
})
export const guides = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = indents.createDeco(view)
    }
    update(update: import('@codemirror/view').ViewUpdate) {
      this.decorations = indents.updateDeco(update, this.decorations)
    }
  },
  { decorations: (v) => v.decorations },
)

export function assistance(wb: Workbench, path: string, auto: boolean): Extension {
  const language = family(path)
  const source = async (ctx: CompletionContext) => {
    if (ctx.state.doc.length > 500000 || inProse(ctx.state, ctx.pos)) return null
    const word = ctx.matchBefore(/[\w$\u00C0-\uFFFF]*$/)
    const from = word?.from ?? ctx.pos
    if (
      !ctx.explicit &&
      !word?.text &&
      !/(?:\.|::|->)$/.test(ctx.state.sliceDoc(Math.max(0, from - 2), from))
    )
      return null
    wb.sync()
    try {
      const client = wb.client
      const options = await wb.services.request('completion', path, ctx.pos)
      if (client !== wb.client || (ctx.view && ctx.view.state.doc !== ctx.state.doc)) return null
      if (ctx.aborted || !options.length) return null
      return {
        from,
        options: options.map((o) => completion(o, ctx)),
        validFor: language === 'py' ? undefined : /^[\w$\u00C0-\uFFFF]*$/,
      }
    } catch {
      return null
    }
  }
  const indexed = hasAnalysis(path)
  return [
    autocompletion({
      defaultKeymap: false,
      activateOnTyping: auto,
      activateOnTypingDelay: 85,
      override: language === 'py' ? [pythonLocal, source] : indexed ? [source] : null,
      maxRenderedOptions: 50,
    }),
    ['py', 'js', 'go', 'java', 'cpp', 'rs'].includes(language) ? symbolHints(wb, path, auto) : [],
    indexed ? [] : EditorState.languageData.of(() => [{ autocomplete: source }]),
  ]
}

const linkAt = StateEffect.define<number | null>()
const links = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects)
      if (effect.is(linkAt)) {
        const word = effect.value == null ? null : tr.state.wordAt(effect.value)
        return word
          ? Decoration.set([Decoration.mark({ class: 'definition-link' }).range(word.from, word.to)])
          : Decoration.none
      }
    return tr.docChanged || tr.selection ? Decoration.none : value
  },
  provide: (f) => EditorView.decorations.from(f),
})
export function navigation(wb: Workbench, path: string, map: Keymap): Extension {
  const clickBindings = bindings(map, 'definition')
    .filter((keys) => keys.length === 1)
    .map((keys) => keys[0])
  return [
    links,
    EditorView.domEventHandlers({
      mousemove(e, view) {
        const pos = clickBindings.includes(stroke(e, 'MouseLeft'))
          ? view.posAtCoords({ x: e.clientX, y: e.clientY })
          : null
        if (pos !== null || view.state.field(links).size) view.dispatch({ effects: linkAt.of(pos) })
      },
      mouseleave(_, view) {
        if (view.state.field(links).size) view.dispatch({ effects: linkAt.of(null) })
      },
      keyup(e, view) {
        if (!clickBindings.includes(stroke(e, 'MouseLeft')) && view.state.field(links).size)
          view.dispatch({ effects: linkAt.of(null) })
      },
    }),
    hoverTooltip(
      async (view, pos) => {
        const word = view.state.wordAt(pos)
        if (
          wb.candidates ||
          !word ||
          view.state.doc.length > 500000 ||
          !wb.services.supports(path, 'hover')
        )
          return null
        wb.sync()
        const doc = view.state.doc,
          client = wb.client
        const info = await wb.services.request('hover', path, pos).catch(() => '')
        if (view.state.doc !== doc || wb.client !== client || wb.editor !== view) return null
        if (!info || wb.candidates) return null
        return {
          pos: word.from,
          end: word.to,
          above: true,
          create() {
            const dom = document.createElement('div')
            dom.className = 'signature'
            dom.textContent = info
            return { dom }
          },
        }
      },
      { hoverTime: 550 },
    ),
  ]
}
