import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { Buffer } from './workbench'

let serial = 0
export type Edge = 'left' | 'right' | 'top' | 'bottom'
export type Pane = {
  id: number
  tabs: Buffer[]
  active?: Buffer
  view?: EditorView
  viewBuffer?: Buffer
  positions: Map<
    Buffer,
    { state: EditorState; scroll: ReturnType<EditorView['scrollSnapshot']> | undefined }
  >
}
export type Layout =
  | Pane
  | {
      id: number
      axis: 'row' | 'column'
      ratio: number
      first: Layout
      second: Layout
    }

// A pixel offset applied before the new view measures its lines can drift.
export function editorPosition(view: EditorView) {
  return { state: view.state, scroll: view.scrollSnapshot() }
}

export function pane(b?: Buffer): Pane {
  return { id: ++serial, tabs: b ? [b] : [], active: b, positions: new Map() }
}
export function leaves(tree: Layout): Pane[] {
  return 'tabs' in tree ? [tree] : [...leaves(tree.first), ...leaves(tree.second)]
}
export function split(tree: Layout, target: Pane, added: Pane, edge: Edge): Layout {
  if (tree === target) {
    const before = edge === 'left' || edge === 'top'
    return {
      id: ++serial,
      axis: edge === 'left' || edge === 'right' ? 'row' : 'column',
      ratio: 0.5,
      first: before ? added : target,
      second: before ? target : added,
    }
  }
  return 'tabs' in tree
    ? tree
    : {
        ...tree,
        first: split(tree.first, target, added, edge),
        second: split(tree.second, target, added, edge),
      }
}
export function prune(tree: Layout): Layout | undefined {
  if ('tabs' in tree) return tree.tabs.length ? tree : undefined
  const first = prune(tree.first),
    second = prune(tree.second)
  return first && second ? { ...tree, first, second } : (first ?? second)
}
export function detach(group: Pane, tabs: Buffer[]) {
  const index = group.tabs.indexOf(group.active!)
  const keep = group.tabs.slice(0, index).filter((b) => !tabs.includes(b)).length
  group.tabs = group.tabs.filter((b) => !tabs.includes(b))
  if (group.active && tabs.includes(group.active))
    group.active = group.tabs[Math.min(keep, group.tabs.length - 1)]
  for (const tab of tabs) group.positions.delete(tab)
}
