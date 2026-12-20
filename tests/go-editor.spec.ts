import { expect, test, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { connectDesktop, buildBridge } from './desktop'
import { put } from './mavenFixture'

test.skip(process.env.FEATHER_GO_IT !== '1', 'Set FEATHER_GO_IT=1 with Go, goimports and gopls on PATH')
test.beforeAll(buildBridge)
test.beforeEach(() => test.setTimeout(120000))

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const code = (page: Page) => page.locator('.current .cm-content')
const tree = (page: Page, path: string) => page.locator('.tree-row[title="' + path + '"]')
async function replace(page: Page, text: string) {
  await code(page).focus()
  await page.keyboard.press(mod + '+a')
  await page.keyboard.insertText(text)
}
async function mount(page: Page, files: Record<string, string>, autoSave = false) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'feather-go-editor-')))
  const folder = join(home, 'workspace')
  const path = (name: string) => join(folder, name)
  const read = (name = 'main.go') => readFileSync(path(name), 'utf8')
  put(path('go.mod'), 'module example.org/app\n\ngo 1.22\n')
  for (const [name, text] of Object.entries(files)) put(path(name), text)
  await connectDesktop(page, folder, false, join(home, 'settings'))
  await page.addInitScript(
    (autoSave) => localStorage.setItem('feather.prefs', JSON.stringify({ autoSave })),
    autoSave,
  )
  await page.goto('/')
  const panel = page.locator('aside.go')
  await page.locator('.go-rail button[aria-label="Go"]').click()
  await panel.getByRole('button', { name: '信任并导入 Go 工程' }).click()
  await expect(panel.getByRole('status')).toContainText('成功', { timeout: 45000 })
  // Count the actual calls across the desktop transport, leaving every reply untouched.
  await page.evaluate(() => {
    type Transport = { invoke: (name: string, data: { request?: { kind?: string } }) => unknown }
    const w = window as unknown as { __TAURI_INTERNALS__: Transport; formatCount: number }
    const invoke = w.__TAURI_INTERNALS__.invoke
    w.formatCount = 0
    w.__TAURI_INTERNALS__.invoke = (name, data) => {
      if (name === 'go_action' && data.request?.kind === 'format') w.formatCount++
      return invoke(name, data)
    }
  })
  const count = () => page.evaluate(() => (window as unknown as { formatCount: number }).formatCount)
  return {
    read,
    panel,
    path,
    count,
    close: async () => {
      await page.close()
      rmSync(home, { recursive: true, force: true })
    },
  }
}

test('Go save, Save All, organize imports once, preserve broken code, disable per project and undo', async ({
  page,
}) => {
  const initial = 'package main\nfunc main(){}\n'
  const f = await mount(page, { 'main.go': initial, 'helper.go': 'package main\nconst x=0\n' })
  try {
    const text = 'package main\nimport "log"\nfunc   main(){fmt.Println("saved")}'
    await replace(page, text)
    await page.keyboard.press(mod + '+s')
    await expect.poll(() => f.read()).toContain('import "fmt"\n\nfunc main() { fmt.Println("saved") }')
    expect(f.read()).not.toContain('"log"')
    await expect(code(page)).toContainText('func main() {')
    await page.keyboard.press(mod + '+s')
    await page.keyboard.press(mod + '+Shift+s')
    expect(await f.count()).toBe(1)
    await page.keyboard.press(mod + '+z')
    await expect(code(page)).toContainText('func   main()')
    await tree(page, 'helper.go').click()
    await replace(page, 'package main\nconst   y=1')
    await page.keyboard.press(mod + '+Shift+s')
    await expect.poll(() => f.read('helper.go')).toContain('const y = 1')
    await expect.poll(f.count).toBe(3)
    await tree(page, 'main.go').click()
    const invalid = 'package main\nfunc main( {'
    await replace(page, invalid)
    await page.keyboard.press(mod + '+s')
    await expect.poll(() => f.read()).toBe(invalid)
    await f.panel.getByRole('button', { name: 'Go 语言设置' }).click()
    for (const name of ['格式化 Go 文件', '整理导入']) {
      const toggle = page.getByRole('switch', { name, exact: true })
      await expect(toggle).toBeChecked()
      await toggle.click()
    }
    await page.getByRole('button', { name: '应用 Go 设置' }).click()
    await expect(page.locator('.go-settings')).toContainText('已保存', { timeout: 30000 })
    await page.keyboard.press('Escape')
    await replace(page, text)
    await page.keyboard.press(mod + '+s')
    await expect.poll(() => f.read()).toBe(text)
    expect(await f.count()).toBe(4)
    await code(page).click({ button: 'right' })
    await page.getByRole('button', { name: 'Goimports 文件', exact: true }).click()
    await expect(code(page)).toContainText('import "fmt"')
    await code(page).focus()
    await page.keyboard.press(mod + '+z')
    await expect(code(page)).toContainText('import "log"')
  } finally {
    await f.close()
  }
})

