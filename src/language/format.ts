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

// Match spacing and semicolon edits in order. A general diff may match
// repeated comments across lines and collapse selections in unchanged code.
function alignedFormatChanges(before: string, after: string) {
  const changes: { from: number; to: number; insert: string }[] = []
  let a = 0,
    b = 0
  while (a < before.length || b < after.length) {
    if (before[a] === after[b]) {
      a++
      b++
      continue
    }
    const from = a,
      start = b
    while (a < before.length && /[\s;]/.test(before[a])) a++
    while (b < after.length && /[\s;]/.test(after[b])) b++
    if (before[a] !== after[b]) return
    if (changes.length >= 10_000) return [{ from: 0, to: before.length, insert: after }]
    changes.push({ from, to: a, insert: after.slice(start, b) })
  }
  return changes
}

export function formatChanges(
  text: string,
  formatted: string,
  diff: typeof import('@codemirror/merge').diff,
) {
  // Avoid the general diff on large repetitive documents. Its substring
  // search can exceed the timeout by seconds even for small edits.
  const replace = [{ from: 0, to: text.length, insert: formatted }]
  let changes = alignedFormatChanges(text, formatted)
  if (!changes) {
    if (Math.max(text.length, formatted.length) > 500_000) return replace
    changes = diff(text, formatted, { timeout: 50 }).map(({ fromA, toA, fromB, toB }) => ({
      from: fromA,
      to: toA,
      insert: formatted.slice(fromB, toB),
    }))
  }
  // CodeMirror applies the edits sequentially. Repeatedly splitting one
  // minified line can retain gigabytes of substrings. Bound the cumulative
  // length of lines being edited, keeping sparse edits on other lines local.
  let budget = 32 * 1024 * 1024
  if (text.length * changes.length > budget) {
    let end = -1,
      length = 0
    for (const { from } of changes) {
      if (from > end) {
        end = text.indexOf('\n', from)
        if (end < 0) end = text.length
        length = end - text.lastIndexOf('\n', from - 1)
      }
      budget -= length
      if (budget < 0) return replace
    }
  }
  return changes
}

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
    const changes = formatChanges(text, formatted, diff)
    view.dispatch({ changes, annotations: isolateHistory.of('full'), userEvent: 'input.format' })
    view.focus()
  } catch (error) {
    wb.alert(tr('format.failed') + ' ' + String(error).slice(0, 240))
  } finally {
    pending.delete(b)
  }
}
