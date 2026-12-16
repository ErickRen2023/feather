import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import type { Pane } from '../workspace/layout'
import type { Workbench } from '../workspace/workbench'
import {
  keyStroke,
  lookup,
  mouseButtons,
  stroke,
  strokeLabel,
  wheelCode,
  withoutWheelZoom,
  type Action,
  type Keymap,
} from './keymap'

type Props = {
  wb: Workbench
  keymap: Keymap
  wheelZoom: boolean
  blocked: boolean
  run: (action: Action, pos?: number, pane?: Pane) => boolean
  escape: () => boolean
}
export function useShortcuts({ wb, keymap: saved, wheelZoom, blocked, run, escape }: Props) {
  const keymap = useMemo(() => (wheelZoom ? saved : withoutWheelZoom(saved)), [saved, wheelZoom])
  const first = useRef<{ stroke: string; pos?: number } | null>(null)
  const timer = useRef(0)
  const [pending, setPending] = useState('')
  function reset() {
    window.clearTimeout(timer.current)
    first.current = null
    setPending('')
  }
  useEffect(() => {
    reset()
  }, [keymap, blocked, wb.active])
  const handle = useEffectEvent((input: string, event: Event, point?: MouseEvent) => {
    if (!input) return false
    if (input === 'Escape') {
      const consumed = first.current || escape()
      reset()
      if (!consumed) return false
    } else {
      if (blocked) return false
      if (first.current && event instanceof KeyboardEvent && event.repeat) {
        event.preventDefault()
        event.stopPropagation()
        return true
      }
      const match = lookup(keymap, input, first.current?.stroke)
      const result = match ?? (first.current ? lookup(keymap, input) : undefined)
      if (!result) {
        if (first.current) reset()
        return false
      }
      // For a click followed by a key, honor the original click rather than the
      // caret left in the editor. A second pointer gesture picks its own target.
      const needsPoint =
        result === 'prefix' ||
        result === 'bookmark' ||
        result === 'related' ||
        result === 'copyReference' ||
        result === 'copyLine' ||
        result === 'copyAbsolute' ||
        result === 'definition' ||
        result === 'references'
      const pos =
        needsPoint && point && Number.isFinite(point.clientX) && Number.isFinite(point.clientY)
          ? (wb.editor?.posAtCoords({ x: point.clientX, y: point.clientY }) ?? undefined)
          : match
            ? first.current?.pos
            : undefined
      if (first.current) reset()
      if (result === 'prefix') {
        first.current = { stroke: input, pos }
        setPending(strokeLabel(input))
        timer.current = window.setTimeout(reset, 2200)
      } else {
        const host =
          point?.target instanceof Element ? point.target.closest<HTMLElement>('[data-pane]') : null
        const pane = host ? wb.panes.find((p) => p.id === Number(host.dataset.pane)) : undefined
        if (!run(result, pos, pane)) return false
      }
    }
    event.preventDefault()
    event.stopPropagation()
    return true
  })
  const bound = useEffectEvent(
    (input: string) => !blocked && lookup(keymap, input, first.current?.stroke),
  )
  useEffect(() => {
    const inEditor = (e: Event) =>
      e.target instanceof Element &&
      !!e.target.closest('.editor .cm-scroller') &&
      !e.target.closest('.cm-tooltip,.cm-panel')
    function key(e: KeyboardEvent) {
      handle(keyStroke(e), e)
    }
    let suppressMenu = false
    function down(e: MouseEvent) {
      suppressMenu = false
      if (!inEditor(e) || !mouseButtons[e.button]) return
      const input = stroke(e, mouseButtons[e.button])
      if (!bound(input)) return
      if (e.button === 0) {
        // Leave the original selection intact until the click is confirmed.
        e.preventDefault()
        e.stopPropagation()
      } else suppressMenu = handle(input, e, e)
    }
    function click(e: MouseEvent) {
      if (inEditor(e) && e.button === 0) handle(stroke(e, 'MouseLeft'), e, e)
    }
    function context(e: MouseEvent) {
      if (!suppressMenu || !inEditor(e)) return
      e.preventDefault()
      e.stopPropagation()
      suppressMenu = false
    }
    function force(e: Event) {
      if (!inEditor(e)) return
      const mouse = e as MouseEvent
      const input = stroke(mouse, 'ForceTouch')
      if (e.type === 'webkitmouseforcewillbegin') {
        if (bound(input)) e.preventDefault()
      } else handle(input, e, mouse)
    }
    let lastWheel = 0,
      lastInput = ''
    function wheel(e: WheelEvent) {
      if (!inEditor(e) || (!e.deltaX && !e.deltaY)) return
      // Prevent WebView page zoom even when the editor zoom binding is turned off.
      if (e.metaKey || e.ctrlKey) e.preventDefault()
      const input = stroke(e, wheelCode(e))
      const action = bound(input)
      // One trackpad movement can produce dozens of tiny, inertial events.
      if (
        action &&
        input === lastInput &&
        e.deltaMode === 0 &&
        Math.max(Math.abs(e.deltaX), Math.abs(e.deltaY)) < 50 &&
        e.timeStamp - lastWheel < 85
      ) {
        e.preventDefault()
        e.stopPropagation()
        return
      }
      if (handle(input, e, e)) {
        lastInput = input
        lastWheel = e.timeStamp
      }
    }
    let scale = 1
    function gesture(e: Event) {
      if (!inEditor(e)) return
      const pinch = e as MouseEvent & { scale: number }
      if (!bound(stroke(pinch, 'PinchIn')) && !bound(stroke(pinch, 'PinchOut'))) return
      e.preventDefault()
      if (e.type === 'gesturestart') scale = 1
      else if (Math.abs(pinch.scale - scale) > 0.08) {
        handle(stroke(pinch, pinch.scale > scale ? 'PinchOut' : 'PinchIn'), e, pinch)
        scale = pinch.scale
      }
    }
    const listeners = new AbortController()
    const opts = { capture: true, passive: false, signal: listeners.signal }
    window.addEventListener('keydown', key, opts)
    window.addEventListener('mousedown', down, opts)
    window.addEventListener('click', click, opts)
    window.addEventListener('contextmenu', context, opts)
    window.addEventListener('wheel', wheel, opts)
    window.addEventListener('webkitmouseforcewillbegin', force, opts)
    window.addEventListener('webkitmouseforcedown', force, opts)
    window.addEventListener('gesturestart', gesture, opts)
    window.addEventListener('gesturechange', gesture, opts)
    window.addEventListener('blur', reset, { signal: listeners.signal })
    return () => {
      listeners.abort()
      window.clearTimeout(timer.current)
    }
  }, [])
  return pending
}
