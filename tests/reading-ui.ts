import { expect, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { connectDesktop } from './desktop'

export const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
export const editor = (p: Page) => p.locator('.current .cm-content')
export const current = (p: Page) => p.locator('.current .tab.active [role=tab]')
export async function sample(p: Page, files: Record<string, string>, setup?: (root: string) => void) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'Feather 阅读 #1 ')))
  const root = join(home, 'demo')
  const put = (path: string, text: string) => {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  for (const [path, value] of Object.entries(files)) put(path, value)
  setup?.(root)
  await connectDesktop(p, root, false, join(home, 'settings'))
  p.on('close', () => rmSync(home, { recursive: true, force: true }))
  await p.goto('/')
  await p.locator('.tree-row').first().waitFor()
  await expect(p.locator('.status')).not.toContainText('正在索引')
  return { root, put }
}
export async function at(p: Page, word: string, shortcut = 'F12', first = false) {
  const occurrences = editor(p).getByText(word, { exact: true })
  const token = first ? occurrences.first() : occurrences.last()
  await token.click({ modifiers: shortcut === 'click' ? [mod] : [] })
  if (shortcut !== 'click') await p.keyboard.press(shortcut)
}
export async function destination(
  p: Page,
  path: string | RegExp,
  line: string,
  selected: string,
  lineNumber: number,
) {
  const tab = current(p)
  await expect(tab).toHaveAttribute('title', path, { timeout: 20000 })
  await expect(editor(p).locator('.cm-activeLine')).toHaveText(line)
  await expect.poll(() => p.evaluate(() => getSelection()?.toString())).toBe(selected)
  const column = line.indexOf(selected) + 1 + selected.length
  await expect(p.locator('.status')).toContainText('行 ' + lineNumber + '，列 ' + column)
}
