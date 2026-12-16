import { useEffectEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Check, Undo2 } from 'lucide-react'
import { Compartment, EditorState, type Extension } from '@codemirror/state'
import { EditorView, lineNumbers, Decoration, keymap } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, undo } from '@codemirror/commands'
import { MergeView, goToNextChunk, goToPreviousChunk } from '@codemirror/merge'
import { colors } from '../editor/extensions'
import { pluginFor } from '../language/plugins'
import type { Diff } from '../workspace/git'
import { conflicts, markedConflict, encodeMerge, unix } from '../workspace/conflicts'
import { Tool } from './Icons'

function useSyntax(path: string) {
  const [language, setLanguage] = useState<Extension>([])
  useEffect(() => {
    let live = true
    pluginFor(path)
      ?.load()
      .then((lang) => {
        if (live) setLanguage(lang)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [path])
  return language
}
const basic = [lineNumbers(), colors, EditorView.lineWrapping]
const readOnly = [...basic, EditorState.readOnly.of(true), EditorView.editable.of(false)]
export function Comparison({ diff, path, labels }: { diff: Diff; path: string; labels: string[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const merge = useRef<MergeView | null>(null)
  const language = useSyntax(path)
  const [count, setCount] = useState(0)
  const [compact, setCompact] = useState(false)
  useLayoutEffect(() => {
    const config = (text: string | null) => ({ doc: unix(text), extensions: [readOnly, language] })
    const pair = new MergeView({
      a: config(diff.left),
      b: config(diff.right),
      parent: ref.current!,
      collapseUnchanged: compact ? { margin: 4, minSize: 9 } : undefined,
    })
    merge.current = pair
    setCount(pair.chunks.length)
    if (pair.chunks.length) {
      const start = Math.min(pair.b.state.doc.length, pair.chunks[0].fromB)
      pair.b.dispatch({
        selection: { anchor: start },
        effects: EditorView.scrollIntoView(start, { y: 'center' }),
      })
    }
    return () => {
      pair.destroy()
      merge.current = null
    }
  }, [diff, language, compact])
  return (
    <>
      <div className="git-tools">
        <small>{count} 处差异</small>
        <Tool
          icon={ArrowUp}
          label="上一处差异"
          disabled={!count}
          onClick={() => {
            if (merge.current) goToPreviousChunk(merge.current.b)
          }}
        />
        <Tool
          icon={ArrowDown}
          label="下一处差异"
          disabled={!count}
          onClick={() => {
            if (merge.current) goToNextChunk(merge.current.b)
          }}
        />
        <div className="spacer" />
        <label>
          <input type="checkbox" checked={compact} onChange={(e) => setCompact(e.target.checked)} />
          折叠未修改行
        </label>
      </div>
      <div className="compare-labels">
        <span>
          {labels[0]}
          {diff.left === null ? ' · 文件不存在' : ''}
        </span>
        <span>
          {labels[1]}
          {diff.right === null ? ' · 文件不存在' : ''}
        </span>
      </div>
      <div ref={ref} className="git-code git-compare" />
    </>
  )
}
const syntax = new Compartment()
const focusBlock = new Compartment()
// Locate the matching text in each independently versioned document. The line
// estimate disambiguates repeated fragments and provides a fallback for deletes.
function showFragment(view: EditorView | null, fragment: string | undefined, line: number) {
  if (!view) return
  const { doc } = view.state
  const near = doc.line(Math.min(doc.lines, Math.max(1, line))).from
  const rows = []
  let pos = near
  if (fragment) {
    const text = doc.toString()
    const before = text.lastIndexOf(fragment, near)
    const after = text.indexOf(fragment, near)
    const match = before === -1 ? after : after === -1 || near - before <= after - near ? before : after
    if (match >= 0) {
      pos = match
      const first = doc.lineAt(pos).number
      const last = doc.lineAt(pos + fragment.length - 1).number
      const mark = Decoration.line({ class: 'conflict-fragment' })
      for (let n = first; n <= Math.min(last, first + 1000); n++) rows.push(mark.range(doc.line(n).from))
    }
  }
  view.dispatch({
    effects: [
      focusBlock.reconfigure(EditorView.decorations.of(Decoration.set(rows))),
      EditorView.scrollIntoView(pos, { y: 'center' }),
    ],
  })
}
const markerHighlight = EditorView.decorations.compute(['doc'], (state) => {
  const ranges = []
  for (let i = 1; i <= state.doc.lines; i++) {
    const row = state.doc.line(i)
    if (/^(<{7,}|>{7,}|\|{7,}|={7,})( |$)/.test(row.text))
      ranges.push(Decoration.line({ class: 'marker-line' }).range(row.from))
  }
  return Decoration.set(ranges)
})
type CodeProps = {
  text: string
  title: string
  language: Extension
  change?: (value: string) => void
  editor?: React.MutableRefObject<EditorView | null>
}
function Code({ text, title, language, change, editor }: CodeProps) {
  const ref = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const listener = useRef(change)
  listener.current = change
  useLayoutEffect(() => {
    const cm = new EditorView({
      parent: ref.current!,
      doc: unix(text),
      extensions: [
        change
          ? [
              basic,
              history(),
              markerHighlight,
              keymap.of([...historyKeymap, ...defaultKeymap]),
              EditorView.updateListener.of((u) => {
                if (u.docChanged) listener.current?.(u.state.doc.toString())
              }),
            ]
          : readOnly,
        focusBlock.of([]),
        syntax.of(language),
        EditorView.contentAttributes.of({ 'aria-label': title, spellcheck: 'false' }),
      ],
    })
    view.current = cm
    if (editor) editor.current = cm
    return () => {
      cm.destroy()
      view.current = null
      if (editor) editor.current = null
    }
  }, [text, title, editor])
  useEffect(() => {
    view.current?.dispatch({ effects: syntax.reconfigure(language) })
  }, [language])
  return (
    <div className="merge-pane">
      <div className="merge-pane-label">{title}</div>
      <div ref={ref} />
    </div>
  )
}
type ConflictProps = {
  diff: Diff
  path: string
  busy: boolean
  apply: (result: string | null) => void
  dirty: (value: boolean) => void
}
export function ConflictEditor({ diff, path, apply, busy, dirty }: ConflictProps) {
  const initial = diff.work ?? diff.left ?? diff.right ?? ''
  const [text, setText] = useState(unix(initial))
  const [idx, setIndex] = useState(0)
  const [base, showBase] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const language = useSyntax(path)
  const editor = useRef<EditorView | null>(null)
  const ours = useRef<EditorView | null>(null)
  const theirs = useRef<EditorView | null>(null)
  const blocks = useMemo(() => conflicts(text), [text])
  const index = Math.min(idx, blocks.length - 1)
  const block = blocks[index]
  const unresolved = markedConflict(text)
  function align(i: number) {
    const v = editor.current
    if (!v) return
    const current = blocks[i]
    if (!current) {
      for (const side of [ours.current, theirs.current])
        side?.dispatch({ effects: focusBlock.reconfigure([]) })
      return
    }
    const line = v.state.doc.lineAt(current.from).number
    showFragment(ours.current, base ? current.base : current.left, line)
    showFragment(theirs.current, current.right, line)
  }
  function update(value: string) {
    setText(value)
    dirty(value !== unix(initial))
  }
  function go(n: number, focus = true) {
    const v = editor.current
    if (!v || !blocks.length) return
    const i = (n + blocks.length) % blocks.length
    setIndex(i)
    align(i)
    const pos = blocks[i].from
    v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) })
    if (focus) v.focus()
  }
  useEffect(() => {
    if (blocks.length) go(Math.min(idx, blocks.length - 1), false)
    else align(-1)
  }, [blocks.length])
  useEffect(() => {
    align(index)
  }, [base])
  const reframe = useEffectEvent(() => {
    const view = editor.current
    if (!view || !block) return
    align(index)
    // Keep the active conflict on screen when wrapping changes in a narrow window.
    if (view.state.selection.main.head === block.from) {
      view.dispatch({ effects: EditorView.scrollIntoView(block.from, { y: 'center' }) })
    }
  })
  useEffect(() => {
    const side = ours.current?.dom
    if (!side) return
    let frame = 0
    const size = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(reframe)
    })
    size.observe(side)
    return () => {
      cancelAnimationFrame(frame)
      size.disconnect()
    }
  }, [base])
  function replace(insert: string, all = false) {
    const v = editor.current
    if (!v) return
    const from = all ? 0 : block.from,
      to = all ? v.state.doc.length : block.to
    v.dispatch({
      changes: { from, to, insert: unix(insert) },
      selection: { anchor: from },
      scrollIntoView: true,
      userEvent: 'input',
    })
    v.focus()
  }
  return (
    <>
      <div className="git-tools conflict-tools">
        <strong>
          {blocks.length
            ? '冲突 ' + (index + 1) + ' / ' + blocks.length
            : unresolved
              ? '请检查冲突标记'
              : '可保存合并结果'}
        </strong>
        <Tool icon={ArrowUp} label="上一处冲突" disabled={!block} onClick={() => go(index - 1)} />
        <Tool icon={ArrowDown} label="下一处冲突" disabled={!block} onClick={() => go(index + 1)} />
        <button disabled={!block} onClick={() => replace(block.left)}>
          接受当前
        </button>
        <button disabled={!block} onClick={() => replace(block.right)}>
          接受传入
        </button>
        <button disabled={!block} onClick={() => replace(block.left + block.right)}>
          保留双方
        </button>
        {block?.base !== undefined && <button onClick={() => replace(block.base!)}>接受基线</button>}
        <Tool
          icon={Undo2}
          label="撤销合并编辑"
          onClick={() => {
            if (editor.current) undo(editor.current)
          }}
        />
      </div>
      <div className="git-code merge-layout">
        <Code
          editor={ours}
          title={base ? '共同祖先' : '当前版本 · Ours'}
          text={(base ? diff.base : diff.left) ?? '文件已删除'}
          language={language}
        />
        <Code
          title="合并结果 · 可编辑"
          text={initial}
          language={language}
          editor={editor}
          change={update}
        />
        <Code
          editor={theirs}
          title="传入版本 · Theirs"
          text={diff.right ?? '文件已删除'}
          language={language}
        />
      </div>
      <div className="git-tools conflict-actions">
        <button disabled={diff.base === null} onClick={() => showBase(!base)}>
          {base ? '显示当前版本' : '查看共同祖先'}
        </button>
        {diff.left !== null && <button onClick={() => replace(diff.left!, true)}>全部采用当前</button>}
        {diff.right !== null && <button onClick={() => replace(diff.right!, true)}>全部采用传入</button>}
        {(diff.left === null || diff.right === null) && (
          <button
            className="danger"
            disabled={busy}
            onClick={() => (deleting ? apply(null) : setDeleting(true))}
          >
            {deleting ? '确认删除并暂存' : '接受删除'}
          </button>
        )}
        <div className="spacer" />
        <button
          className="primary"
          disabled={busy || unresolved}
          onClick={() => apply(encodeMerge(text, initial))}
        >
          <Check size={14} />
          保存并标记已解决
        </button>
      </div>
    </>
  )
}
