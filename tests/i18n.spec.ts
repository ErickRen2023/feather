import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildBridge, connectDesktop } from './desktop'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const editor = (p: Page) => p.locator('.current .cm-content')
const settings = (p: Page) => p.locator('.prefs .dialog')
test.use({ locale: 'en-US' })

test('switches live with a search open, preserves edits and undo, and remembers the override', async ({
  page: p,
}) => {
  await p.goto('/')
  await expect(p.locator('html')).toHaveAttribute('lang', 'en')
  await expect(p.getByRole('tree', { name: 'Project Files' })).toBeVisible()
  const code = editor(p)
  await code.focus()
  await p.keyboard.insertText('// 你好\n')
  await p.keyboard.press(mod + '+f')
  await p.getByPlaceholder('Find', { exact: true }).fill('showWeather')
  await button(p, 'Editor Settings').click()
  await expect(p.getByLabel('Interface language')).toHaveValue('system')
  await p.getByLabel('Interface language').selectOption('zh-CN')
  await expect(p.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await expect(p.getByLabel('界面语言')).toHaveValue('zh-CN')
  await expect(p.getByRole('tree', { name: '项目文件' })).toBeVisible()
  await expect(code).toHaveAttribute('aria-label', '代码编辑器')
  await expect(p.getByPlaceholder('查找', { exact: true })).toHaveValue('showWeather')
  await p.keyboard.press('Escape')
  await p.getByPlaceholder('查找', { exact: true }).press('Escape')
  await expect(code).toContainText('// 你好')
  await code.focus()
  await p.keyboard.press(mod + '+z')
  await expect(code).not.toContainText('// 你好')
  await p.reload()
  await button(p, '编辑器设置').click()
  await expect(p.getByLabel('界面语言')).toHaveValue('zh-CN')
  await p.getByLabel('界面语言').selectOption('system')
  await expect(button(p, 'Language Support')).toBeVisible()
  await expect(code).toHaveAttribute('aria-label', 'Code Editor')
})

test('English labels fit a small window and cover settings, keymap, file actions and the editor', async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 720, height: 470 })
  await p.goto('/')
  await button(p, 'Editor Settings').click()
  const nav = settings(p).locator('nav')
  expect(
    await nav.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.clientWidth < el.parentElement!.clientWidth / 3,
    ),
  ).toBe(true)
  await button(p, 'Language Plugins').click()
  await p.getByLabel('Search Language Plugins').fill('.java')
  await button(p, 'Go to Java Settings').click()
  await expect(settings(p)).toContainText('web version')
  await button(p, 'Font').click()
  await expect(p.getByRole('textbox', { name: 'Code Preview' })).toContainText('City weather')
  await button(p, 'Color Scheme').click()
  await expect(settings(p)).toContainText('Syntax Highlighting')
  await button(p, 'Keymap').click()
  await p.getByLabel('Search Shortcuts').fill('copy absolute')
  await expect(settings(p)).toContainText('Copy Absolute Location')
  await p.keyboard.press('Escape')
  await editor(p).click({ button: 'right' })
  const menu = p.getByRole('menu')
  await expect(menu).toContainText('Copy Reference')
  await expect(menu).not.toHaveText(/\p{Script=Han}/u)
  expect(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await p.keyboard.press('Escape')
  await p.getByRole('treeitem', { name: 'main.ts' }).click({ button: 'right' })
  await expect(button(p, 'Copy Absolute Path')).toBeDisabled()
  await expect(button(p, 'Copy Relative Path')).toBeVisible()
})

test('relabels cached Java diagnostics and inactive tabs after a system language change', async ({
  page: p,
}) => {
  await p.goto('/')
  await p.getByRole('treeitem', { name: 'Station.java' }).click()
  await editor(p).focus()
  await p.keyboard.press(mod + '+a')
  await p.keyboard.insertText('class Station { String s = 1; }')
  await expect(p.locator('.cm-lintRange-error')).toHaveText('1')
  await p.locator('.check-code').click()
  await expect(p.locator('.issue')).toContainText('Cannot convert int to String')
  await p.evaluate(() => {
    Object.defineProperty(navigator, 'languages', { configurable: true, value: ['zh-Hans'] })
    window.dispatchEvent(new Event('languagechange'))
  })
  await expect(p.locator('.issue')).toContainText('不能将 int 转换为 String')
  await p.getByRole('tab').filter({ hasText: 'main.ts' }).click()
  await expect(editor(p)).toHaveAttribute('aria-label', '代码编辑器')
  await button(p, '编辑器设置').click()
  await p.getByLabel('界面语言').selectOption('en')
  await p.evaluate(() => window.dispatchEvent(new Event('languagechange')))
  await expect(p.getByLabel('Interface language')).toHaveValue('en')
})

test.describe('desktop localization', () => {
  test.beforeAll(buildBridge)
  test('applies the language to native errors, dialogs and local Git tools', async ({ page: p }) => {
    const dir = mkdtempSync(join(tmpdir(), 'feather-locale-'))
    try {
      writeFileSync(join(dir, 'hello.ts'), '// 你好')
      await connectDesktop(p, dir)
      await p.goto('/')
      await p.getByRole('treeitem', { name: 'hello.ts' }).click()
      await expect(editor(p)).toContainText('你好')
      const missing = () =>
        p.evaluate(async () => {
          const desktop = window as unknown as {
            requestFromDesktop: (cmd: string, args: object) => Promise<unknown>
          }
          return desktop.requestFromDesktop('read_file', { path: 'missing.ts' }).catch((e) => String(e))
        })
      expect(await missing()).toContain('File not found')
      await p.setViewportSize({ width: 720, height: 470 })
      await p.keyboard.press(mod + '+9')
      await button(p, 'Initialize Git Repository').click()
      await expect(p.locator('.git-file')).toHaveCount(1)
      await expect(p.locator('.git-commit .primary')).toBeInViewport({ ratio: 1 })
      await expect(p.getByLabel('Commit message')).toBeVisible()
      await p.keyboard.press('Escape')
      await button(p, 'Editor Settings').click()
      await p.getByLabel('Interface language').selectOption('zh-CN')
      await expect.poll(missing).toContain('文件不存在')
      await p.reload()
      await p.getByRole('treeitem', { name: 'hello.ts' }).click()
      await expect(editor(p)).toHaveAttribute('aria-label', '代码编辑器')
      expect(await missing()).toContain('文件不存在')
    } finally {
      await p.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
