import { expect, test, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildBridge, connectDesktop } from './desktop'
import { put } from './mavenFixture'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const editor = (p: Page) => p.locator('.current .cm-content')
const check = (p: Page) => p.locator('.check-code')
async function replace(p: Page, text: string) {
  await editor(p).focus()
  await p.keyboard.press(mod + '+a')
  await p.keyboard.insertText(text)
}

for (const [path, bad, good, formatted] of [
  ['test.json', '{"a":}', '{"a":1}', '"a": 1'],
  ['test.yaml', 'x: [', 'x: [1,2]', 'x: [1, 2]'],
  ['test.xml', '<a><b></a>', '<a  x = "1"><b/></a>', 'x="1"'],
  ['test.sql', 'select x from ;', 'select x,y from t where y=1', 'y = 1'],
  ['test.mysql', 'select x from ;', 'select x,y from t where y=1', 'y = 1'],
  ['test.ts', 'let n: number = "a"', 'let n:number=3', 'n: number = 3'],
  ['test.jsx', 'const x = (', 'const x=<a/>', 'x = <a />'],
  ['test.c', 'int f(){int n = ;}', 'int f(){return 1+1;}', 'return 1 + 1'],
  ['test.cpp', 'int f(){int n = ;}', 'int f(){return 1+1;}', 'return 1 + 1'],
  ['test.rs', 'fn f(){let x:i32="a";}', 'fn f(){let x=1+1;}', 'let x = 1 + 1'],
]) {
  test(path + ' diagnostics, real formatter and one-step undo', async ({ page: p }) => {
    p.on('pageerror', (e) => {
      throw e
    })
    await p.addInitScript(
      ([path, bad]) => {
        localStorage.setItem('feather.example', JSON.stringify([[path, bad]]))
        localStorage.setItem('feather.prefs', JSON.stringify({ autoSave: false }))
      },
      [path, bad],
    )
    await p.goto('/')
    await p.locator('.tree-row[title="' + path + '"]').click()
    await expect(editor(p)).toContainText(bad)
    await expect(p.locator('.cm-lintRange-error,.cm-lintPoint-error').first()).toBeAttached()
    await replace(p, good)
    await expect(check(p)).toHaveAttribute(
      'data-check',
      /\.(cpp|c|rs)$/.test(path) ? 'partial' : 'ready',
    )
    await expect(p.locator('.cm-lintRange-error,.cm-lintPoint-error')).toHaveCount(0)
    await editor(p).locator('.cm-line').first().click({ button: 'right' })
    await p.getByRole('button', { name: '格式化代码', exact: true }).click()
    await expect(editor(p)).toContainText(formatted)
    await p.keyboard.press(mod + '+z')
    await expect(editor(p)).toHaveText(good)
  })
}

for (const suffix of ['sql', 'mysql']) {
  test(
    'formatting preserves invalid .' + suffix + ' input and its saved snapshot',
    async ({ page: p }) => {
      const path = 'query.' + suffix
      const broken = 'select x from ;'
      await p.addInitScript(
        ([path, broken]) => localStorage.setItem('feather.example', JSON.stringify([[path, broken]])),
        [path, broken],
      )
      await p.goto('/')
      await p.locator('.tree-row[title="' + path + '"]').click()
      await expect(p.locator('.cm-lintRange-error,.cm-lintPoint-error').first()).toBeAttached()
      await editor(p).focus()
      await p.keyboard.press(mod + '+Alt+l')
      await expect(p.locator('.toast')).toContainText('格式化失败')
      expect(await editor(p).locator('.cm-line').allTextContents()).toEqual([broken])
      await p.keyboard.press(mod + '+s')
      expect(await p.evaluate(() => JSON.parse(localStorage.getItem('feather.example')!))).toEqual([
        [path, broken],
      ])
    },
  )
}

