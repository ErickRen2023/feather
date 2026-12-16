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

export function absolutePath(root: string, path: string) {
  // Windows canonical paths can have a verbatim drive or UNC prefix.
  const windows = !root.startsWith('/')
  if (windows) root = root.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '')
  if (!path) return root
  if (windows) return root.replace(/\\$/, '') + '\\' + path.replaceAll('/', '\\')
  return root.replace(/\/$/, '') + '/' + path
}

export async function copyText(wb: Workbench, value: string | Promise<string>) {
  try {
    await write(Promise.resolve(value))
    wb.alert('已复制  ' + (await value))
  } catch (error) {
    wb.alert('复制失败 · ' + String(error))
  }
}

export async function copyLocation(
  wb: Workbench,
  mode: 'copyReference' | 'copySignature' | 'copyAbsolute' | 'copyLine',
  point?: number,
) {
  const b = wb.active,
    view = wb.editor
  if (!b || !view) return
  const root = wb.project.root
  if (mode === 'copyAbsolute' && (!root || b.library))
    return wb.alert('绝对位置仅适用于桌面端打开的本地文件')
  const { doc, selection } = view.state
  const pos = point ?? selection.main.head
  const { from, to } = selection.main
  const selected = from !== to && from <= pos && pos <= to
  const start = selected ? from : pos
  const range = {
    path: mode === 'copyAbsolute' && root ? absolutePath(root, b.path) : b.path,
    line: doc.lineAt(start).number,
    endLine: doc.lineAt(selected ? to - 1 : pos).number,
  }
  const provider = wb.pluginEnabled(b.path) ? pluginFor(b.path)?.references : undefined
  const location = (provider ?? plainReferences).lineLocation(range)
  const resolve = async () => {
    if (mode === 'copyLine' || mode === 'copyAbsolute' || !provider || b.text.length > 500000)
      return location
    wb.sync()
    const symbol = await wb.client.ask(
      'resolve',
      b.path,
      selected ? from : pos,
      mode === 'copySignature' ? 'signature' : undefined,
    )
    if (!symbol) return location
    return (pluginFor(symbol.path)?.references ?? provider).reference({
      symbol,
      withSignature: mode === 'copySignature',
      text: wb.documents.get(symbol.path) ?? '',
    })
  }
  await copyText(wb, resolve())
  if (wb.editor === view) view.focus()
}
