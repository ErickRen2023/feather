import type { EditorView } from '@codemirror/view'

type Anchor = [number, number]

// Interpolate within a block. A long fenced block and a heading can have very
// different heights in source and preview, so a single scroll percentage drifts.
export function mapScroll(anchors: Anchor[], position: number, from: 0 | 1) {
  let lo = 0,
    hi = anchors.length - 1
  const to = from === 0 ? 1 : 0
  while (hi - lo > 1) {
    const mid = (hi + lo) >> 1
    if (position < anchors[mid][from]) hi = mid
    else lo = mid
  }
  const a = anchors[lo],
    b = anchors[hi]
  const fraction = (position - a[from]) / (b[from] - a[from])
  return a[to] + Math.max(0, Math.min(1, fraction)) * (b[to] - a[to])
}

function measure(view: EditorView, preview: HTMLElement): Anchor[] {
  const source = view.scrollDOM
  const maxA = source.scrollHeight - source.clientHeight
  const maxB = preview.scrollHeight - preview.clientHeight
  if (maxA <= 0 || maxB <= 0) return []
  const anchors: Anchor[] = [[0, 0]]
  const origin = preview.getBoundingClientRect().top - preview.scrollTop
  const { doc } = view.state
  const padding = view.documentPadding.top
  for (const element of preview.querySelectorAll<HTMLElement>('[data-line]')) {
    const line = Number(element.dataset.line)
    if (line < 2 || line > doc.lines) continue
    const x = view.lineBlockAt(doc.line(line).from).top + padding
    const y = element.getBoundingClientRect().top - origin
    if (x >= maxA || y >= maxB) break
    const [prevX, prevY] = anchors[anchors.length - 1]
    if (x > prevX && y > prevY) anchors.push([x, y])
  }
  anchors.push([maxA, maxB])
  return anchors
}

export function syncScroll(view: EditorView, preview: HTMLElement) {
  const source = view.scrollDOM
  const panes = [source, preview]
  let anchors: Anchor[] = []
  let frame = 0
  let driver: 0 | 1 = 0
  let measuredHeight = 0
  let lastSourceTop = source.scrollTop
  function reflowing() {
    const delta = Math.abs(source.scrollHeight - measuredHeight)
    return delta > 0 && Math.abs(source.scrollTop - lastSourceTop) <= delta + 1
  }
  // Ignore only our own matching scroll event. A wheel gesture on the other
  // side can take over immediately, including before the next animation frame.
  const expected = new Map<HTMLElement, number>()
  function align(from: 0 | 1) {
    if (!anchors.length) return
    const dest = panes[1 - from]
    const y = mapScroll(anchors, panes[from].scrollTop, from)
    if (Math.abs(dest.scrollTop - y) >= 0.5) {
      dest.scrollTop = y
      expected.set(dest, dest.scrollTop)
    }
    lastSourceTop = source.scrollTop
  }
  function scroll(event: Event) {
    const el = event.currentTarget as HTMLElement
    const synthetic = expected.get(el)
    expected.delete(el)
    if (synthetic !== undefined && Math.abs(synthetic - el.scrollTop) < 1) return
    // CodeMirror estimates offscreen wrapped lines, then corrects scrollTop
    // when they enter the viewport. Keep the preview in control during that reflow.
    if (el === source && driver === 1 && reflowing()) {
      refresh()
      return
    }
    driver = el === source ? 0 : 1
    align(driver)
  }
  function refresh() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      // A direct jump (scrollbar or keyboard) can arrive before its scroll event.
      if (driver === 1 && source.scrollTop !== lastSourceTop && !reflowing()) driver = 0
      anchors = measure(view, preview)
      measuredHeight = source.scrollHeight
      align(driver)
    })
  }
  const size = new ResizeObserver(refresh)
  for (const el of [source, view.contentDOM, preview, preview.firstElementChild!]) size.observe(el)
  for (const el of panes) el.addEventListener('scroll', scroll, { passive: true })
  refresh()
  return () => {
    cancelAnimationFrame(frame)
    size.disconnect()
    for (const el of panes) el.removeEventListener('scroll', scroll)
  }
}
