import type { Workbench } from './workbench'
import { plainReferences } from '../language/references'
import { pluginFor } from '../language/plugins'

function legacyCopy(text: string) {
  const input = document.createElement('textarea')
  input.style.cssText = 'position:fixed;left:-10000px;top:0'
  document.body.append(input)
  input.value = text
  input.select()
  try {
    return document.execCommand('copy')
  } finally {
    input.remove()
  }
}
async function write(result: Promise<string>) {
  try {
    // Keep clipboard access inside the user gesture while the worker resolves the symbol.
    if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
      const text = result.then((value) => new Blob([value], { type: 'text/plain' }))
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })])
    } else await navigator.clipboard.writeText(await result)
  } catch (error) {
    if (!legacyCopy(await result)) throw error
  }
}
export async function copyLocation(wb: Workbench, mode: 'copyReference' | 'copyLine', point?: number) {
  const b = wb.active,
    view = wb.editor
  if (!b || !view) return
  const { doc, selection } = view.state
  const pos = point ?? selection.main.head
  const { from, to } = selection.main
  const selected = from !== to && from <= pos && pos <= to
  const start = selected ? from : pos
  const range = {
    path: b.path,
    line: doc.lineAt(start).number,
    endLine: doc.lineAt(selected ? to - 1 : pos).number,
  }
  const provider = wb.pluginEnabled(b.path) ? pluginFor(b.path)?.references : undefined
  const location = (provider ?? plainReferences).lineLocation(range)
  const resolve = async () => {
    if (mode === 'copyLine' || !provider || b.text.length > 500000) return location
    wb.sync()
    const symbol = await wb.client.ask('resolve', b.path, selected ? from : pos)
    if (!symbol) return location
    return (pluginFor(symbol.path)?.references ?? provider).reference({
      symbol,
      text: wb.documents.get(symbol.path) ?? '',
    })
  }
  try {
    const result = resolve()
    await write(result)
    wb.alert('已复制  ' + (await result))
  } catch (error) {
    wb.alert('复制失败 · ' + String(error))
  }
  if (wb.editor === view) view.focus()
}
