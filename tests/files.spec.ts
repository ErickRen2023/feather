import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildBridge, connectDesktop } from './desktop'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const active = (p: Page) => p.locator('.tab.active')
let folder: string
test.beforeAll(buildBridge)
test.beforeEach(async ({ page }) => {
  folder = mkdtempSync(join(tmpdir(), 'feather files-'))
  await connectDesktop(page, folder)
})
test.afterEach(async ({ page }) => {
  await page.close()
  rmSync(folder, { recursive: true, force: true })
})
test('copies native paths for files, folders and the clicked line', async ({ page: p, browserName }) => {
  if (browserName === 'chromium')
    await p.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const root = realpathSync(folder)
  const file = join(root, 'Main.java')
  writeFileSync(file, 'class Main {\n    int total() { return 42; }\n}\n')
  mkdirSync(join(root, 'notes'))
  writeFileSync(join(root, 'notes', 'today.txt'), 'one')
  await p.goto('/')
  await expect(active(p)).toContainText('Main.java')
  await p.locator('.cm-line').filter({ hasText: 'total' }).click({ button: 'right' })
  await button(p, '复制绝对位置').click()
  await expect(p.locator('.toast')).toContainText(file + ':2')
  if (browserName === 'chromium')
    expect(await p.evaluate(() => navigator.clipboard.readText())).toBe(file + ':2')
  await p.keyboard.press(mod + '+a')
  await p.keyboard.press(mod + '+Alt+Shift+a')
  await expect(p.locator('.toast')).toContainText(file + ':1-3')
  await p.locator('.tree-row[title="notes"]').click({ button: 'right' })
  await button(p, '复制绝对路径').click()
  await expect(p.locator('.toast')).toContainText(join(root, 'notes'))
  await p.locator('.tree-row[title="notes"]').click()
  await p.locator('.tree-row[title="notes/today.txt"]').click({ button: 'right' })
  await button(p, '复制绝对路径').click()
  await expect(p.locator('.toast')).toContainText(join(root, 'notes', 'today.txt'))
  await p.locator('.tab.active').click({ button: 'right' })
  await button(p, '复制绝对路径').click()
  await expect(p.locator('.toast')).toContainText(file)
  await expect(active(p)).toContainText('Main.java')
})

test('Markdown resolves project images and file links without loading remote resources', async ({
  page: p,
}) => {
  const requests: string[] = []
  p.on('request', (r) => {
    if (r.url().includes('invalid.test')) requests.push(r.url())
  })
  const pixel = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  writeFileSync(join(folder, 'local.png'), pixel)
  writeFileSync(
    join(folder, 'README.md'),
    '# Local\n\n![pixel](./local.png) ![remote](https://invalid.test/pixel.png)\n\n[Open notes](./notes.txt)',
  )
  writeFileSync(join(folder, 'notes.txt'), 'Hello, Markdown')
  await p.goto('/')
  const preview = p.locator('.markdown-preview')
  await expect(preview.getByRole('img', { name: 'pixel' })).toHaveJSProperty('naturalWidth', 1)
  await expect(preview.getByRole('img')).toHaveCount(1)
  expect(requests).toHaveLength(0)
  await preview.getByRole('link', { name: 'Open notes' }).click()
  await expect(active(p)).toContainText('notes.txt')
  await expect(p.locator('.cm-content')).toHaveText('Hello, Markdown')
})
