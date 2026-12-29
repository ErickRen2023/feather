import { test, expect, type Page } from '@playwright/test'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildBridge, connectDesktop } from './desktop'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const code = (p: Page) => p.locator('.cm-content')
const active = (p: Page) => p.locator('[role=tab][aria-selected=true]')
const station = readFileSync('examples/nimbus/tools/Station.java', 'utf8')
const bad = station.trimEnd().slice(0, -1) + '\n    String a = 1;\n}\n'
async function replace(p: Page, text: string) {
  await code(p).focus()
  await p.keyboard.press(mod + '+a')
  await p.keyboard.insertText(text)
}
async function javaSettings(p: Page) {
  await button(p, '编辑器设置').click()
  await button(p, '语言插件').click()
  await p.getByLabel('搜索语言插件').fill('.java')
  await button(p, '前往 Java 语言设置').click()
  await expect(p.getByRole('heading', { name: 'Java 语言设置' })).toBeVisible()
  await expect(p.locator('.plugin-list')).toBeHidden()
}

test('browser catches issue #3 in the sample, clears the error on correction and respects the Java toggle', async ({
  page: p,
}) => {
  await p.goto('/')
  await p.getByRole('treeitem', { name: 'Station.java' }).click()
  await expect(active(p)).toContainText('Station.java')
  await replace(p, bad)
  await expect(p.locator('.cm-lintRange-error')).toHaveText('1')
  await p.locator('.check-code').click()
  await expect(p.locator('.issue')).toContainText('int')
  await expect(p.locator('.issue')).toContainText('第 17 行')
  await javaSettings(p)
  await expect(p.locator('.jdk-settings')).toContainText('网页版')
  await button(p, '语言插件').click()
  await expect(p.getByLabel('搜索语言插件')).toHaveValue('.java')
  await p.getByRole('switch', { name: 'Java', exact: true }).click()
  await expect(p.locator('.issue,.cm-lintRange-error')).toHaveCount(0)
  await p.getByRole('switch', { name: 'Java', exact: true }).click()
  await p.keyboard.press('Escape')
  await expect(p.locator('.issue')).toHaveCount(1)
  await replace(p, bad.replace('String a = 1;', 'String a = "ok";'))
  await expect(p.locator('.issue,.cm-lintRange-error')).toHaveCount(0)
  await replace(p, 'class Station { String name = ; }')
  await expect(p.locator('.issue').first()).toContainText('语法')
})

