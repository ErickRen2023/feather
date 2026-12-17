import { test, expect, type Page } from '@playwright/test'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const source = (p: Page) => p.locator('.current .cm-content')
const tree = (p: Page, path: string) => p.locator('.tree-row[title="' + path + '"]')

async function replace(p: Page, text: string) {
  await source(p).focus()
  await p.keyboard.press(mod + '+a')
  await p.keyboard.insertText(text)
}
async function create(p: Page, path: string, text: string) {
  await p.keyboard.press(mod + '+n')
  await p.getByPlaceholder('文件名，如 hello.py').fill(path)
  await p.keyboard.press('Enter')
  await expect(p.locator('.tab.active')).toContainText(path.split('/').pop()!)
  await replace(p, text)
}

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (error) => {
    throw error
  })
  await page.goto('/')
  await expect(source(page)).toContainText('getForecast')
})

test('Java formatting, undo and copying a qualified method name', async ({ page: p }) => {
  const raw = 'package com.nimbus;class Sensor{int read(int x){return x+2;}}'
  await create(p, 'Sensor.java', raw)
  await source(p).getByText('read', { exact: true }).click({ button: 'right' })
  await button(p, '格式化代码').click()
  await expect(source(p)).toContainText('return x + 2;')
  await expect(source(p).locator('.cm-line').filter({ hasText: 'return' })).toHaveText(
    '        return x + 2;',
  )
  await source(p).getByText('read', { exact: true }).click({ button: 'right' })
  await button(p, '复制引用').click()
  await expect(p.locator('.toast')).toContainText('com.nimbus.Sensor#read')
  await expect(p.locator('.toast')).not.toContainText('(')
  await p.keyboard.press(mod + '+z')
  await expect(source(p)).toHaveText(raw)
})

test('Go uses gofmt tabs, supports undo and leaves invalid input untouched', async ({ page: p }) => {
  const raw = 'package demo\nfunc plus(x int)int{\nreturn x+2\n}'
  await create(p, 'demo.go', raw)
  await p.keyboard.press(mod + '+Alt+l')
  await expect(source(p)).toContainText('func plus(x int) int')
  await expect(source(p).locator('.cm-line').filter({ hasText: 'return' })).toHaveText(/\treturn x \+ 2/)
  await p.keyboard.press(mod + '+z')
  await expect(source(p)).toContainText('func plus(x int)int{')
  await replace(p, 'package demo\nfunc broken(')
  await p.keyboard.press(mod + '+Alt+l')
  await expect(p.locator('.toast')).toContainText('格式化失败')
  await expect(source(p)).toContainText('func broken(')
})

test('the structure tree nests locals under their function and keeps siblings outside', async ({
  page: p,
}) => {
  await p.getByRole('tab').filter({ hasText: 'main.ts' }).click()
  await p.keyboard.press(mod + '+7')
  const fn = p.getByRole('treeitem', { name: 'showWeather', exact: true })
  await expect(fn.getByRole('treeitem')).toHaveCount(2)
  await button(p, '折叠 showWeather').click()
  await expect(fn.getByRole('treeitem')).toHaveCount(0)
  await button(p, '展开 showWeather').click()
  await fn.getByRole('button', { name: 'panel', exact: true }).click()
  await expect(source(p)).toBeFocused()
})

test('copy from a closed file and an inactive tab without changing editor', async ({ page: p }) => {
  await tree(p, 'README.md').click({ button: 'right' })
  await button(p, '复制相对路径').click()
  await expect(p.locator('.toast')).toContainText('README.md')
  await p.getByRole('tab').filter({ hasText: 'main.ts' }).click({ button: 'right' })
  await button(p, '复制相对路径').click()
  await expect(p.locator('.toast')).toContainText('src/main.ts')
  await expect(p.locator('.tab.active')).toContainText('forecast.ts')
})

