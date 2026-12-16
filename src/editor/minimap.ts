import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { highlightTree } from '@lezer/highlight'
import { highlight } from './extensions'

// A single canvas for the preview. Scrolling only moves the viewport indicator.
export const minimap = ViewPlugin.fromClass(
  class {
    dom = document.createElement('div')
    canvas = document.createElement('canvas')
    thumb = document.createElement('div')
    observer = new ResizeObserver(() => this.schedule())
    frame = 0
    constructor(readonly view: EditorView) {
      this.dom.className = 'minimap'
      this.dom.setAttribute('aria-hidden', 'true')
      this.dom.append(this.canvas, this.thumb)
      view.dom.append(this.dom)
      view.scrollDOM.addEventListener('scroll', this.scroll)
      this.dom.addEventListener('pointerdown', this.jump)
      this.observer.observe(this.dom)
      this.schedule()
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.geometryChanged || syntaxTree(u.startState) !== syntaxTree(u.state))
        this.schedule()
    }
    schedule() {
      cancelAnimationFrame(this.frame)
      this.frame = requestAnimationFrame(() => this.draw())
    }
    jump = (e: PointerEvent) => {
      e.preventDefault()
      const move = (event: PointerEvent) => {
        const y = event.clientY - this.dom.getBoundingClientRect().top
        const scroller = this.view.scrollDOM
        scroller.scrollTop =
          (y / this.canvas.clientHeight) * scroller.scrollHeight - scroller.clientHeight / 2
      }
      move(e)
      this.dom.setPointerCapture(e.pointerId)
      this.dom.onpointermove = move
      this.dom.onlostpointercapture = () => (this.dom.onpointermove = null)
    }
    scroll = () => {
      const { scrollTop, scrollHeight, clientHeight } = this.view.scrollDOM
      const scale = this.canvas.clientHeight / Math.max(1, scrollHeight)
      this.thumb.style.transform = 'translateY(' + scrollTop * scale + 'px)'
      this.thumb.style.height = Math.max(7, scale * clientHeight) + 'px'
    }
    draw() {
      const width = this.dom.clientWidth,
        height = this.dom.clientHeight
      if (!width || !height) return
      const state = this.view.state,
        doc = state.doc
      const h = Math.min(height, doc.lines * 3)
      const ratio = window.devicePixelRatio
      this.canvas.width = width * ratio
      this.canvas.height = h * ratio
      this.canvas.style.height = h + 'px'
      const ctx = this.canvas.getContext('2d')!
      ctx.scale(ratio, ratio)
      const style = getComputedStyle(this.dom)
      const step = h / doc.lines,
        row = Math.max(1, Math.floor(0.85 / step))
      const spans: { start: number; end: number; color: string }[] = []
      if (doc.length < 120000)
        highlightTree(syntaxTree(state), highlight, (start, end, cls) => {
          spans.push({
            start,
            end,
            color: style.getPropertyValue('--' + cls.split(' ')[0]) || style.color,
          })
        })
      let token = 0
      for (let i = 1; i <= doc.lines; i += row) {
        const line = doc.line(i)
        for (let j = 0; j < Math.min(line.length, 90); j++) {
          if (/\s/.test(line.text[j])) continue
          const pos = line.from + j
          while (token < spans.length && spans[token].end <= pos) token++
          const span = spans[token]
          ctx.fillStyle = span && span.start <= pos ? span.color : style.color
          ctx.fillRect(4 + j * 1.3, (i - 1) * step, 1.05, Math.min(step * row, 1.65))
        }
      }
      this.scroll()
    }
    destroy() {
      this.observer.disconnect()
      cancelAnimationFrame(this.frame)
      this.view.scrollDOM.removeEventListener('scroll', this.scroll)
      this.dom.remove()
    }
  },
)

export function minimapRefresh(view: EditorView) {
  view.plugin(minimap)?.schedule()
}
