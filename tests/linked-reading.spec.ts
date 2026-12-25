import { test, expect } from '@playwright/test'
import { buildBridge } from './desktop'
import { linked } from './reading-fixtures'
import { current, destination, editor, mod, sample } from './reading-ui'
import type { Page } from '@playwright/test'
test.beforeAll(buildBridge)

// A filename or selector may be split across several syntax-highlighted spans.
async function navigate(p: Page, word: string, click: boolean) {
  const line = editor(p).locator('.cm-line').filter({ hasText: word }).last()
  await line.scrollIntoViewIfNeeded()
  const { x, y } = await line.evaluate((node, word) => {
    let index = node.textContent!.lastIndexOf(word) + Math.floor(word.length / 2)
    const it = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    for (let child = it.nextNode(); child; child = it.nextNode()) {
      const len = child.textContent!.length
      if (index < len) {
        const r = document.createRange()
        r.setStart(child, index)
        r.setEnd(child, index + 1)
        const rect = r.getBoundingClientRect()
        return { x: rect.x + rect.width * 0.35, y: rect.y + rect.height * 0.5 }
      }
      index -= len
    }
    throw Error('Missing token ' + word)
  }, word)
  if (click) await p.keyboard.down(mod)
  await p.mouse.click(x, y)
  if (click) await p.keyboard.up(mod)
  else await p.keyboard.press('F12')
}
for (const [i, { language, entry, word, files, path, selected, line }] of linked.entries()) {
  test(
    language + ' actual editor resolves the declaration, history and references',
    async ({ page: p }) => {
      await sample(p, files)
      if (
        (await current(p)
          .getAttribute('title', { timeout: 500 })
          .catch(() => null)) !== entry
      )
        await p.getByRole('treeitem', { name: entry }).first().click()
      await expect(current(p)).toHaveAttribute('title', entry)
      const callLine = files[entry]
        .split('\n')
        .filter((s) => s.includes(word))
        .at(-1)!
      const decl = files[path].split('\n')[line - 1]
      await expect(editor(p)).toContainText(callLine.trim())
      await navigate(p, word, i % 2 === 0)
      await destination(p, path, decl, selected, line)
      await p.keyboard.press('Alt+ArrowLeft')
      await expect(current(p)).toHaveAttribute('title', entry)
      await expect(editor(p).locator('.cm-activeLine')).toHaveText(callLine)
      await p.keyboard.press('Alt+ArrowRight')
      await destination(p, path, decl, selected, line)
      await p.keyboard.press('Shift+F12')
      const hits = p.locator('.navigation-popup [role=option]')
      await expect(hits).toHaveCount(1)
      await hits.first().click()
      await expect(current(p)).toHaveAttribute('title', entry)
      await expect(editor(p).locator('.cm-activeLine')).toHaveText(callLine)
      await expect.poll(() => p.evaluate(() => getSelection()?.toString())).toContain(word)
    },
  )
}
test('follows a schema skipped by the background file and byte budgets', async ({ page: p }) => {
  const files: Record<string, string> = {
    'main.json': '{"$ref":"lib/schema.json#/forecast"}',
    'lib/schema.json': '{\n  "forecast": 1,\n  "notes":"' + 'x'.repeat(500001) + '"\n}',
  }
  for (let i = 0; i < 806; i++) files['data/' + i + '.json'] = '{"test":0}'
  await sample(p, files)
  await p.getByRole('treeitem', { name: 'main.json' }).click()
  await navigate(p, 'forecast', true)
  await destination(p, 'lib/schema.json', '  "forecast": 1,', 'forecast', 2)
})
test('offline PSR-4 lookup opens a vendor class read-only and ignores another namespace', async ({
  page: p,
}) => {
  await sample(p, {
    'main.php': '<?php\nuse Lib\\Weather;\necho Weather::forecast();',
    'composer.json': '{"require":{"lib/weather":"1.0"}}',
    'vendor/lib/weather/src/Weather.php':
      '<?php\nnamespace Lib;\nclass Weather {\n  static function forecast() { return 42; }\n}',
    'other/Weather.php': '<?php\nnamespace Other;\nclass Weather { static function forecast() {} }',
  })
  await navigate(p, 'forecast', false)
  await destination(
    p,
    'vendor/lib/weather/src/Weather.php',
    '  static function forecast() { return 42; }',
    'forecast',
    4,
  )
  await expect(editor(p)).toHaveAttribute('aria-readonly', 'true')
})