test('Markdown renders safe live content with source and preview scroll following one another', async ({
  page: p,
}) => {
  await tree(p, 'README.md').click()
  const preview = p.locator('.markdown-preview')
  const scroll = p.locator('.current .cm-scroller')
  await expect(preview.getByRole('heading', { name: 'Nimbus' })).toBeVisible()
  await expect(preview.locator('table')).toHaveCount(1)
  await expect(preview.locator('pre code')).toContainText('javac')
  const chapters = Array.from(
    { length: 45 },
    (_, i) => '## Chapter ' + (i + 1) + '\n\n' + 'Item **in bold**. '.repeat((i % 5) + 1) + '\n\n',
  ).join('')
  await replace(
    p,
    '# Title\n\n<script>window.alert(1)</script>\n\n![private](https://invalid.test/i.jpg)\n\n' +
      chapters,
  )
  await expect(preview.locator('h2')).toHaveCount(45)
  await expect(preview.locator('script, img')).toHaveCount(0)
  await expect(preview.locator('strong').first()).toHaveText('in bold')
  await expect(button(p, '同步滚动')).toHaveAttribute('aria-pressed', 'true')
  await scroll.evaluate((el) => (el.scrollTop = 0))
  await expect.poll(() => preview.evaluate((el) => el.scrollTop)).toBeLessThan(3)
  await preview
    .getByText('Chapter 21', { exact: true })
    .evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(800)
  const top = await scroll.boundingBox()
  await expect
    .poll(async () => {
      const line = await source(p)
        .locator('.cm-line')
        .filter({ hasText: 'Chapter 21' })
        .boundingBox({ timeout: 1000 })
      return line ? Math.abs(line.y - top!.y) : Infinity
    })
    .toBeLessThan(36)
  await scroll.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await expect
    .poll(() => preview.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBeLessThan(4)
  await button(p, '同步滚动').click()
  await preview.evaluate((el) => (el.scrollTop = 0))
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(900)
  await button(p, '仅预览').click()
  await expect(source(p)).toBeHidden()
  await button(p, '仅编辑').click()
  await expect(preview).toHaveCount(0)
  await expect(source(p)).toBeVisible()
  await button(p, '编辑和预览').click()
  await expect(preview.locator('h1')).toHaveText('Title')
  await p.keyboard.press(mod + '+7')
  await expect(
    p.getByRole('treeitem', { name: 'Title', exact: true }).getByRole('treeitem'),
  ).toHaveCount(45)
})

test('the long Java sample pins the class, quarter and month and jumps to a sticky header', async ({
  page: p,
}) => {
  await tree(p, 'tools/WeatherYear.java').click()
  await expect(source(p).locator('.tok-keyword').first()).toBeVisible()
  await p.locator('.cm-scroller').evaluate((el) => (el.scrollTop = el.scrollHeight * 0.5))
  const pinned = p.locator('.sticky-headers button')
  await expect(pinned).toHaveCount(3)
  await expect(pinned.first()).toContainText('class WeatherYear')
  await expect(pinned.nth(1)).toContainText('Quarter')
  const label = await pinned.last().locator('code').textContent()
  await pinned.last().click()
  await expect(p.locator('.cm-activeLine')).toContainText(label!.trim())
})

test('zoom follows the hovered split, stays compact and opens font settings', async ({ page: p }) => {
  await p.getByRole('tab').filter({ hasText: 'main.ts' }).click({ button: 'right' })
  await button(p, '向右拆分').click()
  const panes = p.locator('.editor-group')
  await expect(panes).toHaveCount(2)
  const target = panes.first()
  await target
    .locator('.cm-scroller')
    .dispatchEvent('wheel', { deltaY: -105, metaKey: mod === 'Meta', ctrlKey: mod === 'Control' })
  const notice = target.locator('.zoom-notice')
  await expect(notice).toBeVisible()
  const a = (await target.locator('.editor').boundingBox())!,
    b = (await notice.boundingBox())!
  expect(Math.abs(a.x + a.width / 2 - b.x - b.width / 2)).toBeLessThan(2)
  expect(a.y + a.height - b.y - b.height).toBeCloseTo(12, 0)
  expect(b.height).toBeLessThanOrEqual(32)
  await button(p, '字体设置').click()
  await expect(button(p, '字体')).toHaveAttribute('aria-pressed', 'true')
})

test('overloaded Java calls share a qualified reference, declarations retain the signature', async ({
  page: p,
}) => {
  await create(
    p,
    'Meter.java',
    [
      'package dev.nimbus;',
      'class Meter {',
      '  int value(int a) { return a; }',
      '  int value() { return value(1); }',
      '}',
    ].join('\n'),
  )
  const names = source(p).getByText('value', { exact: true })
  await names.last().click({ button: 'right' })
  await button(p, '复制引用').click()
  await expect(p.locator('.toast')).toHaveText(/dev\.nimbus\.Meter#value$/)
  await names.first().click({ button: 'right' })
  await button(p, '复制方法签名').click()
  await expect(p.locator('.toast')).toContainText('dev.nimbus.Meter#value(int)')
})

test('Java formatting ignores stale results and never replaces invalid source', async ({ page: p }) => {
  await create(p, 'Fresh.java', 'class Fresh{int a=3;}')
  await source(p).evaluate((el, mac) => {
    el.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'l',
        code: 'KeyL',
        bubbles: true,
        cancelable: true,
        metaKey: mac,
        ctrlKey: !mac,
        altKey: true,
      }),
    )
    document.execCommand('insertText', false, '// typed')
  }, mod === 'Meta')
  await expect(p.locator('.toast')).toContainText('内容已变化')
  await expect(source(p)).toContainText('class Fresh{int a=3;}// typed')
  await replace(p, 'class Fresh { void oops(')
  await p.keyboard.press(mod + '+Alt+l')
  await expect(p.locator('.toast')).toContainText('格式化失败')
  await expect(source(p)).toHaveText('class Fresh { void oops(')
})

