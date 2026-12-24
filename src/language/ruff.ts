import init, { Workspace, PositionEncoding, type Diagnostic } from '@astral-sh/ruff-wasm-web'
import { Lines, applyEdits } from './protocol'
import type { Issue } from './model'

let ready: ReturnType<typeof init> | undefined
async function withWorkspace<T>(indent: number, run: (ws: Workspace) => T, options: object = {}) {
  await (ready ??= init())
  const ws = new Workspace(
    {
      ...options,
      'indent-width': indent,
      lint: { select: ['F401', 'F811', 'F821', 'F841', 'I001', 'E9'] },
    },
    PositionEncoding.Utf16,
  )
  try {
    return run(ws)
  } finally {
    ws.free()
  }
}
type Point = Diagnostic['start_location']
function check(ws: Workspace, text: string, path: string) {
  const lines = new Lines(text)
  const offset = (p: Point) => lines.offset({ line: p.row - 1, character: p.column - 1 })
  return (ws.check(text) as Diagnostic[]).map((d) => {
    const issue: Issue = {
      from: offset(d.start_location),
      to: offset(d.end_location),
      message: d.message,
      severity: d.code === 'invalid-syntax' || d.code === 'F821' ? 'error' : 'warning',
    }
    // Removing re-exports in package initializers can break a public API.
    if (d.fix && !(d.code === 'F401' && /(^|\/)__init__\.pyi?$|\.pyi$/.test(path))) {
      issue.fix = {
        label: d.fix.message ?? d.message,
        edits: d.fix.edits.map((e) => ({
          from: offset(e.location),
          to: offset(e.end_location),
          insert: e.content ?? '',
        })),
      }
    }
    return { code: d.code, issue }
  })
}
export function lint(path: string, text: string, fallback: boolean) {
  return withWorkspace(4, (ws) =>
    check(ws, text, path)
      .filter(({ code }) => fallback || ['F401', 'F841', 'I001'].includes(code ?? ''))
      .slice(0, 100)
      .map((d) => d.issue),
  )
}
export function format(
  path: string,
  text: string,
  indent: number,
  organize: boolean,
  options: object = {},
) {
  return withWorkspace(
    indent,
    (ws) => {
      if (!organize) return ws.format(text)
      // Recompute ranges after each deletion. Ruff may emit overlapping edits
      // for the same import or for the last two statements in a suite.
      for (let pass = 0; pass < 200; pass++) {
        const issues = check(ws, text, path)
        if (issues.some((d) => d.code === 'invalid-syntax')) throw Error('Invalid Python syntax')
        const remove = issues.find((d) => d.code === 'F401' && d.issue.fix)
        const fix = remove ?? issues.find((d) => d.code === 'I001' && d.issue.fix)
        if (!fix?.issue.fix) return text
        const next = applyEdits(text, fix.issue.fix.edits)
        if (next === text) return text
        text = next
      }
      throw Error('Too many import edits')
    },
    options,
  )
}