test('autosave is idempotent and package formatting preserves nested modules and undo', async ({
  page,
}) => {
  const initial = 'package main\nfunc main(){}\n'
  const helper = 'package main\nconst   answer=42\n'
  const f = await mount(
    page,
    {
      'main.go': initial,
      'helper.go': helper,
      'closed.go': 'package main\nconst    other=23\n',
      'nested/go.mod': 'module example.org/nested\ngo 1.22\n',
      'nested/main.go': initial,
    },
    true,
  )
  try {
    await replace(page, 'package main\nfunc  main(){fmt.Println(answer)}')
    await expect
      .poll(() => f.read(), { timeout: 15000 })
      .toContain('func main() { fmt.Println(answer) }')
    await expect(f.panel.getByRole('status')).toContainText('成功')
    await tree(page, 'helper.go').click()
    await page.locator('button.tree-row.root-row').click({ button: 'right' })
    await page.getByRole('button', { name: 'Go Fmt 模块', exact: true }).click()
    await expect.poll(() => f.read('helper.go')).toContain('const answer = 42')
    await expect(code(page)).toContainText('const answer = 42')
    expect(f.read('nested/main.go')).toBe(initial)
    expect(await f.count()).toBe(1)
    await code(page).focus()
    await page.keyboard.press(mod + '+z')
    await expect(code(page)).toContainText('const   answer=42')
    await tree(page, 'closed.go').click()
    await expect(code(page)).toContainText('const other = 23')
    await code(page).focus()
    await page.keyboard.press(mod + '+z')
    await expect(code(page)).toContainText('const    other=23')
  } finally {
    await f.close()
  }
})

test('gopls unsaved diagnostics, implementation picker, standard library, history, platform dimming and gutters', async ({
  page,
}) => {
  const initial =
    'package main\n\nimport "fmt"\n\n//go:generate sh -c "echo package main > made.go"\nfunc main(){ fmt.Println("gutter-run") }\n\ntype Reader interface { Read() }\n'
  const f = await mount(page, {
    'main.go': initial,
    'other.go': 'package main\ntype A struct{}\nfunc(A)Read(){}\ntype B struct{}\nfunc(*B)Read(){}\n',
    'os_windows.go': 'package main\nconst platform="windows"\n',
  })
  try {
    await expect(page.locator('.tree-row').filter({ hasText: 'os_windows.go' })).toHaveCSS(
      'opacity',
      '0.5',
    )
    const run = page.locator('.go-launch[aria-label="Go Run"]')
    await expect(run).toBeVisible()
    await replace(page, initial.replace('"gutter-run"', 'MissingName'))
    const error = page.locator('.cm-lintRange-error')
    await expect(error).toContainText('MissingName', { timeout: 30000 })
    await error.hover()
    await expect(page.locator('.cm-tooltip-lint')).toContainText('MissingName')
    expect(f.read()).toBe(initial)
    await replace(page, initial)
    await expect(error).toHaveCount(0, { timeout: 20000 })
    await code(page).getByText('Reader', { exact: true }).click({ button: 'right' })
    await page.getByRole('button', { name: '转到实现', exact: true }).click()
    const picker = page.locator('.navigation-popup')
    await expect(picker).toContainText('other.go')
    await picker.getByRole('option').first().click()
    await expect(page.locator('.tab.active')).toContainText('other.go')
    await page.keyboard.press('Alt+ArrowLeft')
    await expect(page.locator('.tab.active')).toContainText('main.go')
    await code(page)
      .getByText('Println', { exact: true })
      .click({ modifiers: [mod] })
    await expect(page.locator('.tab.active')).toContainText('print.go', { timeout: 20000 })
    await expect(code(page)).toHaveAttribute('contenteditable', 'false')
    await page.keyboard.press('Alt+ArrowLeft')
    await expect(page.locator('.tab.active')).toContainText('main.go')
    await run.click()
    await expect(f.panel.getByRole('log')).toContainText('gutter-run', { timeout: 20000 })
    await expect(f.panel.getByRole('status')).toContainText('成功')
    expect(existsSync(f.path('made.go'))).toBe(false)
    await page.locator('.go-launch[aria-label="Go Generate 文件"]').click()
    await expect(tree(page, 'made.go')).toBeVisible({ timeout: 30000 })
    expect(f.read('made.go')).toContain('package main')
  } finally {
    await f.close()
  }
})

test('the built-in Nimbus project runs the complete Go package beside its Maven module', async ({
  page,
}) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'feather-go-nimbus-')))
  const root = join(home, 'nimbus')
  put(join(root, 'README.md'), '# Nimbus\n')
  try {
    await connectDesktop(page, root, true, join(home, 'settings'))
    await page.goto('/')
    await expect(page.locator('.tools-rail button[aria-label="Maven"]')).toBeVisible()
    await page.locator('.tools-rail button[aria-label="Go"]').click()
    const panel = page.locator('aside.go')
    await expect(panel).toContainText('go-weather/go.mod')
    await panel.getByRole('button', { name: '信任并导入 Go 工程' }).click()
    await expect(panel.getByRole('status')).toContainText('成功', { timeout: 30000 })
    await expect(page.locator('.toast').filter({ hasText: '项目已关闭' })).toHaveCount(0)
    await tree(page, 'go-weather').click()
    await tree(page, 'go-weather/main.go').click()
    await page.locator('.go-launch[aria-label="Go Run"]').click()
    await expect(panel.getByRole('log')).toContainText('68.00 °F', { timeout: 45000 })
    await expect(panel.getByRole('log')).toContainText('293.15 K')
    await expect(panel.getByRole('status')).toContainText('退出码 0')
    await code(page)
      .getByText('Name', { exact: true })
      .last()
      .click({ modifiers: [mod] })
    await expect(page.locator('.tab.active')).toContainText('temperature.go', { timeout: 20000 })
    expect(existsSync(join(root, 'maven-lombok/target'))).toBe(false)
  } finally {
    await page.close()
    rmSync(home, { recursive: true, force: true })
  }
})
