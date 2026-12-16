import type { Workbench, Buffer } from '../workspace/workbench'
import { pluginFor } from './plugins'

export type FormatRequest = { language: 'Java' | 'Go'; text: string }

export function formatter(wb: Workbench, b?: Buffer) {
  if (!b || b.library || !wb.pluginEnabled(b.path)) return
  const lang = pluginFor(b.path)?.id
  if (lang === 'Java' || lang === 'Go') return lang
}

async function formattedSource(request: FormatRequest) {
  const worker = new Worker(new URL('./format.worker.ts', import.meta.url), { type: 'module' })
  let timer: number | undefined
  try {
    return await new Promise<string>((resolve, reject) => {
      timer = window.setTimeout(() => reject(new Error('格式化超时')), 20000)
      worker.onmessage = ({ data }) => {
        if (data.ready) return worker.postMessage(request)
        if (typeof data.formatted === 'string') resolve(data.formatted)
        else reject(new Error(data.error || '无法解析文件'))
      }
      worker.onerror = (event) => reject(new Error(event.message || '无法加载格式化工具'))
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
  if (!b || !view || !language) return wb.alert('请打开启用了语言支持的 Java 或 Go 源文件')
  if (pending.has(b) || view.composing) return
  pending.add(b)
  const doc = view.state.doc
  const text = doc.toString()
  try {
    const [formatted, { diff }] = await Promise.all([
      formattedSource({ language, text }),
      import('@codemirror/merge'),
    ])
    if (wb.active !== b || view !== wb.editor || !formatter(wb, b)) return
    if (view.state.doc !== doc || view.composing) return wb.alert('内容已变化，请重新格式化')
    if (formatted === text) return wb.alert('代码已符合格式')
    if (!formatted.trim() && text.trim()) throw new Error('格式化结果为空')
    // Apply one undoable transaction. Mapping only changed ranges keeps bookmarks and the caret in place.
    const changes = diff(text, formatted, { timeout: 50 }).map(({ fromA, toA, fromB, toB }) => ({
      from: fromA,
      to: toA,
      insert: formatted.slice(fromB, toB),
    }))
    view.dispatch({ changes, userEvent: 'input.format' })
    view.focus()
  } catch (error) {
    wb.alert('格式化失败 · ' + String(error).slice(0, 240))
  } finally {
    pending.delete(b)
  }
}
