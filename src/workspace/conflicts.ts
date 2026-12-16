export type Conflict = { from: number; to: number; left: string; right: string; base?: string }
// Git's merge, diff3 and zdiff3 layouts, including custom conflict-marker-size.
export function conflicts(text: string) {
  const rows: Conflict[] = []
  let opening: RegExpExecArray | undefined,
    base: RegExpExecArray | undefined,
    divider: RegExpExecArray | undefined
  const markers = /^(<{7,}|\|{7,}|={7,}|>{7,})(?: [^\n]*)?(?:\n|$)/gm
  for (const m of text.matchAll(markers)) {
    if (m[1][0] === '<') {
      opening = m
      base = divider = undefined
      continue
    }
    if (!opening || opening[1].length !== m[1].length) continue
    if (m[1][0] === '|') base = m
    if (m[1][0] === '=') divider = m
    if (m[1][0] === '>' && divider) {
      rows.push({
        from: opening.index,
        to: m.index + m[0].length,
        left: text.slice(opening.index + opening[0].length, (base ?? divider).index),
        right: text.slice(divider.index + divider[0].length, m.index),
        base: base ? text.slice(base.index + base[0].length, divider.index) : undefined,
      })
      opening = undefined
    }
  }
  return rows
}
export const markedConflict = (text: string) => /^(?:<{7,}|>{7,})(?: |$)/m.test(text)
export const unix = (text: string | null) => (text ?? '').replace(/\r\n?/g, '\n')
export function encodeMerge(text: string, original: string | null) {
  return original?.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text
}