test.describe('TypeScript native project', () => {
  test.beforeAll(buildBridge)
  test('loads path mappings and direct dependency declarations into read-only tabs', async ({
    page: p,
  }) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'feather-types-')))
    try {
      put(
        join(root, 'main.ts'),
        "import {getCity} from '@lib/city'\nimport {weather} from 'forecast'\nweather(getCity()).rain",
      )
      put(join(root, 'tsconfig.json'), '{"compilerOptions":{"paths":{"@lib/*":["./src/*"]}}}')
      put(join(root, 'src/city.ts'), 'export function getCity(){return "London"}')
      put(join(root, 'node_modules/forecast/package.json'), '{"types":"types.d.ts"}')
      put(
        join(root, 'node_modules/forecast/types.d.ts'),
        'export function weather(city:string): {rain:number}',
      )
      await connectDesktop(p, root)
      await p.goto('/')
      await p.locator('.tree-row[title="main.ts"]').click()
      await expect(check(p)).toHaveAttribute('data-check', 'ready')
      await expect(p.locator('.cm-lintRange-error')).toHaveCount(0)
      await editor(p)
        .getByText('getCity', { exact: true })
        .last()
        .click({ modifiers: [mod] })
      await expect(editor(p)).toContainText('London')
      await p.locator('.tree-row[title="main.ts"]').click()
      await editor(p)
        .getByText('weather', { exact: true })
        .last()
        .click({ modifiers: [mod] })
      await expect(editor(p)).toContainText('city:string')
      await expect(editor(p)).toHaveAttribute('aria-readonly', 'true')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

test('formatting repeated large JSON stays responsive and is undoable', async ({ page: p }) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'feather-large-')))
  try {
    const path = join(dir, 'cities.json')
    const rows = Array.from({ length: 1200 }, (_, i) => ({ city: '杭州🪶' + i + 'x'.repeat(1500) }))
    const raw = '[\n' + rows.map((row) => JSON.stringify(row)).join(',\n') + '\n]'
    put(path, raw)
    await connectDesktop(p, dir)
    await p.addInitScript(() =>
      localStorage.setItem('feather.prefs', JSON.stringify({ autoSave: false })),
    )
    await p.goto('/')
    await p.locator('.tree-row[title="cities.json"]').click()
    await editor(p).focus()
    await p.keyboard.press(mod + '+Alt+l')
    const modified = p.locator('.tab.active.modified')
    await expect(modified).toBeVisible()
    await expect(editor(p).locator('.cm-line').nth(2)).toContainText('"city": "杭州🪶0')
    expect(readFileSync(path, 'utf8') === raw).toBe(true)
    await p.keyboard.press(mod + '+s')
    await expect(modified).toHaveCount(0)
    expect(readFileSync(path, 'utf8') === JSON.stringify(rows, null, 2)).toBe(true)
    await p.keyboard.press(mod + '+z')
    await expect(modified).toBeVisible()
    await p.keyboard.press(mod + '+s')
    await expect(modified).toHaveCount(0)
    expect(readFileSync(path, 'utf8') === raw).toBe(true)
  } finally {
    await p.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('long document selection positions, nonzero scroll, tab switch and undo', async ({ page: p }) => {
  await p.addInitScript(() => localStorage.setItem('feather.prefs', JSON.stringify({ autoSave: false })))
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.goto('/')
  const edit = editor(p)
  await expect(p.locator('.tok-keyword').first()).toBeVisible()
  await edit.focus()
  const lines = ['const a=11111', 'const b=22222', 'const c=33333'].map(
    (x) => x + ' // ' + 'column '.repeat(8) + 'end',
  )
  const raw = Array.from({ length: 140 }, (_, i) => '// ' + i).join('\n') + '\n' + lines.join('\n')
  await p.keyboard.press(mod + '+a')
  await p.keyboard.insertText(raw)
  await p.keyboard.press(mod + '+ArrowDown')
  const rows = edit.locator('.cm-line').filter({ hasText: /^const [abc]/ })
  await expect(rows).toHaveText(lines)
  const corners = await rows.evaluateAll((lines) =>
    [lines[0], lines[2]].map((row, i) => {
      const range = document.createRange()
      const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
      while (walk.nextNode()) {
        const target = walk.currentNode
        const start = target.textContent!.indexOf(i ? '33333' : '11111')
        if (start >= 0) {
          range.setStart(target, start + 1)
          range.setEnd(target, start + 4)
          const r = range.getBoundingClientRect()
          return { x: i ? r.right - 1 : r.left + 1, y: r.top + r.height / 2 }
        }
      }
      throw Error('selection not found')
    }),
  )
  await p.keyboard.down('Alt')
  await p.mouse.move(corners[0].x, corners[0].y)
  await p.mouse.down()
  await p.mouse.move(corners[1].x, corners[1].y, { steps: 8 })
  await p.mouse.up()
  await p.keyboard.up('Alt')
  const marks = p.locator('.current .cm-selectionBackground')
  const positions = () =>
    marks.evaluateAll((items) =>
      items.map((el) => {
        const box = el.getBoundingClientRect(),
          scroll = el.closest('.cm-scroller')!
        return [box.x, box.y, box.width, scroll.scrollTop, scroll.scrollLeft]
      }),
    )
  await expect(marks).toHaveCount(3)
  const start = await positions()
  expect(start[0][3]).toBeGreaterThan(1000)
  await p.keyboard.press(mod + '+Alt+l')
  await expect(rows.first()).toContainText('const a = 11111;')
  await expect(marks).toHaveCount(3)
  await expect.poll(async () => (await positions())[0]?.[0]).toBeGreaterThan(start[0][0] + 10)
  const after = await positions()
  await p.getByRole('tab').filter({ hasText: 'types.ts' }).click()
  await p.getByRole('tab').filter({ hasText: 'forecast.ts' }).click()
  await expect(marks).toHaveCount(3)
  await expect.poll(positions).toEqual(after)
  await edit.focus()
  await p.keyboard.type('9')
  expect((await rows.allTextContents()).map((s) => s.slice(0, 14))).toEqual([
    'const a = 191;',
    'const b = 292;',
    'const c = 393;',
  ])
  await p.keyboard.press(mod + '+z')
  await p.keyboard.press(mod + '+z')
  await expect(rows).toHaveText(lines)
})

for (const suffix of ['json', 'jsonc', 'yaml', 'xml', 'sql', 'mysql']) {
  test(
    'five MiB .' + suffix + ' pauses analysis but allows formatting, undo and save',
    async ({ page: p }) => {
      test.setTimeout(60000)
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'FeatherData-')))
      try {
        const path = 'items.' + suffix
        const file = join(dir, path)
        const rows = Array.from({ length: 2048 }, (_, i) => '杭州🪶' + i + 'x'.repeat(2480))
        let text: string
        if (suffix === 'xml') {
          text = '<root  x ="1">\n' + rows.map((v) => '<item>' + v + '</item>').join('\n') + '\n</root>'
        } else if (suffix === 'yaml') {
          text = 'rows:\n' + rows.map((v) => '  - city:   ' + v).join('\n')
        } else if (suffix === 'sql' || suffix === 'mysql') {
          text = rows.map((v) => "select city from (select '" + v + "' as city) as t;").join('\n')
        } else {
          text =
            (suffix === 'jsonc' ? '// QA\n' : '') +
            '{"rows": [\n' +
            rows.map((city) => JSON.stringify({ city })).join(',\n') +
            '\n]}'
        }
        text += ' '.repeat(5 * 1024 * 1024 - Buffer.byteLength(text))
        writeFileSync(file, text)
        await connectDesktop(p, dir)
        await p.addInitScript(() =>
          localStorage.setItem('feather.prefs', JSON.stringify({ autoSave: false })),
        )
        await p.goto('/')
        await p.locator('.tree-row[title="' + path + '"]').click()
        await editor(p).focus()
        await p.keyboard.press('F12')
        await expect(p.locator('.toast')).toContainText('大文件模式已暂停代码分析')
        await expect(p.locator('.reading-status')).toContainText('已暂停')
        const dirty = p.locator('.tab.active.modified')
        await p.keyboard.press(mod + '+Alt+l')
        await expect(dirty).toBeVisible({ timeout: 20000 })
        await p.keyboard.press(mod + '+z')
        await expect(dirty).toHaveCount(0)
        await p.keyboard.press(mod + '+ArrowDown')
        await p.keyboard.press('Backspace')
        await expect(dirty).toHaveCount(1)
        await p.keyboard.press(mod + '+s')
        await expect(dirty).toHaveCount(0)
        expect(readFileSync(file).equals(Buffer.from(text.slice(0, -1)))).toBe(true)
      } finally {
        await p.close()
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )
}

