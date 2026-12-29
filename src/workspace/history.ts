import { Annotation, type ChangeSet, type EditorState, type Text } from '@codemirror/state'
import type { Location } from '../language/model'

export const navigating = Annotation.define<boolean>()
export const mirrored = Annotation.define<boolean>()
export type Place = Location & { pane?: number }
export function place(path: string, state: EditorState, pane: number): Place {
  const { anchor, head } = state.selection.main
  return { path, from: anchor, to: head, pane }
}
function same(a: Place | undefined, b: Place) {
  return a?.path === b.path && a.pane === b.pane && a.from === b.from && a.to === b.to
}
export class CaretHistory {
  past: Place[] = []
  future: Place[] = []
  edits: Place[] = []
  private lastKey = 0
  private push(stack: Place[], p: Place) {
    if (!same(stack.at(-1), p)) stack.push({ ...p })
    if (stack.length > 200) stack.shift()
  }
  record(source: Place | undefined, keyboard = false) {
    if (!source) return
    const now = Date.now()
    if (!keyboard || now - this.lastKey > 450) this.push(this.past, source)
    this.lastKey = keyboard ? now : 0
    this.future = []
  }
  step(current?: Place, forward = false) {
    this.lastKey = 0
    const stack = forward ? this.future : this.past
    let next = stack.pop()
    while (next && current && same(next, current)) next = stack.pop()
    if (next && current) this.push(forward ? this.past : this.future, current)
    return next
  }
  contains(path: string) {
    return [this.past, this.future, this.edits].some((stack) => stack.some((p) => p.path === path))
  }
  forget(path: string) {
    this.past = this.past.filter((p) => p.path !== path)
    this.future = this.future.filter((p) => p.path !== path)
    this.edits = this.edits.filter((p) => p.path !== path)
  }
  rename(path: string, next: string) {
    for (const stack of [this.past, this.future, this.edits])
      for (const p of stack) if (p.path === path) p.path = next
  }
  remap(path: string, changes: ChangeSet) {
    for (const stack of [this.past, this.future, this.edits]) {
      for (const p of stack) {
        if (p.path !== path) continue
        p.from = changes.mapPos(Math.min(changes.length, p.from), 1)
        p.to = changes.mapPos(Math.min(changes.length, p.to), 1)
      }
    }
  }
  edited(path: string, changes: ChangeSet, doc: Text, next: Place) {
    this.remap(path, changes)
    const old = this.edits.at(-1)
    if (old?.path === path && doc.lineAt(old.to).number === doc.lineAt(next.to).number) this.edits.pop()
    this.push(this.edits, next)
    this.future = []
  }
}
