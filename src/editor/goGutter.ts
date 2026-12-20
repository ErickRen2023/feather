import { syntaxTree } from '@codemirror/language'
import { gutter, GutterMarker } from '@codemirror/view'
import { tr } from '../i18n'
import type { Workbench } from '../workspace/workbench'

class Launch extends GutterMarker {
  constructor(
    readonly label: string,
    readonly run: () => void,
  ) {
    super()
  }
  toDOM() {
    const button = document.createElement('button')
    button.className = 'go-launch'
    button.title = this.label
    button.setAttribute('aria-label', this.label)
    button.textContent = '▶'
    button.onmousedown = (e) => e.preventDefault()
    button.onclick = (e) => {
      e.stopPropagation()
      this.run()
    }
    return button
  }
}

export function goGutter(wb: Workbench, path: string) {
  const session = wb.go
  if (!session?.trusted || !path.endsWith('.go') || wb.isReadOnly(path) || session.inactive(path))
    return []
  const pkg = session.pkg(path)
  if (!pkg) return []
  const main = new Launch('Go Run', () => void session.execute('run', pkg.dir))
  const generate = new Launch(tr('go.ui.generateFile'), () => void session.execute('generateFile', path))
  return gutter({
    class: 'cm-go-actions',
    lineMarkerChange: (u) => syntaxTree(u.startState) !== syntaxTree(u.state),
    lineMarker(view, line) {
      const state = view.state
      const text = state.doc.lineAt(line.from).text
      const indent = text.length - text.trimStart().length
      const node = syntaxTree(state).resolveInner(line.from + indent, 1)
      if (
        node.name === 'LineComment' &&
        node.from === line.from &&
        /^\/\/go:generate[ \t]/.test(state.sliceDoc(node.from, node.to))
      )
        return generate
      if (pkg.main && node.name === 'func' && node.parent?.name === 'FunctionDecl') {
        const name = node.parent.getChild('DefName')
        if (name && state.sliceDoc(name.from, name.to) === 'main') return main
      }
      return null
    },
  })
}
