import type { Edit, Suggestion, Signature } from './model'

export type Position = { line: number; character: number }
export type Range = { start: Position; end: Position }
export type TextEdit = { range: Range; newText: string }
export type Markup = string | { value: string }
export type CompletionItem = {
  label: string
  kind?: number
  detail?: string
  insertText?: string
  textEdit?: TextEdit
  additionalTextEdits?: TextEdit[]
  documentation?: Markup
  labelDetails?: { description?: string }
}
export type SignatureHelp = {
  signatures: {
    label: string
    parameters?: { label: [number, number] | string }[]
    activeParameter?: number
    documentation?: Markup
  }[]
  activeSignature?: number
  activeParameter?: number
}

// LSP's default encoding and CodeMirror both count UTF-16 code units.
export class Lines {
  private starts = [0]
  constructor(readonly text: string) {
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) this.starts.push(i + 1)
  }
  position(pos: number): Position {
    let lo = 0,
      hi = this.starts.length
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1
      if (this.starts[mid] <= pos) lo = mid
      else hi = mid
    }
    return { line: lo, character: pos - this.starts[lo] }
  }
  offset({ line, character }: Position) {
    const start = this.starts[line] ?? this.text.length
    const end = this.starts[line + 1] === undefined ? this.text.length : this.starts[line + 1] - 1
    return Math.min(end, start + Math.max(0, character))
  }
  range({ start, end }: Range) {
    const from = this.offset(start)
    return { from, to: Math.max(from, this.offset(end)) }
  }
  edit({ range, newText }: TextEdit): Edit {
    return { ...this.range(range), insert: newText }
  }
}

export function applyEdits(text: string, edits: Edit[]) {
  let output = '',
    cursor = 0
  for (const { from, to, insert } of [...edits].sort((a, b) => a.from - b.from || a.to - b.to)) {
    if (from < cursor || from > to || to > text.length) throw Error('Invalid edit range')
    output += text.slice(cursor, from) + insert
    cursor = to
  }
  return output + text.slice(cursor)
}

export function plain(content?: Markup | Markup[]) {
  return (Array.isArray(content) ? content : [content])
    .map((c) => (typeof c === 'string' ? c : c?.value))
    .filter(Boolean)
    .join('\n\n')
}

const kinds = [
  '',
  'text',
  'method',
  'function',
  'constructor',
  'property',
  'variable',
  'class',
  'interface',
  'namespace',
  'property',
  'unit',
  'value',
  'enum',
  'keyword',
  'snippet',
  'text',
  'file',
  'reference',
  'folder',
  'enum',
  'constant',
  'type',
  'event',
  'operator',
  'type',
]
export function suggestions(items: CompletionItem[], lines: Lines): Suggestion[] {
  return items.map((item) => {
    const extra = item.additionalTextEdits?.map((edit) => lines.edit(edit))
    return {
      label: item.label,
      type: kinds[item.kind ?? 1] ?? 'text',
      detail: item.labelDetails?.description ?? item.detail,
      info: plain(item.documentation) || undefined,
      insert: item.textEdit?.newText ?? item.insertText,
      extra,
      boost: extra?.length ? -8 : item.label.startsWith('_') ? -5 : 2,
    }
  })
}

export function signature(help: SignatureHelp | null): Signature | undefined {
  const sig = help?.signatures[help.activeSignature ?? 0]
  if (!sig) return
  const active = sig.parameters?.[sig.activeParameter ?? help?.activeParameter ?? 0]?.label
  const start = typeof active === 'string' ? sig.label.indexOf(active) : -1
  return {
    label: sig.label,
    active: Array.isArray(active)
      ? active
      : start >= 0 && active
        ? [start, start + active.length]
        : undefined,
    documentation: plain(sig.documentation),
  }
}
