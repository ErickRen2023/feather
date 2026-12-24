import type { Workbench } from '../workspace/workbench'
import { analyzeJava } from './java'
import { family, type RequestMap, type Signature } from './model'
import {
  Lines,
  plain,
  signature,
  suggestions,
  type CompletionItem,
  type Markup,
  type Range,
  type SignatureHelp,
} from './protocol'

const methods = {
  complete: 'completion',
  hover: 'hover',
  signature: 'signatureHelp',
  highlight: 'documentHighlight',
} as const
type Action = keyof typeof methods

function javaSignature(label: string, active: number): Signature | undefined {
  if (!label) return
  let start = label.indexOf('(') + 1,
    depth = 0
  for (let i = start; i < label.length; i++) {
    if (label[i] === '<') depth++
    if (label[i] === '>') depth--
    if (!depth && (label[i] === ',' || label[i] === ')')) {
      if (!active--) return { label, active: [start, i] }
      start = i + 1
    }
  }
  return { label }
}
async function native(wb: Workbench, action: Action, path: string, pos: number) {
  const b = wb.active
  if (!b || b.path !== path) return
  const text = b.text
  const go = wb.go
  if (family(path) === 'go' && go?.trusted && go.sdk?.gopls && go.owner(b.context ?? path)) {
    const revision = go.revision
    const { result } = await go.query({
      operation: methods[action],
      path,
      context: b.context,
      text,
      pos,
    })
    if (!result || revision !== go.revision || go !== wb.go) return
    const lines = new Lines(text)
    if (action === 'hover') return plain((result as { contents: Markup | Markup[] }).contents)
    if (action === 'signature') return signature(result as SignatureHelp)
    if (action === 'highlight')
      return (result as { range: Range }[]).map((h) => ({ path, ...lines.range(h.range) }))
    const items = Array.isArray(result) ? result : (result as { items: CompletionItem[] }).items
    return suggestions(items.slice(0, 350), lines)
  }
  if (family(path) === 'java' && action !== 'highlight') {
    if (action === 'complete' && !/\.[\w$]*$/.test(text.slice(Math.max(0, pos - 200), pos))) return
    const report = await analyzeJava(wb.project.nativeId, path, text, pos, b.context, action)
    if (action === 'signature' && report) return javaSignature(report.signature, report.active)
    if (action === 'hover') return report?.hover || undefined
    if (report?.completions.length) return report.completions
  }
}

// The editor speaks the same API to native providers and the offline worker.
// Missing desktop tools must not disable the local editor.
export async function assist<T extends Action>(
  wb: Workbench,
  action: T,
  path: string,
  pos: number,
): Promise<RequestMap[T]> {
  const client = wb.client
  if (family(path) === 'js') await wb.scriptTypes.load(wb.documents)
  if (family(path) === 'py') await wb.python?.prepare()
  else {
    const result = await native(wb, action, path, pos).catch(() => undefined)
    if (result !== undefined) return result as RequestMap[T]
  }
  return client.ask(action, path, pos)
}
