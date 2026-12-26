import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildBridge, connectDesktop } from './desktop'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const active = (p: Page) => p.locator('.tab.active')
let folder: string
test.beforeAll(buildBridge)
test.beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'feather files-'))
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
  await connectDesktop(p, folder)
  await p.goto('/')
  await expect(active(p)).toContainText('Main.java')
  await p.locator('.cm-line').filter({ hasText: 'total' }).click({ button: 'right' })
  await expect(button(p, '复制行位置')).toHaveCount(0)
  await expect(button(p, '复制绝对位置')).toHaveCount(1)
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
    '# Local\n\n![pixel](./local.png) ![outside](../local.png) ![remote](https://invalid.test/pixel.png)\n\n[Open notes](./notes.txt)',
  )
  writeFileSync(join(folder, 'notes.txt'), 'Hello, Markdown')
  await connectDesktop(p, folder)
  await p.goto('/')
  const preview = p.locator('.markdown-preview')
  await expect(preview.getByRole('img', { name: 'pixel' })).toHaveJSProperty('naturalWidth', 1)
  await expect(preview.getByRole('img')).toHaveCount(2)
  await expect(preview.getByRole('img', { name: 'outside' })).not.toHaveAttribute('src', /.+/)
  expect(requests).toHaveLength(0)
  await preview.getByRole('link', { name: 'Open notes' }).click()
  await expect(active(p)).toContainText('notes.txt')
  await expect(p.locator('.cm-content')).toHaveText('Hello, Markdown')
})

test('Markdown preview rejects links above the project root but allows in-project parent links', async ({
  page: p,
}) => {
  mkdirSync(join(folder, 'docs'))
  writeFileSync(join(folder, 'lib.md'), '# Inside')
  writeFileSync(join(folder, 'README.md'), '[Outside](../lib.md)\n\n[Encoded](%2e%2e/lib.md)')
  writeFileSync(
    join(folder, 'docs', 'guide.md'),
    '[Too far](../../lib.md)\n\n[Valid](../lib.md?view=1#inside)',
  )
  await connectDesktop(p, folder)
  await p.goto('/')
  await p.locator('.tree-row[title="README.md"]').click()
  const preview = p.locator('.markdown-preview')
  const follow = (name: string) => preview.getByRole('link', { name, exact: true }).click()
  for (const [name, href] of [
    ['Outside', '../lib.md'],
    ['Encoded', '%2e%2e/lib.md'],
  ]) {
    await follow(name)
    await expect(p.locator('.toast')).toHaveText(href)
    await expect(active(p)).toContainText('README.md')
  }
  await p.locator('.tree-row[title="docs"]').click()
  await p.locator('.tree-row[title="docs/guide.md"]').click()
  await follow('Too far')
  await expect(p.locator('.toast')).toContainText('../../lib.md')
  await expect(active(p)).toContainText('guide.md')
  await follow('Valid')
  await expect(active(p)).toContainText('lib.md')
  await expect(preview.locator('h1')).toHaveText('Inside')
})

test('the desktop sample has a real absolute location and preserves edits on relaunch', async ({
  page: p,
  browserName,
}) => {
  await connectDesktop(p, folder, true)
  if (browserName === 'chromium')
    await p.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const path = join(realpathSync(folder), 'tools', 'analyze.py')
  await p.addInitScript(() =>
    localStorage.setItem(
      'feather.example',
      JSON.stringify([['tools/analyze.py', 'def sample():\n    return 1234\n']]),
    ),
  )
  await p.goto('/')
  await expect.poll(() => readFileSyncSafe(path)).toContain('return 1234')
  await p.getByRole('tab').filter({ hasText: 'analyze.py' }).click()
  await p.locator('.cm-line').filter({ hasText: '1234' }).click()
  await p.keyboard.press(mod + '+Alt+Shift+l')
  await expect(p.locator('.toast')).toContainText(path + ':2')
  if (browserName === 'chromium')
    expect(await p.evaluate(() => navigator.clipboard.readText())).toBe(path + ':2')
  await p.keyboard.press(mod + '+a')
  await p.keyboard.insertText('edited = 777')
  await p.keyboard.press(mod + '+s')
  await expect.poll(() => readFileSyncSafe(path)).toBe('edited = 777')
  await p.reload()
  await expect(p.locator('.project-button')).toContainText('feather files-')
  await p.getByRole('tab').filter({ hasText: 'analyze.py' }).click()
  await expect(p.locator('.cm-content')).toHaveText('edited = 777')
})

function readFileSyncSafe(path: string) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}
