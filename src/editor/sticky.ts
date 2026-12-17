import { EditorState } from '@codemirror/state'
import { tr } from '../i18n'
import { syntaxTree } from '@codemirror/language'
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { highlightTree } from '@lezer/highlight'
import type { SyntaxNode } from '@lezer/common'
import { highlight } from './extensions'

const declaration =
  /^(?:ClassDeclaration|ClassDefinition|ClassSpecifier|StructSpecifier|StructItem|StructType|TypeSpec|InterfaceDeclaration|EnumDeclaration|ImplItem|TraitItem|FunctionDeclaration|FunctionDefinition|MethodDeclaration|MethodDefinition|FunctionItem|ConstructorDeclaration|FuncDecl|MethodDecl|ArrowFunction|FunctionExpression|ClassExpression)$/
function headers(view: EditorView, top: number) {
  const { doc } = view.state,
    tree = syntaxTree(view.state)
  const result = new Set<number>()
  // Resolve the syntax path instead of scanning the preceding document on every scroll.
  const first = doc.lineAt(top)
  const point = Math.min(first.to, first.from + Math.max(0, first.text.search(/\S/)))
  for (let n: SyntaxNode | null = tree.resolveInner(point, 1); n; n = n.parent) {
    if (!declaration.test(n.name) || n.to <= point) continue
    const line = doc.lineAt(n.from)
    if (line.from < first.from && doc.lineAt(n.to).number > line.number) result.add(line.from)
  }
  return [...result].reverse().slice(-4)
}
export const stickyHeaders = ViewPlugin.fromClass(
  class {
    dom = document.createElement('div')
    frame = 0
    key = ''
    constructor(readonly view: EditorView) {
      this.dom.className = 'sticky-headers'
      this.dom.hidden = true
      view.dom.append(this.dom)
      view.scrollDOM.addEventListener('scroll', this.schedule, { passive: true })
      this.schedule()
    }
    update(u: ViewUpdate) {
      if (
        u.startState.facet(EditorState.phrases) !== u.state.facet(EditorState.phrases) ||
        u.docChanged ||
        u.geometryChanged ||
        syntaxTree(u.startState) !== syntaxTree(u.state)
      )
        this.key = ''
      if (u.viewportChanged || !this.key) this.schedule()
    }
    schedule = () => {
      if (this.frame) return
      this.frame = requestAnimationFrame(() => {
        this.frame = 0
        this.draw()
      })
    }
    draw() {
      const v = this.view,
        scroll = v.scrollDOM
      const offset = scroll.getBoundingClientRect().top - v.documentTop
      const positions = offset > 0 ? headers(v, v.lineBlockAtHeight(offset + 1).from) : []
      const key = ':' + positions.join(',')
      const gutter = scroll.querySelector('.cm-gutters')?.clientWidth ?? 0
      this.dom.hidden = !positions.length
      if (positions.length) {
        this.dom.style.top = scroll.offsetTop + 'px'
        this.dom.style.setProperty('--gutter-width', gutter + 'px')
        this.dom.style.setProperty('--scroll-left', -scroll.scrollLeft + 'px')
      }
      if (key === this.key) return
      this.key = key
      const { doc } = v.state
      this.dom.replaceChildren(
        ...positions.map((pos) => {
          const button = document.createElement('button')
          const line = doc.lineAt(pos),
            code = document.createElement('code'),
            no = document.createElement('span')
          no.textContent = String(line.number)
          const end = Math.min(pos + 500, line.to)
          let index = pos
          highlightTree(
            syntaxTree(v.state),
            highlight,
            (from, to, classes) => {
              if (index < from) code.append(doc.sliceString(index, from))
              const token = document.createElement('span')
              token.className = classes
              token.textContent = doc.sliceString(from, to)
              code.append(token)
              index = to
            },
            pos,
            end,
          )
          if (index < end) code.append(doc.sliceString(index, end))
          button.append(no, code)
          button.title = tr('nav.line', { number: line.number })
          button.onmousedown = (e) => e.preventDefault()
          button.onclick = () => {
            v.dispatch({
              selection: { anchor: pos },
              effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 4 }),
              userEvent: 'select.pointer',
            })
            v.focus()
          }
          return button
        }),
      )
    }
    destroy() {
      this.view.scrollDOM.removeEventListener('scroll', this.schedule)
      cancelAnimationFrame(this.frame)
      this.dom.remove()
    }
  },
)
