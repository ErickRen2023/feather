import { readFile } from 'node:fs/promises'
import { test, expect, type Locator, type Page } from '@playwright/test'
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const tab = (p: Page, name: string) => p.locator('[role=tab]').filter({ hasText: name })
const editor = (p: Page) => p.locator('.cm-content')
const button = (p: Page, label: string) => p.getByRole('button', { name: label, exact: true })
const active = (p: Page, name: string) => expect(tab(p, name)).toHaveAttribute('aria-selected', 'true')
async function replace(p: Page, content: string) {
  await editor(p).focus()
  await p.keyboard.press(mod + '+a')
  await p.keyboard.insertText(content)
}
async function forceClick(name: Locator) {
  await expect(name).toBeVisible()
  const canceled = await name.evaluate((el) => {
    const r = el.getBoundingClientRect(),
      options = { bubbles: true, cancelable: true, clientX: r.x + 4, clientY: r.y + r.height / 2 }
    const canceled = !el.dispatchEvent(new MouseEvent('webkitmouseforcewillbegin', options))
    el.dispatchEvent(new MouseEvent('webkitmouseforcedown', options))
    return canceled
  })
  expect(canceled).toBe(true)
}
test.beforeEach(async ({ page }) => {
  page.on('pageerror', (e) => {
    throw e
  })
  await page.goto('/')
  await expect(page.locator('.tok-keyword').first()).toHaveText('import')
})
test('schemes change token colors, survive restart, and support multiple languages', async ({
  page: p,
}) => {
  await button(p, '编辑器设置').click()
  await button(p, '配色方案').click()
  const colors = new Set()
  for (const name of ['Midnight', 'Darcula', 'Nord', 'Daylight']) {
    await button(p, name).click()
    colors.add(
      await p
        .locator('.tok-keyword')
        .first()
        .evaluate((e) => getComputedStyle(e).color),
    )
  }
  expect(colors.size).toBe(4)
  await p.reload()
  await expect(p.locator('.app')).toHaveAttribute('data-theme', 'dawn')
  await tab(p, 'analyze.py').click()
  await expect(p.locator('.tok-keyword').filter({ hasText: 'def' }).first()).toBeVisible()
  await p.getByRole('treeitem', { name: 'Station.java' }).click()
  await expect(p.locator('.tok-keyword').first()).toHaveText('public')
  await expect(p.locator('.status-language')).toContainText('Java')
})
test('modifier click jumps to imported function, back and forward work, definition shows references', async ({
  page: p,
}) => {
  const call = p
    .locator('.cm-line')
    .filter({ hasText: 'await fetchWeather' })
    .getByText('fetchWeather', { exact: true })
  await call.click({ modifiers: ['Meta'] })
  await active(p, 'client.ts')
  await expect(p.locator('.status')).toContainText('行 5')
  await p.keyboard.press('Alt+ArrowLeft')
  await active(p, 'forecast.ts')
  await p.keyboard.press('Alt+ArrowRight')
  await active(p, 'client.ts')
  await p.keyboard.press('Shift+F12')
  await expect(p.getByRole('listbox', { name: 'fetchWeather 1 处引用' })).toContainText('forecast.ts')
  await expect(p.locator('.results')).toHaveCount(0)
  await button(p, '在引用栏展示').click()
  await expect(p.locator('.navigation-popup')).toHaveCount(0)
  await expect(p.locator('.result-hit').first()).toContainText('forecast.ts')
  await p.locator('.result-hit').first().click()
  await active(p, 'forecast.ts')
})
test('two calls open a chooser at the declaration, keyboard and click jump without opening a panel', async ({
  page: p,
}) => {
  await replace(p, 'function greet(name: string) { return name }\ngreet("first")\ngreet("second")')
  const declaration = p.locator('.cm-line').first().getByText('greet', { exact: true })
  await declaration.click({ modifiers: [mod] })
  const list = p.getByRole('listbox', { name: 'greet 2 处引用' })
  const rows = list.getByRole('option')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText('greet("first")')
  await expect(rows.nth(1)).toContainText('greet("second")')
  await expect(rows.nth(1)).toContainText('3:1')
  await expect(p.locator('.results')).toHaveCount(0)
  const position = await declaration.boundingBox()
  const popup = await p.locator('.navigation-popup').boundingBox()
  expect(Math.abs(position!.x - popup!.x)).toBeLessThan(15)
  expect(popup!.y - position!.y).toBeLessThan(42)
  await p.keyboard.press('ArrowDown')
  await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true')
  await p.keyboard.press('Enter')
  await expect(p.locator('.status')).toContainText('行 3')
  await expect(list).toHaveCount(0)
  await expect(p.locator('.results')).toHaveCount(0)
  await p.keyboard.press('Alt+ArrowLeft')
  await expect(p.locator('.status')).toContainText('行 1')
  await p.keyboard.press('F12')
  await rows.first().click()
  await expect(p.locator('.status')).toContainText('行 2')
  await expect(list).toHaveCount(0)
  await expect(p.locator('.results')).toHaveCount(0)
})
test('only pinning replaces the results panel and closing the chooser preserves it', async ({
  page: p,
}) => {
  await replace(p, 'function start() {}\nfunction end() {}\nstart(); start()\nend(); end()')
  const clickDef = async (name: string) =>
    p
      .locator('.cm-line')
      .filter({ hasText: 'function ' + name })
      .getByText(name, { exact: true })
      .click({ modifiers: [mod] })
  const rows = p.locator('.navigation-popup [role=option]')
  await clickDef('start')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText('3:1')
  await expect(rows.nth(1)).toContainText('3:10')
  await button(p, '在引用栏展示').click()
  await expect(p.locator('.result-hit')).toHaveCount(2)
  await expect(p.locator('.result-hit').last()).toContainText('3:10')
  const panel = p.locator('.results-heading')
  await expect(panel).toContainText('start')
  await clickDef('end')
  await expect(rows).toHaveCount(2)
  await expect(panel).toContainText('start')
  await p.keyboard.press('Escape')
  await expect(rows).toHaveCount(0)
  await expect(editor(p)).toBeFocused()
  await expect(panel).toContainText('start')
  await clickDef('end')
  await expect(rows).toHaveCount(2)
  await p.locator('.cm-line').first().click()
  await expect(rows).toHaveCount(0)
  await expect(panel).toContainText('start')
  await clickDef('end')
  await rows.nth(1).click()
  await expect(p.locator('.status')).toContainText('行 4')
  await expect(panel).toContainText('start')
  await p.keyboard.press('Shift+F12')
  await expect(rows).toHaveCount(2)
  await button(p, '在引用栏展示').click()
  await expect(panel).toContainText('end')
})
test('a declaration with one usage jumps directly to the call', async ({ page: p }) => {
  await replace(p, 'function once() {}\nonce()')
  await p
    .locator('.cm-line')
    .first()
    .getByText('once', { exact: true })
    .click({ modifiers: [mod] })
  await expect(p.locator('.status')).toContainText('行 2，列 5')
  await expect(p.locator('.results,.navigation-popup')).toHaveCount(0)
})
test('Force Touch on a method shows just its two cross-file callers and opens the chosen file', async ({
  page: p,
}) => {
  await p.getByRole('treeitem', { name: /format\.ts/ }).click()
  await replace(p, 'export class Converter { convert(k: number) { return k - 273 } }')
  await tab(p, 'forecast.ts').click()
  await replace(
    p,
    "import { Converter } from '../utils/format'\nconst c = new Converter()\nc.convert(273)\nc.convert(303)",
  )
  await tab(p, 'format.ts').click()
  await forceClick(editor(p).getByText('convert', { exact: true }))
  const calls = p.getByRole('listbox', { name: 'convert 2 处引用' }).getByRole('option')
  await expect(calls).toHaveCount(2)
  await expect(calls.first()).toContainText('forecast.ts')
  await expect(calls.last()).toContainText('c.convert(303)')
  await calls.last().click()
  await active(p, 'forecast.ts')
  await expect(p.locator('.status')).toContainText('行 4，列 10')
  await expect(p.locator('.results,.navigation-popup')).toHaveCount(0)
})
test('ambiguous definitions open above the call when there is no room below', async ({ page: p }) => {
  await p.setViewportSize({ width: 760, height: 430 })
  await tab(p, 'analyze.py').click()
  await replace(p, 'def convert(): return 1\ndef convert(): return 2\n' + '\n'.repeat(16) + 'convert()')
  const call = p.locator('.cm-line').last().getByText('convert', { exact: true })
  await call.click({ modifiers: [mod] })
  const rows = p.getByRole('listbox', { name: 'convert 2 个定义' }).getByRole('option')
  await expect(rows).toHaveCount(2)
  const popup = await p.locator('.navigation-popup').boundingBox()
  expect(popup!.y + popup!.height).toBeLessThan((await call.boundingBox())!.y)
  expect(popup!.y).toBeGreaterThan(0)
  expect(popup!.x + popup!.width).toBeLessThan(760)
  await rows.last().click()
  await expect(p.locator('.status')).toContainText('行 2')
  await expect(p.locator('.results,.navigation-popup')).toHaveCount(0)
})
test('Force Touch event cancels lookup and opens a Python declaration', async ({ page: p }) => {
  await tab(p, 'analyze.py').click()
  const name = p
    .locator('.cm-line')
    .filter({ hasText: 'values =' })
    .getByText('to_celsius', { exact: true })
  await forceClick(name)
  await active(p, 'temperatures.py')
  await expect(editor(p)).toContainText('def to_celsius')
})
test('automatic TypeScript property completion, Tab accept, undo and tab persistence', async ({
  page: p,
}) => {
  await replace(p, 'const city = { population: 30, district: "East" }\ncity')
  await p.keyboard.type('.')
  const list = p.locator('.cm-tooltip-autocomplete')
  await expect(list).toBeVisible()
  await expect(list).toContainText('population')
  await expect(list).toContainText('district')
  await p.keyboard.type('po')
  await expect(list.locator('[aria-selected=true]')).toContainText('population')
  await p.waitForTimeout(120)
  await p.keyboard.press('Tab')
  await expect(editor(p)).toContainText('city.population')
  await tab(p, 'types.ts').click()
  await tab(p, 'forecast.ts').click()
  await expect(editor(p)).toContainText('city.population')
  await p.keyboard.press(mod + '+z')
  await expect(editor(p)).not.toContainText('city.population')
})
test('immediately closing a new Python file saves it before removing its tab', async ({ page: p }) => {
  await button(p, '新建').click()
  await button(p, '新建文件').click()
  await p.getByLabel('文件名', { exact: true }).fill('tools/scratch.py')
  await button(p, '创建').click()
  await active(p, 'scratch.py')
  await expect(p.getByRole('treeitem', { name: 'scratch.py' })).toBeVisible()
  await p.keyboard.insertText('def compute_area(x):\n    return x * x\n\n')
  await p.keyboard.type('comp', { delay: 45 })
  await expect(p.locator('.cm-tooltip-autocomplete')).toContainText('compute_area')
  await p.keyboard.press('Escape')
  await button(p, '关闭 tools/scratch.py').click()
  await expect(tab(p, 'scratch.py')).toHaveCount(0)
  await expect(p.getByRole('dialog')).toHaveCount(0)
  await p.reload()
  await button(p, '快速查找').click()
  await p.getByLabel('查找文件或符号').fill('scratch')
  await p.keyboard.press('Enter')
  await expect(editor(p)).toContainText('return x * x')
})
test('auto-save persists the last edit silently, including edits to multiple tabs', async ({
  page: p,
}) => {
  await replace(p, 'const temperature = ')
  await p.keyboard.type('32')
  await expect(p.locator('.save-status')).toContainText('已保存')
  await expect(p.locator('.toast')).toHaveCount(0)
  await replace(p, 'const temperature = 12')
  await tab(p, 'types.ts').click()
  await replace(p, 'type Place = string')
  await p.evaluate(() => window.dispatchEvent(new Event('blur')))
  await expect(p.locator('.save-status')).toContainText('已保存')
  await p.reload()
  await expect(editor(p)).toHaveText('const temperature = 12')
  await tab(p, 'types.ts').click()
  await expect(editor(p)).toHaveText('type Place = string')
})
test('auto-save can be disabled, with manual save and close confirmation still available', async ({
  page: p,
}) => {
  await button(p, '编辑器设置').click()
  const toggle = p.getByRole('switch', { name: /自动保存/ })
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await toggle.click()
  await p.reload()
  await button(p, '编辑器设置').click()
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await p.keyboard.press('Escape')
  await replace(p, 'const manual = 1')
  await p.waitForTimeout(700)
  await expect(p.locator('.save-status')).toHaveText('未保存')
  await button(p, '关闭 src/services/forecast.ts').click()
  await expect(p.getByRole('dialog')).toContainText('尚未保存')
  await button(p, '保存').click()
  await expect(tab(p, 'forecast.ts')).toHaveCount(0)
  await p.reload()
  await expect(editor(p)).toHaveText('const manual = 1')
})
test('finds symbols, searches the project, and diagnoses TypeScript mistakes', async ({ page: p }) => {
  await button(p, '快速查找').click()
  await p.getByLabel('查找文件或符号').fill('@toCelsius')
  await expect(p.locator('.find-list')).toContainText('format.ts')
  await p.keyboard.press('Enter')
  await active(p, 'format.ts')
  await p.getByTitle(/全局搜索/).click()
  await p.getByPlaceholder('搜索项目内容').fill('toCelsius')
  await expect(p.locator('.result-hit').first()).toBeVisible()
  await replace(p, 'const a: number = "a"')
  await expect(p.locator('.cm-lintRange-error').first()).toBeVisible()
  await p.getByTitle('当前文件问题', { exact: true }).click()
  await expect(p.locator('.issue').first()).toContainText('not assignable')
})
test('small window preserves scrolling, active line and keyboard navigation', async ({ page: p }) => {
  await p.setViewportSize({ width: 770, height: 510 })
  await expect(p.locator('.status-language')).toBeInViewport()
  await tab(p, 'main.ts').click()
  await p
    .locator('.cm-line')
    .filter({ hasText: 'await getForecast' })
    .getByText('getForecast', { exact: true })
    .click()
  await p.keyboard.press(mod + '+b')
  await active(p, 'forecast.ts')
  await expect(p.locator('.cm-activeLine')).toContainText('function getForecast')
  await expect(p.locator('.cm-activeLine')).toBeInViewport()
  await expect(p.locator('.status-language')).toBeInViewport()
})
test('browser filesystem support preserves encoding and local edits', async ({
  page: p,
  browserName,
}) => {
  // WebKit makes files available via the file input / download path instead of showDirectoryPicker.
  if (browserName === 'webkit') {
    const selecting = p.waitForEvent('filechooser')
    await p.locator('.project-button').click()
    await p.getByText('打开文件…').click()
    const input = await selecting
    await input.setFiles({
      name: 'local.py',
      mimeType: 'text/plain',
      buffer: Buffer.from('\uFEFFanswer = 42\r\n'),
    })
    await active(p, 'local.py')
    await expect(editor(p)).toContainText('answer = 42')
    const downloads: string[] = []
    p.on('download', (d) => downloads.push(d.suggestedFilename()))
    await replace(p, 'answer = 73\n')
    await p.waitForTimeout(700)
    expect(downloads).toEqual([])
    const saving = p.waitForEvent('download')
    await p.keyboard.press(mod + '+s')
    const copy = await saving
    expect(copy.suggestedFilename()).toBe('local.py')
    expect(await readFile(await copy.path(), 'utf8')).toBe('\uFEFFanswer = 73\r\n')
    return
  }
  const init = '\uFEFFimport { greet } from "./greet"\r\nconst user = greet("Lin")\r\n'
  await p.evaluate(async (initial) => {
    const root = await navigator.storage.getDirectory()
    const dir = await root.getDirectoryHandle('fixture', { create: true })
    for (const [path, text] of [
      ['main.ts', initial],
      ['greet.ts', 'export function greet(name: string) { return { name } }\n'],
    ]) {
      const file = await dir.getFileHandle(path, { create: true })
      const writer = await file.createWritable()
      await writer.write(text)
      await writer.close()
    }
    Object.defineProperty(window, 'showDirectoryPicker', { value: async () => dir })
  }, init)
  await p.getByTitle(/^打开项目/).click()
  await expect(p.locator('.project-button')).toContainText('fixture')
  await active(p, 'main.ts')
  await p
    .locator('.cm-line')
    .filter({ hasText: 'const user' })
    .getByText('greet', { exact: true })
    .click({ modifiers: ['Meta'] })
  await active(p, 'greet.ts')
  await p.keyboard.press('Alt+ArrowLeft')
  await replace(p, 'const n = 1\n')
  await expect(p.locator('.save-status')).toContainText('已保存')
  const bytes = await p.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('fixture')
    const file = await dir.getFileHandle('main.ts')
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(
      await (await file.getFile()).arrayBuffer(),
    )
    const stream = await file.createWritable()
    await stream.write('external edit')
    await stream.close()
    return text
  })
  expect(bytes).toBe('\uFEFFconst n = 1\r\n')
  await replace(p, 'const n = 2')
  await expect(p.locator('.toast')).toContainText('未覆盖')
  await expect(p.locator('.save-status')).toContainText('未保存')
  await button(p, '关闭 main.ts').click()
  await expect(p.getByRole('dialog')).toContainText('尚未保存')
  await button(p, '取消').click()
  await expect(editor(p)).toContainText('const n = 2')
  expect(
    await p.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('fixture')
      return (await (await dir.getFileHandle('main.ts')).getFile()).text()
    }),
  ).toBe('external edit')
})
test('unsaved type changes are immediately visible in another file', async ({ page: p }) => {
  await tab(p, 'types.ts').click()
  await replace(p, 'export interface WeatherReport { stationId: number }')
  await tab(p, 'forecast.ts').click()
  await replace(
    p,
    "import { fetchWeather } from './client'\nasync function show(){\n  const report = await fetchWeather('Paris')\n  report",
  )
  await p.keyboard.type('.')
  const list = p.locator('.cm-tooltip-autocomplete')
  await expect(list).toContainText('stationId')
  await expect(list).not.toContainText('daily')
})

test('Alt drag edits every row in a rectangle and one undo restores every row', async ({ page: p }) => {
  const initial = ['aaa111', 'bbb222', 'ccc333']
  await replace(p, initial.join('\n'))
  const lines = editor(p).locator('.cm-line')
  await expect(lines).toHaveText(initial)
  const [start, end] = await lines.evaluateAll((rows) =>
    [rows[0], rows[2]].map((row, i) => {
      const range = document.createRange()
      range.selectNodeContents(row)
      const rect = range.getBoundingClientRect()
      return { x: i ? rect.right - 1 : rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    }),
  )
  await p.keyboard.down('Alt')
  await p.mouse.move(start.x, start.y)
  await p.mouse.down()
  await p.mouse.move(end.x, end.y, { steps: 8 })
  await p.mouse.up()
  await p.keyboard.up('Alt')
  await p.keyboard.press('x')
  expect(await lines.allTextContents()).toEqual(['aaax', 'bbbx', 'cccx'])
  await p.keyboard.press(mod + '+z')
  await expect(lines).toHaveText(initial)
})