test('line height accepts a decimal multiplier, syncs with the slider and persists', async ({
  page: p,
}) => {
  await button(p, '编辑器设置').click()
  await button(p, '字体').click()
  const input = p.getByRole('spinbutton', { name: '行距' })
  const slider = p.getByRole('slider', { name: '调整行距' })
  await expect(p.locator('.line-height-controls')).toContainText('倍')
  await input.fill('1.57')
  await input.press('Enter')
  await expect(slider).toHaveValue('1.57')
  const computed = await p
    .locator('.code-preview')
    .first()
    .evaluate((el) => parseFloat(getComputedStyle(el).lineHeight))
  expect(computed).toBeCloseTo(14 * 1.57, 2)
  await slider.press('ArrowRight')
  await expect(input).toHaveValue('1.58')
  await input.fill('')
  await input.blur()
  await expect(input).toHaveValue('1.58')
  await input.fill('4')
  await input.blur()
  await expect(input).toHaveValue('2.40')
  await input.fill('')
  await input.pressSequentially('1.75')
  await input.press('Enter')
  await p.reload()
  await expect(p.locator('.cm-scroller').first()).toHaveCSS('line-height', '24.5px')
  await button(p, '编辑器设置').click()
  await button(p, '字体').click()
  await expect(input).toHaveValue('1.75')
})

test('Forecast.days owns its inline fields and named arrays expand to the original declaration', async ({
  page: p,
}) => {
  await tree(p, 'src/types.ts').click()
  await p.keyboard.press(mod + '+7')
  const forecast = p.getByRole('treeitem', { name: 'Forecast', exact: true })
  const days = forecast.getByRole('treeitem', { name: 'days', exact: true })
  await expect(days.getByRole('treeitem')).toHaveCount(4)
  await expect(days).not.toContainText('updatedAt')
  await button(p, '折叠 days').click()
  await expect(days.getByRole('treeitem')).toHaveCount(0)
  await expect(forecast).toContainText('updatedAt')
  await button(p, '展开 days').click()
  await days.getByRole('button', { name: 'date', exact: true }).click()
  await expect(p.locator('.cm-activeLine')).toContainText('date: string')
  await button(p, '展开 daily').click()
  const daily = p.getByRole('treeitem', { name: 'daily', exact: true })
  await expect(daily).toContainText('daily: WeatherPoint[]')
  await expect(daily.getByRole('treeitem')).toHaveCount(4)
  await daily.getByRole('button', { name: 'time', exact: true }).click()
  await expect(p.locator('.cm-activeLine')).toContainText('time: number')
})

test('structure marks self and mutual cycles without treating shared types as cycles', async ({
  page: p,
}) => {
  await create(
    p,
    'nodes.ts',
    [
      'interface Tree { self?: Tree; left: Leaf[]; right: Array<Leaf>; nested: { child: { value: string } } }',
      'interface Leaf { owner: Tree | null; title: string }',
      'const config = { user: { name: "sample" } }, sibling = 5',
    ].join('\n'),
  )
  await p.keyboard.press(mod + '+7')
  const root = p.getByRole('treeitem', { name: 'Tree', exact: true })
  const self = root.getByRole('treeitem', { name: 'self', exact: true })
  await expect(self).toContainText('循环引用')
  await expect(self.locator('.outline-toggle button, button.outline-toggle')).toHaveCount(0)
  await expect(root.getByRole('treeitem', { name: 'child', exact: true })).toContainText('value')
  for (const field of ['left', 'right']) {
    await button(p, '展开 ' + field).click()
    const member = root.getByRole('treeitem', { name: field, exact: true })
    await expect(member.getByRole('treeitem', { name: 'owner', exact: true })).toContainText('循环引用')
    await expect(member.getByRole('treeitem', { name: 'title', exact: true })).not.toContainText(
      '循环引用',
    )
  }
  await expect(root.locator('.outline-cycle')).toHaveCount(3)
  const config = p.getByRole('treeitem', { name: 'config', exact: true })
  await expect(config.getByRole('treeitem', { name: 'user', exact: true })).toContainText('name')
  await expect(config).not.toContainText('sibling')
})

test('structure resolves an imported type and marks its return edge across files', async ({
  page: p,
}) => {
  await create(
    p,
    'children.ts',
    "import type { Root } from './parent'\nexport interface Child { parent: Root; code: string }",
  )
  await create(
    p,
    'parent.ts',
    "import type { Child as Item } from './children'\nexport interface Root { items: Item[] }",
  )
  await p.keyboard.press(mod + '+7')
  await button(p, '展开 items').click({ timeout: 6000 })
  const items = p.getByRole('treeitem', { name: 'items', exact: true })
  await expect(items.getByRole('treeitem', { name: 'parent', exact: true })).toContainText('循环引用')
  await items.getByRole('button', { name: 'code', exact: true }).click()
  await expect(p.locator('.tab.active')).toContainText('children.ts')
  await expect(p.locator('.cm-activeLine')).toContainText('code: string')
})
