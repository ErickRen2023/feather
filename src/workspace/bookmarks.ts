import type { ChangeSet, Text } from '@codemirror/state'
import type { Storage } from './storage'
import type { Location } from '../language/model'

export const bookmarkDigits = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0] as const
export type BookmarkDigit = (typeof bookmarkDigits)[number]
export type Bookmark = Location & { line: number; digit?: BookmarkDigit }

function key(project: Storage) {
  return 'feather.bookmarks.' + project.bookmarkId
}
export function readBookmarks(project: Storage): Bookmark[] {
  if (!project.bookmarkId) return []
  try {
    const files = new Set(project.entries.filter((e) => !e.folder).map((e) => e.path))
    const data = JSON.parse(localStorage.getItem(key(project)) || '[]') as Bookmark[]
    const available = new Set(bookmarkDigits)
    return data
      .filter((m) => files.has(m.path) && Number.isInteger(m.line) && m.line > 0)
      .map(({ path, line, digit }) => ({
        path,
        line,
        from: 0,
        to: 0,
        digit: digit !== undefined && available.delete(digit) ? digit : undefined,
      }))
  } catch {
    return []
  }
}
export function persistBookmarks(project: Storage, marks: Bookmark[]) {
  if (!project.bookmarkId) return
  try {
    localStorage.setItem(
      key(project),
      JSON.stringify(marks.map(({ path, line, digit }) => ({ path, line, digit }))),
    )
  } catch {
    /* Retain session bookmarks if the browser has no storage. */
  }
}
export function remapBookmarks(marks: Bookmark[], path: string, doc: Text, changes?: ChangeSet) {
  const seen = new Map<number, Bookmark>()
  let moved = false
  const result = marks.filter((mark) => {
    if (mark.path !== path) return true
    const row = changes
      ? doc.lineAt(changes.mapPos(mark.from, 1))
      : doc.line(Math.min(doc.lines, mark.line))
    if (mark.line !== row.number || mark.from !== row.from) moved = true
    mark.line = row.number
    mark.from = mark.to = row.from
    const previous = seen.get(row.from)
    if (previous) {
      previous.digit ??= mark.digit
      return false
    }
    seen.set(row.from, mark)
    return true
  })
  return moved || result.length !== marks.length ? result : marks
}
export function orderMarks(a: Bookmark, b: Bookmark) {
  return a.path.localeCompare(b.path) || a.line - b.line
}
