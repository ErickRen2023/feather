import { getIndentUnit } from '@codemirror/language'
import { isolateHistory } from '@codemirror/commands'
import { tr } from '../i18n'
import type { Workbench, Buffer } from '../workspace/workbench'
import { pluginFor } from './plugins'

const formats = [
  'Java',
  'Go',
  'Python',
  'TypeScript',
  'JavaScript',
  'TSX',
  'JSX',
  'JSON',
  'YAML',
  'XML',
  'SQL',
  'MySQL',
  'Rust',
  'C',
  'C++',
] as const
export type FormatRequest = {
  language: (typeof formats)[number]
  text: string
  path: string
  tabWidth: number
}

export function formatter(wb: Workbench, b?: Buffer) {
  if (!b || b.library || wb.isReadOnly(b.path) || !wb.pluginEnabled(b.path)) return
  const lang = pluginFor(b.path)?.id
  return formats.find((f) => f === lang)
}

async function formattedSource(request: FormatRequest) {
  const worker = new Worker(new URL('./format.worker.ts', import.meta.url), { type: 'module' })
  let timer: number | undefined
  try {
    return await new Promise<string>((resolve, reject) => {
      timer = window.setTimeout(() => reject(new Error(tr('format.timeout'))), 20000)
      worker.onmessage = ({ data }) => {
        if (data.ready) return worker.postMessage(request)
        if (typeof data.formatted === 'string') resolve(data.formatted)
        else reject(new Error(data.error || tr('format.parse')))
      }
      worker.onerror = (event) => reject(new Error(event.message || tr('format.load')))
    })
  } finally {
    window.clearTimeout(timer)
    worker.terminate()
  }
}

const pending = new WeakSet<Buffer>()
export async function formatDocument(wb: Workbench) {
  const b = wb.active,
    view = wb.editor,
    language = formatter(wb, b)
  if (!b || !view || !language) return wb.alert(tr('format.support'))
  if (pending.has(b) || view.composing) return
  pending.add(b)
  const doc = view.state.doc
  const text = doc.toString()
  try {
    if (language === 'Python') {
      await wb.python?.format(b)
      if (view === wb.editor) view.focus()
      return
    }
    const [formatted, { diff }] = await Promise.all([
      language === 'Go' && wb.go
        ? wb.go.format(b.path, text, false).then((r) => r.formatted)
        : formattedSource({ language, text, path: b.path, tabWidth: getIndentUnit(view.state) }),
      import('@codemirror/merge'),
    ])
    if (wb.active !== b || view !== wb.editor || !formatter(wb, b)) return
    if (view.state.doc !== doc || view.composing) return wb.alert(tr('format.stale'))
    if (formatted === text) return wb.alert(tr('format.unchanged'))
    if (!formatted.trim() && text.trim()) throw new Error(tr('format.empty'))
    // Apply one undoable transaction. Mapping only changed ranges keeps bookmarks and the caret in place.
    const changes = diff(text, formatted, { timeout: 50 }).map(({ fromA, toA, fromB, toB }) => ({
      from: fromA,
      to: toA,
      insert: formatted.slice(fromB, toB),
    }))
    view.dispatch({ changes, annotations: isolateHistory.of('full'), userEvent: 'input.format' })
    view.focus()
  } catch (error) {
    wb.alert(tr('format.failed') + ' ' + String(error).slice(0, 240))
  } finally {
    pending.delete(b)
  }
}
