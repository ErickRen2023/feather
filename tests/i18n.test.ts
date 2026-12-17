import { afterEach, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import catalog from '../src/i18n.json'
import { languagePreference, locales, resolveLocale, setLocale, tr } from '../src/i18n'
import { commands, strokeLabel } from '../src/input/keymap'

afterEach(() => setLocale('en'))

it('matches preferred languages in order and accepts only known overrides', () => {
  expect(resolveLocale('system', ['de', 'zh_Hans_CN', 'en-US'])).toBe('zh-CN')
  expect(resolveLocale('system', ['EN-gb', 'zh'])).toBe('en')
  expect(resolveLocale('system', ['fr'])).toBe('en')
  expect(resolveLocale('system', [])).toBe('en')
  expect(resolveLocale('zh-CN', ['en-US'])).toBe('zh-CN')
  expect(resolveLocale('en', ['zh'])).toBe('en')
  for (const value of [null, undefined, 'constructor', '__proto__', 'xx', 1])
    expect(languagePreference(value)).toBe('system')
})

it('formats named placeholders without rewriting user text or retaining old key labels', () => {
  const file = 'a/{error}/$&.ts'
  expect(tr('file.saveFailed', { error: 'Oops', file })).toBe('Could not save ' + file + '. Oops')
  expect(commands.bookmark1.name).toBe('Go to Bookmark 1')
  expect(strokeLabel('WheelUp')).toBe('Wheel up')
  setLocale('zh-CN')
  expect(tr('status.position', { column: 3, line: 17 })).toBe('行 17，列 3')
  expect(commands.bookmark1.name).toBe('跳转到书签 1')
  expect(strokeLabel('WheelUp')).toBe('滚轮向上')
})

it('keeps every translation and its placeholders in sync across locales', () => {
  const placeholders = (s: string) => (s.match(/\{\w+\}|\$/g) ?? []).sort()
  const ids = Object.keys(locales).sort()
  for (const [id, row] of Object.entries(catalog.messages)) {
    expect(Object.keys(row).sort(), id).toEqual(ids)
    expect(row.en, id).not.toMatch(/\p{Script=Han}/u)
    for (const value of Object.values(row)) {
      expect(value.trim(), id).not.toBe('')
      expect(placeholders(value), id).toEqual(placeholders(row.en))
    }
  }
})

it('checks native message IDs against the same catalog used by TypeScript', () => {
  const dir = 'src-tauri/src'
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.rs'))) {
    const source = readFileSync(join(dir, file), 'utf8')
    for (const [, id] of source.matchAll(/\btr\("([^"]+)"\)/g))
      expect(Object.hasOwn(catalog.messages, id), file + ' · ' + id).toBe(true)
  }
})
