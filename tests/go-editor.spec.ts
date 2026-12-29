import { expect, test, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { connectDesktop, buildBridge } from './desktop'
import { put } from './mavenFixture'
import { goEvidence } from './go-evidence'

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

test('Go module formatting preserves the same BOM and CRLF for closed and open files', async ({
  page,
}) => {
  const f = await mount(page, {
    'main.go': '\uFEFFpackage main\r\nfunc main(){}\r\n',
    'helper.go': '\uFEFFpackage main\r\nconst   other=23\r\n',
  })
  try {
    await expect(page.getByRole('tab', { selected: true })).toContainText('main.go')
    await page.locator('button.tree-row.root-row').click({ button: 'right' })
    await page.getByRole('button', { name: 'Go Fmt 模块', exact: true }).click()
    await expect.poll(() => f.read('helper.go')).toBe('\uFEFFpackage main\r\n\r\nconst other = 23\r\n')
    await expect.poll(() => f.read()).toBe('\uFEFFpackage main\r\n\r\nfunc main() {}\r\n')
    await tree(page, 'helper.go').click()
    await expect(code(page)).toContainText('const other = 23')
    await code(page).focus()
    await page.keyboard.press(mod + '+z')
    await expect(code(page)).toContainText('const   other=23')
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
    await goEvidence(page, 'U10-implementations')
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
    await goEvidence(page, 'U12-nimbus')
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

test('Go Build links to a broken sibling and drops its problems after editing and rebuilding', async ({
  page,
}) => {
  const f = await mount(page, {
    'main.go': 'package main\nfunc main(){ run() }\n',
    'entry.go': 'package main\n\nfunc run() { println(BrokenIdentifier) }\n',
  })
  try {
    await tree(page, 'main.go').click()
    const build = f.panel.getByRole('treeitem', { name: 'Go Build', exact: true })
    const status = f.panel.getByRole('status')
    await build.dblclick()
    await expect(status).toContainText('失败', { timeout: 45000 })
    const issue = f.panel.locator('.go-problems button')
    const problem = page.locator('.results .issue').filter({ hasText: 'BrokenIdentifier' })
    await expect(problem).toHaveCount(1)
    // Record the whole transition, including the interval before gopls responds.
    await page.locator('.results').evaluate((list) => {
      const observer = new MutationObserver(() => {
        if (!list.querySelector('.issue')) list.setAttribute('data-lost-issue', 'true')
      })
      observer.observe(list, { childList: true, subtree: true })
    })
    await issue.filter({ hasText: 'entry.go:3:' }).first().click()
    await expect(page.locator('.tab.active')).toContainText('entry.go')
    await expect(page.locator('.status')).toContainText('行 3')
    await expect(page.locator('.cm-lintRange-error')).toContainText('BrokenIdentifier', {
      timeout: 20000,
    })
    await expect(problem).toHaveCount(1)
    expect(await page.locator('.results').getAttribute('data-lost-issue')).toBeNull()
    await goEvidence(page, 'U13-build-error')
    await replace(page, 'package main\n\nfunc run() { println("fixed") }\n')
    await page.keyboard.press(mod + '+s')
    await expect.poll(() => f.read('entry.go')).toContain('"fixed"')
    await build.dblclick()
    await expect(status).toContainText('成功', { timeout: 45000 })
    await expect(issue).toHaveCount(0)
    await expect(problem).toHaveCount(0)
    await expect(page.locator('.cm-lintRange-error')).toHaveCount(0, { timeout: 15000 })
  } finally {
    await f.close()
  }
})

test('Go Generate recovers from a missing executable and resolves the new declaration', async ({
  page,
}) => {
  const initial =
    'package main\n\n//go:generate feather-missing-generator\nfunc main() { println(GeneratedValue) }\n'
  const f = await mount(page, {
    'main.go': initial,
    'tools/main.go':
      'package main\nimport "os"\nfunc main(){if err:=os.WriteFile("made.go",[]byte("package main\\nconst GeneratedValue = 73\\n"),0644);err!=nil{panic(err)}}\n',
  })
  try {
    await tree(page, 'main.go').click()
    const generate = page.locator('.go-launch[aria-label="Go Generate 文件"]')
    const status = f.panel.getByRole('status')
    await generate.click()
    await expect(status).toContainText('失败', { timeout: 45000 })
    await expect(f.panel.getByRole('log')).toContainText('feather-missing-generator')
    await goEvidence(page, 'U14-missing-generator')
    expect(existsSync(f.path('made.go'))).toBe(false)
    await replace(page, initial.replace('feather-missing-generator', 'go run ./tools'))
    await page.keyboard.press(mod + '+s')
    await expect.poll(() => f.read()).toContain('go run ./tools')
    expect(existsSync(f.path('made.go'))).toBe(false)
    await f.panel.getByRole('button', { name: '重新执行', exact: true }).click()
    await expect(tree(page, 'made.go')).toBeVisible({ timeout: 45000 })
    await expect(status).toContainText('成功')
    await expect(page.locator('.cm-lintRange-error')).toHaveCount(0, { timeout: 20000 })
    await code(page)
      .getByText('GeneratedValue', { exact: true })
      .click({ modifiers: [mod] })
    await expect(page.locator('.tab.active')).toContainText('made.go', { timeout: 20000 })
    await expect(code(page)).toContainText('const GeneratedValue = 73')
    await goEvidence(page, 'U14-generated')
    await page.keyboard.press('Alt+ArrowLeft')
    await expect(page.locator('.tab.active')).toContainText('main.go')
  } finally {
    await f.close()
  }
})

test('changing GOOS in settings updates the tree and navigation in both directions', async ({
  page,
}) => {
  test.setTimeout(240000)
  const f = await mount(page, {
    'main.go': 'package main\nfunc main(){ println(platform) }\n',
    'os_windows.go': 'package main\nconst platform="windows"\n',
    'os_linux.go': 'package main\nconst platform="linux"\n',
    'os_darwin.go': 'package main\nconst platform="darwin"\n',
  })
  try {
    await tree(page, 'main.go').click()
    for (const cgo of ['', '0']) {
      for (const os of ['linux', 'windows', 'darwin', 'linux']) {
        await f.panel.getByRole('button', { name: 'Go 语言设置' }).click()
        const dialog = page.locator('.go-settings')
        await dialog.getByLabel('GOOS', { exact: true }).selectOption(os)
        await dialog.getByLabel('CGO_ENABLED', { exact: true }).selectOption(cgo)
        await dialog.getByRole('button', { name: '应用 Go 设置' }).click()
        await expect(dialog).toContainText('已保存', { timeout: 60000 })
        await page.keyboard.press('Escape')
        for (const target of ['linux', 'windows', 'darwin']) {
          const path = 'os_' + target + '.go'
          const row = page.locator('.tree-row').filter({ hasText: path })
          await expect(row).toHaveAttribute(
            'title',
            os === target ? path : path + ' · 当前 Go 构建条件已排除此文件',
          )
          await expect(row).toHaveCSS('opacity', os === target ? '1' : '0.5')
        }
        await code(page)
          .getByText('platform', { exact: true })
          .click({ modifiers: [mod] })
        await expect(page.locator('.tab.active')).toContainText('os_' + os + '.go', { timeout: 20000 })
        await goEvidence(page, 'U15-' + os + '-' + (cgo || 'default'))
        await page.keyboard.press('Alt+ArrowLeft')
        await expect(page.locator('.tab.active')).toContainText('main.go')
      }
    }
  } finally {
    await f.close()
  }
})

test('Go project trust persists on reopen and revoking it removes all execution entry points', async ({
  page,
}) => {
  const f = await mount(page, {
    'main.go': 'package main\n//go:generate go version\nfunc main(){}\n',
  })
  try {
    const open = async () => {
      await page.reload()
      await page.locator('.go-rail button[aria-label="Go"]').click()
      await tree(page, 'main.go').click()
    }
    await open()
    await expect(f.panel.getByRole('status')).toContainText('成功', { timeout: 45000 })
    await expect(page.locator('.go-launch')).toHaveCount(2)
    await f.panel.getByRole('button', { name: '撤销信任' }).click()
    for (let i = 0; i < 2; i++) {
      if (i) await open()
      await expect(f.panel.getByRole('button', { name: '信任并导入 Go 工程' })).toBeVisible()
      await expect(f.panel.getByRole('treeitem', { name: 'Go Run' })).toHaveCount(0)
      await expect(page.locator('.go-launch')).toHaveCount(0)
      await tree(page, 'main.go').click({ button: 'right' })
      await expect(page.getByRole('button', { name: 'Go Generate 文件' })).toHaveCount(0)
      await page.keyboard.press('Escape')
    }
  } finally {
    await f.close()
  }
})

test('Go selectors follow promoted fields and methods but respect a shadowing field', async ({
  page,
}) => {
  const f = await mount(page, {
    'main.go':
      'package main\n\nfunc read(u User, s Staff) {\n\tprintln(u.ID, u.Name(), s.ID)\n}\n\nfunc main() {}\n',
    'base.go':
      'package main\n\ntype Base struct {\n\tID int\n}\n\nfunc (b *Base) Name() string { return "base" }\n',
    'models.go':
      'package main\n\ntype Middle struct { *Base }\ntype User struct { Middle }\ntype Staff struct {\n\tMiddle\n\tID string\n}\n',
  })
  try {
    await tree(page, 'main.go').click()
    for (const [token, index, file, line] of [
      ['ID', 0, 'base.go', 4],
      ['Name', 0, 'base.go', 7],
      ['ID', 1, 'models.go', 7],
    ] as const) {
      await code(page)
        .getByText(token, { exact: true })
        .nth(index)
        .click({ modifiers: [mod] })
      await expect(page.locator('.tab.active')).toContainText(file, { timeout: 20000 })
      await expect(page.locator('.status')).toContainText('行 ' + line)
      if (index === 1) await goEvidence(page, 'U20-shadow')
      await page.keyboard.press('Alt+ArrowLeft')
      await expect(page.locator('.tab.active')).toContainText('main.go')
      await expect(page.locator('.status')).toContainText('行 4')
    }
  } finally {
    await f.close()
  }
})

test('gopls assists unsaved Go selectors in the editor', async ({ page }) => {
  const f = await mount(page, { 'main.go': 'package main\nfunc main(){}\n' })
  try {
    const source = 'package main\nimport "strings"\nfunc main(){ _ = strings.'
    await replace(page, source + 'ToUp')
    await page.keyboard.type('p')
    await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('ToUpper', { timeout: 18000 })
    await page.keyboard.press('Escape')
    await replace(page, source + 'ToUpper("city") }')
    await code(page).getByText('ToUpper', { exact: true }).hover()
    await expect(page.locator('.signature')).toContainText('returns', { timeout: 18000 })
    expect(f.read()).not.toContain('ToUpper')
  } finally {
    await f.close()
  }
})
