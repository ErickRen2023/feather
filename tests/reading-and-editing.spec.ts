import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildBridge, connectDesktop } from './desktop'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const code = (p: Page) => p.locator('.current .cm-content')
const tab = (p: Page, file: string) => p.getByRole('tab').filter({ hasText: file })
async function replace(p: Page, text: string) {
  await code(p).focus()
  await p.keyboard.press(mod + '+a')
  await p.keyboard.insertText(text)
}

test('read Nimbus from a symbol to its callers, split, bookmark and return to the README', async ({
  page: p,
}) => {
  await p.goto('/')
  await expect(p.locator('.tree-row[title="src/services/forecast.ts"]')).toBeVisible()
  await p.keyboard.press(mod + '+p')
  await p.getByLabel('查找文件或符号').fill('@fetchWeather')
  await expect(p.locator('.find-list')).toContainText('client.ts')
  await p.keyboard.press('Enter')
  await expect(p.locator('.tab.active')).toContainText('client.ts')
  await p.keyboard.press(mod + '+7')
  await expect(p.locator('.outline-tree')).toContainText('fetchWeather')
  await tab(p, 'forecast.ts').click()
  const call = code(p)
    .locator('.cm-line')
    .filter({ hasText: 'await fetchWeather' })
    .getByText('fetchWeather', { exact: true })
  await call.click({ modifiers: [mod] })
  await expect(p.locator('.status')).toContainText('行 5')
  await p.keyboard.press('Shift+F12')
  const refs = p.locator('.navigation-popup')
  await expect(refs).toContainText('forecast.ts')
  await refs.getByRole('option').first().click()
  await expect(p.locator('.cm-activeLine')).toContainText('await fetchWeather')
  await tab(p, 'forecast.ts').click({ button: 'right' })
  await p.getByRole('button', { name: '向右拆分', exact: true }).click()
  await expect(p.locator('.editor-group')).toHaveCount(2)
  await call.click()
  await p.keyboard.press('F3')
  await expect(p.locator('.current .cm-bookmarked')).toHaveCount(1)
  await p.keyboard.press('F12')
  await expect(code(p)).toContainText('function fetchWeather')
  await p.keyboard.press('Alt+ArrowLeft')
  await expect(code(p)).toContainText('await fetchWeather')
  await p.keyboard.press('Alt+ArrowRight')
  await expect(code(p)).toContainText('function fetchWeather')
  await p.keyboard.press(mod + '+p')
  await p.getByLabel('查找文件或符号').fill('README.md')
  await p.keyboard.press('Enter')
  await expect(p.locator('.markdown-preview h1')).toHaveText('Nimbus')
})

test.describe('React project', () => {
  test.beforeAll(buildBridge)
  test('TSX resolves an inherited alias, completes cross-file changes, navigates references and saves a Git diff', async ({
    page: p,
  }) => {
    const root = mkdtempSync(join(tmpdir(), 'Feather React 中文-'))
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
    try {
      mkdirSync(join(root, 'src'))
      writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ extends: './base.json' }))
      writeFileSync(
        join(root, 'base.json'),
        JSON.stringify({
          compilerOptions: { baseUrl: '.', paths: { '@ui/*': ['src/*'] }, jsx: 'preserve' },
        }),
      )
      writeFileSync(
        join(root, 'src/Card.tsx'),
        'export const model = { name: "上海" }\nexport function Card(p: {name:string}) { return <b>{p.name}</b> }',
      )
      const header = "import {Card, model} from '@ui/Card'\n"
      writeFileSync(join(root, 'main.tsx'), header + 'export const app = <Card name={model.name} />')
      git('init', '-b', 'main')
      git('add', '.')
      git(
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgSign=false',
        '-c',
        'core.hooksPath=.git/no-hooks',
        'commit',
        '-m',
        'init',
      )
      await connectDesktop(p, root)
      await p.goto('/')
      const card = code(p).getByText('Card', { exact: true }).last()
      await expect(card).toBeVisible()
      await expect(p.locator('.status')).not.toContainText('正在索引')
      await card.click({ modifiers: [mod] })
      await expect(code(p)).toContainText('function Card')
      await replace(
        p,
        'export const model={name:"上海",district:"黄浦"}\nexport function Card(p: {name:string}) { return <b>{p.name}</b> }',
      )
      await tab(p, 'main.tsx').click()
      await replace(p, header + 'export const district=model')
      await p.keyboard.type('.')
      await expect(p.locator('.cm-tooltip-autocomplete')).toContainText('district')
      await p.keyboard.press('Escape')
      await replace(p, header + 'export const app=<Card name={model.district}/>')
      await p.keyboard.press(mod + '+Alt+l')
      await expect(code(p)).toContainText('app = <Card name={model.district} />')
      await expect
        .poll(() => readFileSync(join(root, 'main.tsx'), 'utf8'))
        .toContain('app = <Card name={model.district} />')
      await card.click({ modifiers: [mod] })
      await expect(code(p)).toContainText('function Card')
      await p.keyboard.press('Shift+F12')
      await expect(p.locator('.navigation-popup')).toContainText('main.tsx')
      await p.keyboard.press('Escape')
      await p.keyboard.press(mod + '+9')
      await expect(p.locator('.git-file')).toHaveCount(2)
      expect(git('diff', '--name-only')).toBe('main.tsx\nsrc/Card.tsx')
      expect(git('diff')).toContain('黄浦')
      await expect(p.locator('.cm-merge-b .cm-content')).toContainText('district')
    } finally {
      await p.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