test.describe('desktop Java', () => {
  let folder: string
  let config: string
  test.beforeAll(buildBridge)
  test.beforeEach(async ({ page: p }) => {
    test.skip(
      spawnSync('javac', ['-version']).status !== 0,
      'A JDK is required for the desktop integration tests',
    )
    folder = mkdtempSync(join(tmpdir(), 'feather java-'))
    config = mkdtempSync(join(tmpdir(), 'feather java settings-'))
    await connectDesktop(p, folder, false, config)
  })
  test.afterEach(async ({ page: p }) => {
    await p.close()
    if (folder) rmSync(folder, { recursive: true, force: true })
    if (config) rmSync(config, { recursive: true, force: true })
  })
  test('javac completes generic ArrayList members and hovers unsaved calls', async ({ page: p }) => {
    writeFileSync(join(folder, 'Main.java'), 'class Main {}')
    await p.goto('/')
    const prefix =
      'import java.util.ArrayList;\nclass Main { void run(){ var list = new ArrayList<String>(); list.'
    await replace(p, prefix + 'a')
    await p.keyboard.type('d')
    await expect(p.locator('.cm-tooltip-autocomplete')).toContainText('add')
    await expect(p.locator('.cm-tooltip-autocomplete')).toContainText('String')
    await p.keyboard.press('Escape')
    await replace(p, prefix + 'add("hi"); } }')
    await code(p).getByText('add', { exact: true }).hover()
    await expect(p.locator('.signature')).toContainText('add(')
    await expect(p.locator('.signature')).toContainText('ArrayList')
    const remaining = '0, "hi"); } }'
    await replace(p, prefix + 'add(' + remaining)
    for (let i = 0; i < remaining.length; i++) await p.keyboard.press('ArrowLeft')
    await expect(p.locator('.parameters strong')).toHaveText('int')
  })

  test('checks unsaved edits with javac, persists JDK choice and opens String without enabling writes', async ({
    page: p,
  }) => {
    const path = join(folder, 'Main.java')
    const source = 'class Main { String message() { return "hello"; } }'
    writeFileSync(path, source)
    await p.addInitScript(() =>
      localStorage.setItem('feather.prefs', JSON.stringify({ autoSave: false })),
    )
    await p.goto('/')
    await expect(active(p)).toContainText('Main.java')
    await javaSettings(p)
    const current = p.getByLabel('当前 JDK')
    await expect(current).toBeEnabled()
    const count = await p.locator('.jdk-item').count()
    await button(p, '添加 JDK').click()
    await expect(current).not.toHaveValue('')
    await expect(p.locator('.jdk-item')).toHaveCount(count)
    const home = await current.inputValue()
    const row = p.locator('.jdk-item').filter({ has: p.getByTitle(home, { exact: true }) })
    await row.getByRole('button', { name: /重命名/ }).click()
    await p.getByLabel('JDK 名称').fill('日常开发')
    await button(p, '保存名称').click()
    await expect(row).toContainText('日常开发')
    await p.reload()
    await expect(active(p)).toContainText('Main.java')
    await javaSettings(p)
    await expect(current).toHaveValue(home)
    await expect(row).toContainText('日常开发')
    await button(p, '移除 日常开发').click()
    await button(p, '确认移除').click()
    await expect(row).toHaveCount(0)
    await expect(current).toHaveValue('')
    await button(p, '扫描本机').click()
    await expect(p.locator('.jdk-item')).toHaveCount(count)
    await expect(row).not.toContainText('日常开发')
    await p.keyboard.press('Escape')
    await replace(p, source.replace('"hello"', '123'))
    await expect(p.locator('.cm-lintRange-error')).toHaveText('123')
    await p.locator('.check-code').click()
    await expect(p.locator('.issue')).toContainText('String')
    expect(readFileSync(path, 'utf8')).toBe(source)
    await replace(p, source)
    await expect(p.locator('.issue,.cm-lintRange-error')).toHaveCount(0)
    await code(p)
      .getByText('String', { exact: true })
      .click({ modifiers: [mod] })
    await expect(active(p)).toContainText('String.java')
    await expect(p.locator('.crumbs')).toContainText('java.base/java/lang')
    await expect(code(p)).toHaveAttribute('contenteditable', 'false')
    await expect(code(p)).toContainText('class String')
    await expect(p.locator('.save-status')).toContainText('只读')
    await p.keyboard.press(mod + '+s')
    await p.keyboard.press('Alt+ArrowLeft')
    await expect(active(p)).toContainText('Main.java')
    await p.keyboard.press('Alt+ArrowRight')
    await expect(active(p)).toContainText('String.java')
    expect(readFileSync(path, 'utf8')).toBe(source)
  })
  test('switches JDKs, restores per-JDK standards and rechecks the live buffer', async ({ page: p }) => {
    const path = join(folder, 'Main.java')
    const source = 'class Main { String text = "ab".repeat(2); }'
    writeFileSync(path, source)
    await p.goto('/')
    await expect(active(p)).toContainText('Main.java')
    await javaSettings(p)
    const current = p.getByLabel('当前 JDK')
    const standard = p.getByRole('combobox', { name: 'Java 语言标准' })
    await expect(current).toBeEnabled()
    const options = current.locator('option:not([value=""])')
    const first = await options.first().getAttribute('value')
    await current.selectOption(first!)
    await expect(current).toHaveValue(first!)
    await standard.click()
    const java8 = p.getByRole('option', { name: /^Java 8.*Lambda/ })
    test.skip(!(await java8.count()), 'JDK lacks --release 8')
    await java8.click()
    await expect(standard).toHaveText('Java 8')
    await expect(p.locator('.cm-lintRange-error')).toContainText('repeat')
    if ((await options.count()) > 1) {
      const second = await options.nth(1).getAttribute('value')
      await current.selectOption(second!)
      await expect(current).toHaveValue(second!)
      await expect(standard).toContainText('跟随 JDK')
      await expect(p.locator('.cm-lintRange-error')).toHaveCount(0)
      await current.selectOption(first!)
      await expect(standard).toHaveText('Java 8')
    }
    await p.reload()
    await expect(active(p)).toContainText('Main.java')
    await expect(p.locator('.cm-lintRange-error')).toContainText('repeat')
    await button(p, '编辑器设置').click()
    await button(p, 'Java 语言设置').click()
    await expect(current).toHaveValue(first!)
    await expect(standard).toHaveText('Java 8')
    await standard.press('Enter')
    await standard.press('Home')
    await standard.press('Enter')
    await expect(standard).toContainText('跟随 JDK')
    await expect(p.locator('.cm-lintRange-error')).toHaveCount(0)
    expect(readFileSync(path, 'utf8')).toBe(source)
  })
  test('shows supported milestones, preserves other levels and dismisses only the open picker', async ({
    page: p,
  }) => {
    writeFileSync(join(folder, 'Main.java'), 'class Main {}')
    await p.setViewportSize({ width: 720, height: 470 })
    await p.goto('/')
    await javaSettings(p)
    const picker = p.getByRole('combobox', { name: 'Java 语言标准' })
    const list = p.getByRole('listbox', { name: '可选 Java 语言标准' })
    const levels = list.getByRole('option')
    await expect(picker).toBeEnabled()
    await picker.press('ArrowDown')
    await expect(levels.first()).toHaveAttribute('aria-selected', 'true')
    const names = () => levels.locator('span').allTextContents()
    const short = await names()
    expect(short[0]).toBe('跟随 JDK')
    await expect(list).not.toContainText('Java 10')
    await expect(list).toContainText('HTTP 客户端')
    await picker.press('ArrowDown')
    await picker.press('Escape')
    await expect(list).toBeHidden()
    await expect(picker).toBeFocused()
    await expect(picker).toContainText('跟随 JDK')
    await picker.click()
    await button(p, '显示全部版本').click()
    const all = await names()
    expect(all.length).toBeGreaterThan(short.length)
    expect(short).toEqual(
      all.filter((name) =>
        ['跟随 JDK', 'Java 8', 'Java 11', 'Java 17', 'Java 21', 'Java 25'].includes(name),
      ),
    )
    await button(p, '只显示主要版本').click()
    expect(await names()).toEqual(short)
    await p.getByRole('heading', { name: 'Java 语言设置' }).click()
    await expect(list).toBeHidden()
    await picker.click()
    await button(p, '显示全部版本').click()
    const extra = all.find((name) => !short.includes(name))!
    await levels.filter({ hasText: extra }).click()
    await expect(picker).toHaveText(extra)
    await picker.click()
    await expect(levels.filter({ hasText: extra })).toHaveAttribute('aria-selected', 'true')
    await picker.press('Home')
    await picker.press('ArrowDown')
    await picker.press('Enter')
    await expect(picker).toHaveText(all[1])
    await p.keyboard.press('Escape')
    await expect(p.getByRole('dialog')).toHaveCount(0)
  })

  test('resolves a real local JAR with sources and a binary-only class', async ({ page: p }) => {
    // The normal downloader checks the pinned digest even for cached jars.
    if (process.env.FEATHER_TEST_CFR) {
      mkdirSync(join(config, 'tools'), { recursive: true })
      copyFileSync(process.env.FEATHER_TEST_CFR, join(config, 'tools', 'cfr-0.152.jar'))
    }
    test.setTimeout(90000)
    const bin = join(folder, 'classes'),
      libs = join(folder, 'libs')
    mkdirSync(libs)
    mkdirSync(bin)
    // Keep the dependency's source outside the editor project so only the JAR can satisfy the jump.
    const external = mkdtempSync(join(tmpdir(), 'feather-jar-src-'))
    try {
      mkdirSync(join(external, 'demo'))
      for (const name of ['Greeter', 'Binary']) {
        const file = 'demo/' + name + '.java'
        writeFileSync(
          join(external, file),
          'package demo; public class ' +
            name +
            ' { public static String message() { return "Jar source"; } }',
        )
        execFileSync('javac', ['-proc:none', '-d', bin, file], { cwd: external })
        execFileSync('jar', ['cf', join(libs, name + '.jar'), '-C', bin, 'demo/' + name + '.class'])
        if (name === 'Greeter')
          execFileSync('jar', ['cf', join(libs, name + '-sources.jar'), file], { cwd: external })
      }
    } finally {
      rmSync(external, { recursive: true, force: true })
    }
    writeFileSync(
      join(folder, 'Main.java'),
      'import demo.Greeter; import demo.Binary;\nclass Main { String s = Greeter.message(); Binary b; }',
    )
    await p.goto('/')
    await expect(active(p)).toContainText('Main.java')
    await code(p)
      .getByText('Greeter', { exact: true })
      .last()
      .click({ modifiers: [mod] })
    await expect(active(p)).toContainText('Greeter.java')
    await expect(code(p)).toContainText('Jar source')
    await expect(code(p)).toHaveAttribute('contenteditable', 'false')
    await p.keyboard.press('Alt+ArrowLeft')
    await code(p)
      .getByText('Binary', { exact: true })
      .first()
      .click({ modifiers: [mod] })
    await expect(active(p)).toContainText('Binary.java', { timeout: 60000 })
    await expect(p.locator('.save-status')).toContainText('类声明')
    await expect(code(p)).toContainText('message()')
  })
})
