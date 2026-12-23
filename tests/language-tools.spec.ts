import { expect, test, type Page } from '@playwright/test'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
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