test('formatted JSON crossing five MiB refuses to save, undo then edit below limit', async ({
  page: p,
}) => {
  test.setTimeout(65000)
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'FeatherExcess-')))
  const file = join(dir, 'boundary.json')
  try {
    const list = Array.from({ length: 2100 }, (_, i) => ({ city: '杭州🪶' + i + 'x'.repeat(2400) }))
    list[0].city += 'y'.repeat(5242880 - Buffer.byteLength(JSON.stringify(list)) - 8)
    const raw = JSON.stringify(list),
      source = raw + ' '.repeat(8)
    const expanded = Buffer.byteLength(JSON.stringify(list, null, 2))
    expect(Buffer.byteLength(source)).toBe(5242880)
    expect(expanded).toBeGreaterThan(5242880)
    writeFileSync(file, source)
    await connectDesktop(p, dir)
    await p.addInitScript(() =>
      localStorage.setItem('feather.prefs', JSON.stringify({ autoSave: false })),
    )
    await p.goto('/')
    await p.locator('.tree-row[title="boundary.json"]').click()
    const edit = p.locator('.current .cm-content'),
      dirty = p.locator('.tab.active.modified')
    await edit.focus()
    await p.keyboard.press(mod + '+Alt+l')
    await expect(dirty).toBeVisible()
    await expect(edit.locator('.cm-line').nth(2)).toContainText('"city": "杭州🪶0')
    await p.keyboard.press(mod + '+s')
    await expect(p.locator('.save-status button')).toBeVisible()
    await expect(p.locator('.toast')).toContainText('5 MB')
    await expect(dirty).toBeVisible()
    expect(readFileSync(file, 'utf-8') === source).toBe(true)
    await p.keyboard.press(mod + '+z')
    await expect(dirty).toHaveCount(0)
    await p.keyboard.press(mod + '+ArrowDown')
    await p.keyboard.press('Backspace')
    await expect(dirty).toHaveCount(1)
    await p.keyboard.press(mod + '+s')
    await expect(dirty).toHaveCount(0)
    expect(readFileSync(file, 'utf-8') === source.slice(0, -1)).toBe(true)
  } finally {
    await p.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
