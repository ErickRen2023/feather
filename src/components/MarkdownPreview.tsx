import { tr } from '../i18n'
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import MarkdownIt from 'markdown-it'
import { syncScroll } from '../editor/markdownScroll'
import { normalize } from '../language/links/document'
import { family, parent } from '../language/model'
import type { Pane } from '../workspace/layout'
import { MAX_SIZE } from '../workspace/storage'
import type { Workbench } from '../workspace/workbench'
import './markdown.css'

const md = new MarkdownIt({ html: false, linkify: false })
const escape = md.utils.escapeHtml
// Opening a project should never contact an image host or navigate the IDE webview.
md.renderer.rules.image = (tokens, i) => {
  const token = tokens[i]
  const alt = escape(token.content)
  const url = String(token.attrGet('src') ?? '')
  if (/^data:image\/(?:png|gif|jpeg|webp);base64,/i.test(url))
    return '<img alt="' + alt + '" src="' + escape(url) + '">'
  if (isRelative(url) && /\.(png|jpe?g|webp|gif)(?:[?#]|$)/i.test(url))
    return '<img alt="' + alt + '" data-src="' + escape(url) + '">'
  return '<span class="md-image" title="' + escape(url) + '">' + (alt || escape(url)) + '</span>'
}

function isRelative(href: string) {
  return !!href && !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(href)
}
function localFile(path: string, href: string) {
  if (!isRelative(href)) return
  // URL resolution silently clamps excess ".." segments to the project root.
  const [target] = href.split(/[?#]/, 1)
  try {
    return target ? normalize(parent(path), decodeURIComponent(target)) : path
  } catch {
    return undefined
  }
}

function render(text: string) {
  const env = {}
  const tokens = md.parse(text, env)
  for (const token of tokens) {
    if (token.map && token.type !== 'inline' && token.nesting !== -1)
      token.attrSet('data-line', String(token.map[0] + 1))
    for (const child of token.children ?? []) {
      if (child.type !== 'link_open') continue
      child.attrSet('data-link', String(child.attrGet('href') ?? ''))
      child.attrSet('href', '#')
    }
  }
  return { __html: md.renderer.render(tokens, md.options, env) }
}

type Props = {
  group: Pane
  wb: Workbench
  text: string
  path: string
  sync: boolean
  previewOnly: boolean
}
export default function MarkdownPreview({ group, wb, text, path, sync, previewOnly }: Props) {
  const pane = useRef<HTMLDivElement>(null)
  const deferred = useDeferredValue(text)
  const html = useMemo(() => render(deferred), [deferred])
  useLayoutEffect(() => {
    if (group.view && sync) return syncScroll(group.view, pane.current!)
  }, [group, sync, html])
  const state = group.view?.state
  const targetLine =
    previewOnly && state && group.viewBuffer?.path === path
      ? state.doc.lineAt(state.selection.main.from).number
      : undefined
  useLayoutEffect(() => {
    if (!targetLine) return
    pane.current?.querySelector('[data-line="' + targetLine + '"]')?.scrollIntoView({ block: 'start' })
  }, [targetLine, html])
  const project = wb.project
  useEffect(() => {
    const read = project.readImage
    const root = pane.current
    if (!read || !root || project.single) return
    const images = root.querySelectorAll<HTMLImageElement>('img[data-src]')
    if (!images.length) return
    const files = new Set(
      project.entries.filter((e) => !e.folder && e.size <= MAX_SIZE).map((e) => e.path),
    )
    const loaded = new Map<string, Promise<string>>()
    let active = true
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const img = entry.target as HTMLImageElement
          observer.unobserve(img)
          const file = localFile(path, img.dataset.src!)
          if (!file || !files.has(file)) continue
          let result = loaded.get(file)
          if (!result) {
            result = read(file).then((blob) => URL.createObjectURL(blob))
            loaded.set(file, result)
          }
          void result
            .then((url) => {
              if (active) img.src = url
            })
            .catch(() => {})
        }
      },
      { root, rootMargin: '200px' },
    )
    images.forEach((img) => observer.observe(img))
    return () => {
      active = false
      observer.disconnect()
      for (const result of loaded.values())
        void result.then((url) => URL.revokeObjectURL(url)).catch(() => {})
    }
  }, [html, path, project])
  function origin(link: HTMLAnchorElement, href: string) {
    // Preview clicks don't move the editor caret. Back should still land at
    // the clicked link, even when the caret was in a different paragraph.
    const line = Number(link.closest<HTMLElement>('[data-line]')?.dataset.line)
    const doc = group.view?.state.doc
    if (!doc || !line || line > doc.lines || deferred !== text) return
    const block = doc.line(line)
    const from = block.from + Math.max(0, block.text.indexOf(href))
    return { path, from, to: from, pane: group.id }
  }
  function open(link: HTMLAnchorElement) {
    const href = link.dataset.link || ''
    const file = localFile(path, href)
    if (file && (file === path || wb.project.entries.some((e) => !e.folder && e.path === file))) {
      const hash = href.indexOf('#')
      const fragment = hash < 0 ? '' : decodeURIComponent(href.slice(hash + 1))
      const target =
        fragment && family(file) === 'md' ? { fragment, origin: origin(link, href) } : undefined
      void wb.open(file, target, true, group)
      return
    }
    wb.alert(href)
  }
  return (
    <div
      className="markdown-preview"
      aria-label={tr('markdown.title')}
      role="region"
      ref={pane}
      tabIndex={0}
      onClick={(e) => {
        const link = (e.target as Element).closest('a')
        if (!link) return
        e.preventDefault()
        try {
          open(link)
        } catch {
          wb.alert(tr('markdown.link'))
        }
      }}
    >
      <article dangerouslySetInnerHTML={html} />
    </div>
  )
}
