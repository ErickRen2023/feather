import type { Location } from '../language/model'
export const PAGE = 80
export const defaults = {
  sensitive: false,
  word: false,
  regex: false,
  open: false,
  directory: '',
  include: '',
  exclude: '',
  ignored: false,
}
export type Options = typeof defaults
export type Target = { path: string; hash: string; skip: number }
export type Request = Options & { query: string; buffers: Record<string, string>; targets?: Target[] }
export type Hit = Omit<Location, 'path'> & {
  line: number
  column: number
  before: string
  matched: string
  after: string
}
export type Group = { path: string; hash: string; count: number; hits: Hit[] }
export type Batch = {
  files: Group[]
  scanned: number
  binary: number
  large: number
  failed: number
  errors: string[]
  done: boolean
}
export const empty = (): Batch => ({
  files: [],
  scanned: 0,
  binary: 0,
  large: 0,
  failed: 0,
  errors: [],
  done: false,
})

export async function fingerprint(text: string) {
  const bytes = new TextEncoder().encode(text)
  if (!crypto.subtle) {
    // Insecure HTTP previews have no WebCrypto. Both the worker and the
    // main thread use the same change detector in that environment.
    let hash = 0
    for (const b of bytes) hash = (Math.imul(hash, 31) + b) >>> 0
    return text.length + '-' + hash
  }
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

// File summaries retain counts only. Reconstruct a bounded page from them,
// even when the page begins halfway through a single file.
export function pageTargets(groups: Group[], offset: number) {
  const list: Target[] = []
  let remaining = PAGE
  for (const { count, path, hash } of groups) {
    if (offset >= count) {
      offset -= count
      continue
    }
    list.push({ path, hash, skip: offset })
    remaining -= count - offset
    if (remaining <= 0) break
    offset = 0
  }
  return list
}
