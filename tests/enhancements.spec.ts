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