import { cpSync } from 'node:fs'
import { join } from 'node:path'
test('Kotlin enters an attached stdlib source JAR and the selected JDK without a build', async ({
  page: p,
}) => {
  const jars = process.env.FEATHER_KOTLIN_LIB
  test.skip(!jars)
  await sample(
    p,
    {
      'main.kt':
        'import java.util.ArrayList\nfun main() {\n  val ids = emptyList<Int>()\n  println(ArrayList(ids))\n}',
    },
    (root) => cpSync(jars!, join(root, 'lib'), { recursive: true }),
  )
  await navigate(p, 'emptyList', true)
  await destination(
    p,
    /kotlin-stdlib-2.1.0\.jar\/commonMain\/kotlin\/collections\/Collections\.kt$/,
    'public fun <T> emptyList(): List<T> = EmptyList',
    'emptyList',
    72,
  )
  await expect(editor(p)).toHaveAttribute('aria-readonly', 'true')
  await p.keyboard.press('Alt+ArrowLeft')
  await expect(current(p)).toHaveAttribute('title', 'main.kt')
  await navigate(p, 'ArrayList', false)
  await expect(current(p)).toHaveAttribute('title', /java.base\/java\/util\/ArrayList.java$/)
  await expect(editor(p).locator('.cm-activeLine')).toContainText('public class ArrayList')
  await expect.poll(() => p.evaluate(() => getSelection()?.toString())).toBe('ArrayList')
  await expect(p.locator('.status')).toContainText('列 23')
})
test('Composer traverses monolog to psr/log and returns to the original call without executing PHP', async ({
  page: p,
}) => {
  const source = process.env.FEATHER_COMPOSER_HOME
  test.skip(!source)
  await sample(
    p,
    {
      'main.php':
        "<?php\nrequire 'vendor/autoload.php';\nuse Monolog\\Logger;\n$log = new Logger('weather');",
    },
    (root) => cpSync(source!, root, { recursive: true }),
  )
  await navigate(p, 'Logger', false)
  await destination(
    p,
    'vendor/monolog/monolog/src/Monolog/Logger.php',
    'class Logger implements LoggerInterface, ResettableInterface',
    'Logger',
    35,
  )
  await expect(editor(p)).toHaveAttribute('aria-readonly', 'true')
  await navigate(p, 'LoggerInterface', true)
  await destination(
    p,
    'vendor/psr/log/src/LoggerInterface.php',
    'interface LoggerInterface',
    'LoggerInterface',
    20,
  )
  await expect(editor(p)).toHaveAttribute('aria-readonly', 'true')
  await p.keyboard.press('Alt+ArrowLeft')
  await expect(current(p)).toHaveAttribute('title', /Monolog\/Logger.php$/)
  await p.keyboard.press('Alt+ArrowLeft')
  await expect(current(p)).toHaveAttribute('title', 'main.php')
  await expect(editor(p).locator('.cm-activeLine')).toHaveText("$log = new Logger('weather');")
})

test('dynamic Shell sources have actionable feedback, literal scripts navigate without execution', async ({
  page: p,
}) => {
  await sample(p, {
    'main.sh': 'source "$BASE/first.sh"\n. ./second.sh',
    'first.sh': 'echo wrong',
    'second.sh': 'echo ok',
  })
  await navigate(p, 'first', false)
  await expect(p.getByText(/无法静态解析动态脚本路径/).first()).toBeVisible()
  await expect(current(p)).toHaveAttribute('title', 'main.sh')
  await navigate(p, 'second', true)
  await destination(p, 'second.sh', 'echo ok', '', 1)
})
test('same-name SQL relations stay selectable, and a new migration appears in symbol search after refresh', async ({
  page: p,
}) => {
  const { put } = await sample(p, {
    'main.sql': 'SELECT id FROM weather;',
    'first.sql': 'CREATE TABLE world.weather (id INT);',
    'second.sql': 'CREATE TABLE local.weather (id INT);',
  })
  await p.getByRole('treeitem', { name: 'main.sql' }).first().click()
  await navigate(p, 'weather', false)
  const options = p.locator('.navigation-popup [role=option]')
  await expect(options).toHaveCount(2)
  await options.filter({ hasText: 'second.sql' }).click()
  await destination(p, 'second.sql', 'CREATE TABLE local.weather (id INT);', 'weather', 1)
  put('migration.sql', 'ALTER TABLE local.weather ADD COLUMN degrees INT;')
  await p.getByRole('button', { name: '刷新项目', exact: true }).click()
  await expect(p.getByRole('treeitem', { name: 'migration.sql' })).toBeVisible()
  await expect(p.locator('.status')).not.toContainText('正在索引')
  await p.keyboard.press(mod + '+p')
  await p.getByLabel('查找文件或符号').fill('@degrees')
  await expect(p.locator('.find-list')).toContainText('migration.sql')
  await p.keyboard.press('Enter')
  await destination(
    p,
    'migration.sql',
    'ALTER TABLE local.weather ADD COLUMN degrees INT;',
    'degrees',
    1,
  )
  await p.keyboard.press(mod + '+7')
  await expect(p.locator('.outline-tree')).toContainText('degrees')
})
