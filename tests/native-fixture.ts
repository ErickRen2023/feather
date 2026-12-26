import { expect } from '@playwright/test'
import { mkdtempSync, writeFileSync, realpathSync, rmSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { nativeSession } from './desktop'

export type Hit = {
  path: string
  from: number
  to: number
  line: number
  column: number
  preview: string
}
export function fixture(
  language: string,
  files: Record<string, string>,
  special = true,
  env = process.env,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), special ? 'Feather tools 中文 # ' : 'Feather')))
  for (const [name, text] of Object.entries(files)) {
    const path = join(root, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  const session = nativeSession(root, undefined, env)
  const call = <T = unknown>(kind: string, params: object = {}, readingTrust = true) =>
    session.request<T>('reading_action', { request: { language, kind, ...params }, readingTrust })
  const query = (path: string, text: string, word: string, operation = 'definition', buffers = {}) =>
    call<Hit[]>('query', { operation, path, text, pos: text.lastIndexOf(word) + 1, buffers })
  const target = async (hits: Hit[], path: string | RegExp, word: string, decl: RegExp) => {
    const hit = hits.find((h) => (typeof path === 'string' ? h.path === path : path.test(h.path)))
    expect(hit, JSON.stringify(hits)).toBeDefined()
    const text = hit!.path.startsWith('external:/')
      ? await call<string>('open', { path: hit!.path })
      : readFileSync(join(root, hit!.path), 'utf8')
    expect(text.slice(hit!.from, hit!.to)).toBe(word)
    const line = text.split('\n')[hit!.line - 1]
    expect(line).toMatch(decl)
    expect(line.slice(hit!.column - 1, hit!.column - 1 + word.length)).toBe(word)
    return { path: hit!.path, text }
  }
  return {
    root,
    call,
    query,
    target,
    close: () => {
      session.close()
      rmSync(root, { recursive: true, force: true })
    },
  }
}
