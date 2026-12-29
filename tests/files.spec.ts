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

test('Markdown preview selects repeated headings and keeps back and forward positions', async ({
  page: p,
}) => {
  writeFileSync(join(folder, 'a.md'), 'Intro\n\n[second](b.md#a-1)\n\n[local](#a-1)\n\n# A\n## A\n')
  writeFileSync(join(folder, 'b.md'), '# A\n## A\n')
  await connectDesktop(p, folder)
  await p.goto('/')
  await p.locator('.tree-row[title="a.md"]').click()
  const preview = p.locator('.markdown-preview')
  const status = p.locator('.status')
  const heading = async (line: number) => {
    await expect(status).toContainText('行 ' + line + '，列 5')
    await expect.poll(() => p.evaluate(() => getSelection()?.toString())).toBe('A')
  }
  await preview.getByRole('link', { name: 'second' }).click()
  await expect(active(p)).toContainText('b.md')
  await heading(2)
  await p.keyboard.press('Alt+ArrowLeft')
  await expect(active(p)).toContainText('a.md')
  await expect(status).toContainText('行 3，列 10')
  await p.keyboard.press('Alt+ArrowRight')
  await heading(2)
  await p.keyboard.press('Alt+ArrowLeft')
  await expect(status).toContainText('行 3，列 10')
  // Starting on the restored URL, source navigation must select the same span.
  await p.keyboard.press('F12')
  await heading(2)
  await p.keyboard.press('Alt+ArrowLeft')
  await expect(status).toContainText('行 3，列 10')
  await preview.getByRole('link', { name: 'local' }).click()
  await heading(8)
  await p.keyboard.press('Alt+ArrowLeft')
  await expect(status).toContainText('行 5，列 9')
})

test('Markdown anchors use edited text and scroll in preview-only mode', async ({ page: p }) => {
  writeFileSync(join(folder, 'README.md'), '[jump](b.md?view=1#%E4%BD%A0%E5%A5%BD-1)')
  writeFileSync(join(folder, 'b.md'), '# 你好\n')
  await connectDesktop(p, folder)
  await p.addInitScript(() => localStorage.setItem('feather.prefs', JSON.stringify({ autoSave: false })))
  await p.goto('/')
  await p.locator('.tree-row[title="b.md"]').click()
  await p.locator('.cm-content').focus()
  await p.keyboard.press(mod + '+ArrowDown')
  await p.keyboard.insertText('\nbody\n\n'.repeat(90) + '## 你好\n\n' + 'tail\n\n'.repeat(40))
  await p.locator('.tree-row[title="README.md"]').click()
  await button(p, '仅预览').click()
  await p.locator('.markdown-preview').getByRole('link', { name: 'jump' }).click()
  await expect(active(p)).toContainText('b.md')
  await expect(p.locator('.markdown-preview h2')).toBeInViewport()
  await button(p, '编辑和预览').click()
  await expect(p.locator('.cm-activeLine')).toHaveText('## 你好')
  expect(readFileSync(join(folder, 'b.md'), 'utf8')).toBe('# 你好\n')
})

test('the file tree reports truncation separately from a partial index at 30000 entries', async ({
  page: p,
}) => {
  test.setTimeout(90000)
  const dir = join(folder, 'files')
  mkdirSync(dir)
  writeFileSync(join(folder, 'go.mod'), 'module example.org/limit\n\ngo 1.22\n')
  for (let i = 0; i < 29996; i++) writeFileSync(join(dir, i + '.md'), '')
  // The final subdirectory is visited after all direct children at the limit.
  mkdirSync(join(dir, 'tail'))
  writeFileSync(join(dir, 'tail', '.DS_Store'), '')
  const bridge = await connectDesktop(p, folder)
  const warning = p.locator('.sidebar [role=status]').filter({ hasText: '目录已截断' })
  for (const count of [29999, 30000, 30001]) {
    if (count > 29999) writeFileSync(join(dir, count + '.md'), '')
    const listing = await bridge.request<{ entries: { path: string }[]; truncated: boolean }>(
      'list_project',
      {},
    )
    expect(listing.entries).toHaveLength(Math.min(count, 30000))
    expect(listing.truncated).toBe(count > 30000)
    expect(listing.entries.some((e) => e.path === 'go.mod')).toBe(true)
    await p.goto('/')
    await expect(p.locator('.status')).toContainText('部分索引', { timeout: 20000 })
    await expect(p.locator('.tree-row[title="go.mod"]')).toBeVisible()
    await expect(warning).toHaveCount(count > 30000 ? 1 : 0)
  }
  const refresh = button(p, '刷新项目')
  await refresh.click()
  await expect(p.locator('.toast')).toContainText('目录已截断')
  await expect(warning).toContainText('30,000')
  rmSync(join(dir, '30001.md'))
  await refresh.click()
  await expect(warning).toHaveCount(0, { timeout: 15000 })
  await expect(p.locator('.status')).toContainText('部分索引', { timeout: 20000 })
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
