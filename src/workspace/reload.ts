import { ChangeSet, Text, Transaction } from '@codemirror/state'
import { diff } from '@codemirror/merge'
import { formatChanges } from '../language/format'
import { mirrored } from './history'
import type { Pane } from './layout'
import type { Buffer } from './workbench'

export type Conflict =
  { kind: 'changed'; raw: string } | { kind: 'deleted'; kept?: boolean } | { kind: 'unreadable' }

function edits(before: string, after: string) {
  if (Math.max(before.length, after.length) <= 500_000) return formatChanges(before, after, diff)
  // Avoid an unbounded diff on long/minified lines. Keep the common prefix
  // and suffix so an insertion above a viewport still maps exactly.
  let start = 0,
    end = 0
  const n = Math.min(before.length, after.length)
  while (start < n && before[start] === after[start]) start++
  while (end < n - start && before[before.length - end - 1] === after[after.length - end - 1]) end++
  return [{ from: start, to: before.length - end, insert: after.slice(start, after.length - end) }]
}
export function mapDocument(panes: Pane[], buffer: Buffer | undefined, before: string, after: string) {
  const changes = ChangeSet.of(edits(before, after), before.length)
  const doc = Text.of(after.split('\n'))
  if (buffer)
    for (const pane of panes) {
      const saved = pane.positions.get(buffer)
      const view = pane.viewBuffer === buffer ? pane.view : undefined
      const state = view?.state ?? saved?.state
      if (!state) continue
      const scroll = (view?.scrollSnapshot() ?? saved?.scroll)?.map(changes)
      const tx = state.update({
        changes,
        selection: state.selection.map(changes, 1),
        annotations: [mirrored.of(true), Transaction.addToHistory.of(false)],
        effects: view ? scroll : undefined,
        // External reload also updates read-only buffers.
        filter: false,
      })
      if (view) view.dispatch(tx)
      else if (saved) {
        saved.state = tx.state
        saved.scroll = scroll
      }
    }
  return { changes, doc }
}
