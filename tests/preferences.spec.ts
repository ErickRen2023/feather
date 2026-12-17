import { test, expect, type Page, type Locator } from '@playwright/test'
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const b = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const tab = (p: Page, name: string) => p.getByRole('tab').filter({ hasText: name })
const editor = (p: Page) => p.locator('.current .cm-content')
const row = (p: Page, line: number) =>
  p.locator('.cm-lineNumbers .cm-gutterElement').filter({ hasText: new RegExp('^' + line + '$') })
const marked = (p: Page) => p.locator('.cm-lineNumbers .cm-bookmarked')
const toggle = (p: Page, name: string) => p.getByRole('switch', { name, exact: true })
async function settings(p: Page, name: string) {
  await b(p, '编辑器设置').click()
  await b(p, name).click()
}
async function replace(p: Page, text: string) {
  await editor(p).focus()
  await p.keyboard.press(mod + '+a')
  await p.keyboard.insertText(text)
}
async function add(p: Page, line: number) {
  await row(p, line).click({ button: 'right' })
  await expect(p.getByRole('menu')).toContainText('第 ' + line + ' 行')
  await b(p, '添加书签').click()
  await expect(row(p, line)).toHaveClass(/cm-bookmarked/)
}
async function force(target: Locator, shift = false) {
  return target.evaluate((el, shiftKey) => {
    const r = el.getBoundingClientRect()
    const opts = {
      bubbles: true,
      cancelable: true,
      shiftKey,
      clientX: r.x + 3,
      clientY: r.y + r.height / 2,
    }
    return !el.dispatchEvent(new MouseEvent('webkitmouseforcedown', opts))
  }, shift)
}
async function wheel(target: Locator, deltaY: number, modifier = true) {
  return target.evaluate(
    (el, { deltaY, modifier }) => {
      const mac = /mac/i.test(navigator.platform)
      return !el.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaY,
          ctrlKey: modifier && !mac,
          metaKey: modifier && mac,
        }),
      )
    },
    { deltaY, modifier },
  )
}
test.beforeEach(async ({ page: p }) => {
  p.on('pageerror', (err) => {
    throw err
  })
  await p.goto('/')
  await expect(p.locator('.cm-content .tok-keyword').first()).toHaveText('import')
})
test('minimal chrome, general defaults and project controls match the requested layout', async ({
  page: p,
}) => {
  await expect(p.locator('.titlebar img')).toHaveCount(1)
  await expect(p.locator('.titlebar')).not.toContainText('Feather')
  await expect(p.locator('.title-right button')).toHaveCount(3)
  await expect(b(p, '编辑器设置').locator('svg.lucide-settings')).toBeVisible()
  await expect(p.locator('.quick button')).toHaveCount(1)
  await expect(p.locator('.tab-row button:not([role=tab],.close-tab)')).toHaveCount(0)
  await expect(
    p.getByRole('button', { name: /更多操作|^新建文件$|保存|返回|前进|配色方案|快捷键/ }),
  ).toHaveCount(0)
  await p.locator('.project-button').click()
  await expect(p.getByRole('menu').getByRole('button')).toHaveCount(2)
  await expect(p.getByRole('menu')).not.toContainText('示例')
  await p.keyboard.press('Escape')
  await settings(p, '常规')
  await expect(toggle(p, '自动保存')).toHaveAttribute('aria-checked', 'true')
  await expect(toggle(p, '输入时自动补全')).toHaveAttribute('aria-checked', 'true')
  await toggle(p, '输入时自动补全').click()
  await p.keyboard.press('Escape')
  await replace(p, 'const city = { district: 1 }\ncity')
  await p.keyboard.type('.')
  await p.waitForTimeout(400)
  await expect(p.locator('.cm-tooltip-autocomplete')).toHaveCount(0)
  await p.keyboard.press('Alt+/')
  await expect(p.locator('.cm-tooltip-autocomplete')).toContainText('district')
})
test('command wheel zooms code only, preserves settings and supports a custom family, size and weight', async ({
  page: p,
}) => {
  await expect(editor(p)).toHaveCSS('font-size', '14px')
  await p.locator('.cm-line').nth(2).hover()
  await p.keyboard.down(mod)
  await p.mouse.wheel(0, -105)
  await p.keyboard.up(mod)
  await expect(editor(p)).toHaveCSS('font-size', '15px')
  await expect(p.locator('.zoom-notice strong')).toHaveText('15 px')
  await expect(b(p, '恢复到 14 px')).toBeEnabled()
  expect(await wheel(editor(p), 100)).toBe(true)
  await expect(editor(p)).toHaveCSS('font-size', '14px')
  await wheel(editor(p), -100, false)
  await wheel(p.locator('.titlebar'), -100)
  await expect(editor(p)).toHaveCSS('font-size', '14px')
  await settings(p, '字体')
  await p.getByLabel('编辑器字体', { exact: true }).fill('Menlo')
  await p.getByLabel('字体大小', { exact: true }).fill('19')
  await p.getByLabel('字重', { exact: true }).selectOption('500')
  await toggle(p, '字体连字').click()
  await expect(p.locator('.code-preview')).toHaveCSS('font-size', '19px')
  await p.keyboard.press('Escape')
  await expect(editor(p)).toHaveCSS('font-family', /Menlo/)
  await expect(editor(p)).toHaveCSS('font-weight', '500')
  await expect(editor(p)).toHaveCSS('font-variant-ligatures', 'normal')
  await wheel(editor(p), -110)
  await p.reload()
  await expect(editor(p)).toHaveCSS('font-size', '20px')
  await expect(editor(p)).toHaveCSS('font-family', /Menlo/)
  await expect(p.locator('.titlebar')).toHaveCSS('font-size', '13px')
  await p.keyboard.press(mod + '+0')
  await expect(editor(p)).toHaveCSS('font-size', '19px')
})
test('wheel zoom switch persists, keyboard stays independent and restore uses the chosen font size', async ({
  page: p,
}) => {
  await settings(p, '字体')
  const enabled = toggle(p, '滚轮调整字号')
  await expect(enabled).toHaveAttribute('aria-checked', 'true')
  await p.getByLabel('字体大小', { exact: true }).fill('17')
  await enabled.click()
  await p.keyboard.press('Escape')
  await p.reload()
  await expect(editor(p)).toHaveCSS('font-size', '17px')
  await wheel(editor(p), -105)
  await expect(editor(p)).toHaveCSS('font-size', '17px')
  await expect(p.locator('.zoom-notice')).toHaveCount(0)
  await p.keyboard.press(mod + '+=')
  await expect(editor(p)).toHaveCSS('font-size', '18px')
  await expect(p.locator('.zoom-notice strong')).toHaveText('18 px')
  await b(p, '恢复到 17 px').click()
  await expect(editor(p)).toHaveCSS('font-size', '17px')
  await expect(editor(p)).toBeFocused()
  await settings(p, '字体')
  await expect(enabled).toHaveAttribute('aria-checked', 'false')
  await enabled.click()
  await p.keyboard.press('Escape')
  await wheel(editor(p), 100)
  await wheel(editor(p), 100)
  await expect(p.locator('.zoom-notice strong')).toHaveText('15 px')
  const restore = b(p, '恢复到 17 px')
  await restore.hover()
  await p.waitForTimeout(3700)
  await expect(restore).toBeVisible()
  await restore.click()
  await expect(editor(p)).toHaveCSS('font-size', '17px')
  await expect(p.locator('.zoom-notice')).toHaveCount(0)
  await editor(p).hover()
  await wheel(editor(p), -100)
  await expect(p.locator('.zoom-notice')).toBeVisible()
  await expect(p.locator('.zoom-notice')).toHaveCount(0, { timeout: 5500 })
  await settings(p, '字体')
  await expect(p.getByLabel('字体大小', { exact: true })).toHaveValue('17')
  await b(p, '当前 18 px · 恢复到 17 px').click()
  await expect(editor(p)).toHaveCSS('font-size', '17px')
})
test('settings preview edits are local, highlighted and retained across settings pages', async ({
  page: p,
}) => {
  const original = await editor(p).textContent()
  const saved = await p.evaluate(() => localStorage.getItem('feather.example'))
  await settings(p, '字体')
  await expect(p.locator('label[for="font-line-height"]')).toHaveText('行距')
  const preview = p.getByRole('textbox', { name: '代码预览' })
  await expect(preview).toBeEditable()
  await expect(preview.locator('.tok-keyword').first()).toHaveText('function')
  await preview.click()
  await p.keyboard.press(mod + '+a')
  await p.keyboard.insertText('const sampleOnly = 123')
  await expect(preview.locator('.tok-number')).toHaveText('123')
  await p.keyboard.press('Enter')
  await p.keyboard.press('Tab')
  await expect(preview).toBeFocused()
  await p.keyboard.insertText('sampleOnly')
  await expect(preview.locator('.cm-line').last()).toHaveText(/^  sampleOnly$/)
  await p.getByLabel('字体大小', { exact: true }).fill('17')
  await p.getByLabel('行距', { exact: true }).fill('1.50')
  await expect(preview).toHaveCSS('font-size', '17px')
  await expect(preview).toHaveCSS('line-height', '25.5px')
  await b(p, '配色方案').click()
  await b(p, 'Daylight').click()
  await expect(preview.locator('.cm-line')).toHaveCount(2)
  await expect(preview).toContainText('const sampleOnly = 123')
  await preview.focus()
  await p.keyboard.press(mod + '+z')
  await expect(preview.locator('.cm-line').last()).not.toContainText('sampleOnly')
  await p.keyboard.press(mod + '+Shift+z')
  await expect(preview.locator('.cm-line').last()).toContainText('sampleOnly')
  await p.keyboard.press(mod + '+s')
  await p.keyboard.press('Escape')
  await expect(editor(p)).toBeFocused()
  expect(await editor(p).textContent()).toBe(original)
  expect(await p.evaluate(() => localStorage.getItem('feather.example'))).toBe(saved)
  await settings(p, '字体')
  await expect(preview).toContainText('function forecast')
  await expect(preview).not.toContainText('sampleOnly')
})
test('the settings preview scrolls inside its frame and works without TypeScript', async ({
  page: p,
}) => {
  await p.evaluate(() =>
    localStorage.setItem('feather.prefs', JSON.stringify({ disabledPlugins: ['TypeScript'] })),
  )
  await p.reload()
  await settings(p, '字体')
  const preview = p.getByRole('textbox', { name: '代码预览' })
  await preview.focus()
  await p.keyboard.press(mod + '+a')
  const lines = Array.from({ length: 50 }, (_, i) => 'const item' + i + ' = ' + i)
  await p.keyboard.insertText(lines.join('\n'))
  await expect(preview.locator('.cm-activeLine')).toHaveText(lines[49])
  await expect(preview.locator('.tok-keyword')).toHaveCount(0)
  const scroller = p.locator('.code-preview .cm-scroller')
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  await expect(p.locator('.code-preview .cm-activeLineGutter')).toHaveText('50')
  await b(p, '语言插件').click()
  await toggle(p, 'TypeScript').click()
  await b(p, '字体').click()
  await expect(preview.locator('.tok-keyword').first()).toHaveText('const')
  await expect(preview).toContainText('item')
})
test('named scheme persists editor and syntax colors separately, and can be reset or deleted', async ({
  page: p,
}) => {
  await settings(p, '配色方案')
  await b(p, 'Daylight').click()
  await b(p, '另存为…').click()
  await p.getByLabel('方案名称').fill('Cloud')
  await b(p, '创建方案').click()
  await p.getByLabel('背景颜色', { exact: true }).fill('#f1f2f3')
  await p.getByLabel('关键字颜色', { exact: true }).fill('#a022dd')
  const kw = editor(p).locator('.tok-keyword').first()
  await expect(kw).toHaveCSS('color', 'rgb(160, 34, 221)')
  await expect(p.locator('.current .cm-editor')).toHaveCSS('background-color', 'rgb(241, 242, 243)')
  await expect(p.locator('.code-preview .cm-editor')).toHaveCSS('background-color', 'rgb(241, 242, 243)')
  await expect(p.locator('.code-preview .tok-keyword').first()).toHaveCSS('color', 'rgb(160, 34, 221)')
  await b(p, 'Daylight').click()
  await expect(kw).not.toHaveCSS('color', 'rgb(160, 34, 221)')
  await b(p, 'Cloud').click()
  await p.reload()
  await expect(kw).toHaveCSS('color', 'rgb(160, 34, 221)')
  await settings(p, '配色方案')
  await b(p, '恢复关键字颜色').click()
  await expect(kw).not.toHaveCSS('color', 'rgb(160, 34, 221)')
  await b(p, '还原配色').click()
  await expect(p.locator('.current .cm-editor')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(p.locator('.code-preview .cm-editor')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await b(p, '删除自定义方案').click()
  await expect(b(p, 'Cloud')).toHaveCount(0)
})
test('settings discard disabled languages removed from the catalogue and keep Java preferences', async ({
  page: p,
}) => {
  await p.evaluate(() =>
    localStorage.setItem(
      'feather.prefs',
      JSON.stringify({ disabledPlugins: ['EBNF', 'Java', 'Solr', 'Java'] }),
    ),
  )
  await p.reload()
  await settings(p, '语言插件')
  const group = p.getByRole('group', { name: '语言支持' })
  const java = group.getByRole('button', { name: 'Java 语言设置' })
  await expect(group.getByRole('button', { name: '语言插件' })).toHaveAttribute('aria-pressed', 'true')
  await expect(java).toBeDisabled()
  await b(p, '语言支持').click()
  await expect(group).toBeHidden()
  await b(p, '语言支持').click()
  await expect(java).toBeVisible()
  await expect(p.locator('.settings-pane')).toContainText('已启用 28 / 29')
  await p.getByLabel('搜索语言插件').fill('JDK')
  await expect(toggle(p, 'Java')).toHaveAttribute('aria-checked', 'false')
  await expect(p.locator('.plugin-row')).toHaveCount(1)
  await expect(b(p, '前往 Java 语言设置')).toBeDisabled()
  await toggle(p, 'Java').click()
  await expect(java).toBeEnabled()
  await expect(b(p, '前往 Java 语言设置')).toBeEnabled()
  await expect(p.locator('.settings-pane')).toContainText('已启用 29 / 29')
  await b(p, '语言支持').click()
  await b(p, '前往 Java 语言设置').click()
  await expect(java).toHaveAttribute('aria-pressed', 'true')
  await expect(b(p, '语言支持')).toHaveAttribute('aria-expanded', 'true')
})
test('one global plugin button toggles the entire list even while searching', async ({ page: p }) => {
  await settings(p, '语言插件')
  const bulk = p.getByRole('button', { name: /^全部(开启|关闭)$/ })
  await expect(bulk).toHaveCount(1)
  await expect(bulk).toHaveText('全部关闭')
  const count = await p.locator('.plugin-row').count()
  expect(count).toBe(29)
  await p.getByLabel('搜索语言插件').fill('Python')
  await bulk.click()
  await expect(bulk).toHaveText('全部开启')
  await expect(b(p, 'Java 语言设置')).toBeDisabled()
  await expect(p.locator('.settings-pane')).toContainText(`已启用 0 / ${count}`)
  await expect(p.locator('.status-language')).toContainText('纯文本')
  await p.reload()
  await settings(p, '语言插件')
  await expect(p.locator('.plugin-row.disabled')).toHaveCount(count)
  await toggle(p, 'Python').click()
  await expect(p.locator('.plugin-row.disabled')).toHaveCount(count - 1)
  await expect(bulk).toHaveText('全部开启')
  await bulk.click()
  await expect(bulk).toHaveText('全部关闭')
  await expect(p.locator('.plugin-row.disabled')).toHaveCount(0)
  await expect(b(p, 'Java 语言设置')).toBeEnabled()
  await expect(p.locator('.cm-content .tok-keyword').first()).toHaveText('import')
})
test('plugin disable removes the grammar and worker symbols immediately, retains text and other languages', async ({
  page: p,
}) => {
  const text = await editor(p).innerText()
  await settings(p, '语言插件')
  expect(await p.locator('.plugin-list').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await p.getByLabel('搜索语言插件').fill('.ts')
  await toggle(p, 'TypeScript').click()
  await expect(toggle(p, 'TSX')).toHaveAttribute('aria-checked', 'true')
  await expect(p.locator('.status-language')).toContainText('纯文本')
  await expect(p.locator('.cm-content .tok-keyword')).toHaveCount(0)
  await p.keyboard.press('Escape')
  expect(await editor(p).innerText()).toBe(text)
  await b(p, '快速查找').click()
  await p.getByLabel('查找文件或符号').fill('@getForecast')
  await expect(p.locator('.find-list')).toContainText('未找到匹配项')
  await p.keyboard.press('Escape')
  await tab(p, 'analyze.py').click()
  await expect(p.locator('.status-language')).toContainText('Python')
  await expect(p.locator('.tok-keyword').filter({ hasText: /^def$/ }).first()).toBeVisible()
  await p.reload()
  await expect(p.locator('.status-language')).toContainText('纯文本')
  await replace(p, 'const item = { total: 30 }\nitem')
  await p.keyboard.type('.')
  await p.waitForTimeout(550)
  await expect(p.locator('.cm-tooltip-autocomplete,.cm-lintRange-error')).toHaveCount(0)
  await expect(p.locator('.save-status')).toContainText('已保存')
  await expect(editor(p)).toContainText('const item = { total: 30 }')
  await settings(p, '语言插件')
  await p.getByLabel('筛选插件').selectOption({ label: '已停用' })
  await toggle(p, 'TypeScript').click()
  await p.keyboard.press('Escape')
  await expect(p.locator('.status-language')).toContainText('TypeScript')
  await expect(p.locator('.cm-content .tok-keyword').first()).toHaveText('const')
  await replace(p, 'const item = { total: 31 }\nitem')
  await p.keyboard.type('.')
  await expect(p.locator('.cm-tooltip-autocomplete')).toContainText('total')
})
test('bookmarks follow their lines, persist, and jump across files by keyboard and picker', async ({
  page: p,
}) => {
  await add(p, 5)
  await add(p, 12)
  await editor(p).focus()
  await p.keyboard.press(mod + '+ArrowUp')
  await p.keyboard.insertText('// new header\n')
  await expect(marked(p)).toHaveText(['6', '13'])
  await tab(p, 'analyze.py').click()
  await add(p, 7)
  await p.keyboard.press('F2')
  await expect(p.locator('.status')).toContainText('行 7，列 1')
  await p.keyboard.press('F2')
  await expect(tab(p, 'forecast.ts')).toHaveAttribute('aria-selected', 'true')
  await expect(p.locator('.status')).toContainText('行 6，列 1')
  await p.keyboard.press('Shift+F2')
  await expect(tab(p, 'analyze.py')).toHaveAttribute('aria-selected', 'true')
  await p.reload()
  await expect(marked(p)).toHaveText(['6', '13'])
  await p.keyboard.press(mod + '+F3')
  await p.getByLabel('查找书签').fill('summarize')
  await expect(p.locator('.find-list')).toContainText('analyze.py:7')
  await p.keyboard.press('Enter')
  await expect(p.locator('.status')).toContainText('行 7，列 1')
  await expect(p.locator('.cm-activeLine')).toContainText('def summarize')
  await expect(p.locator('.save-status')).toContainText('已保存')
  await row(p, 7).click({ button: 'right' })
  await b(p, '移除书签').click()
  await expect(marked(p)).toHaveCount(0)
  await p.keyboard.press(mod + '+2')
  await expect(p.locator('.sidebar .result-hit')).toHaveCount(2)
  await p.locator('.sidebar .result-hit').last().click()
  await expect(p.locator('.status')).toContainText('行 13，列 1')
  await p.keyboard.press('F3')
  await expect(marked(p)).toHaveText(['6'])
  await p.locator('.sidebar').getByRole('button', { name: '移除书签' }).click()
  await expect(marked(p)).toHaveCount(0)
})
test('numbered bookmarks jump across tabs, move with edits and survive closing a file and reloading', async ({
  page: p,
}) => {
  const zero = b(p, '数字书签 0')
  await add(p, 5)
  await row(p, 5).click({ button: 'right' })
  await zero.click()
  const digit = (line: number) => row(p, line).locator('[data-digit]')
  await expect(digit(5)).toHaveAttribute('data-digit', '0')
  await p.keyboard.press(mod + '+ArrowUp')
  await p.keyboard.insertText('// header\n')
  await expect(digit(6)).toHaveAttribute('data-digit', '0')
  await tab(p, 'analyze.py').click()
  await row(p, 7).click({ button: 'right' })
  await expect(zero).toHaveAttribute('title', /forecast\.ts:6/)
  await p.keyboard.press('8')
  await expect(digit(7)).toHaveAttribute('data-digit', '8')
  await p.keyboard.press(mod + '+Alt+0')
  await expect(p.locator('.status')).toContainText('行 6，列 1')
  await expect(tab(p, 'forecast.ts')).toHaveAttribute('aria-selected', 'true')
  await p.reload()
  await expect(digit(6)).toHaveAttribute('data-digit', '0')
  await b(p, '关闭 tools/analyze.py').click()
  await p.keyboard.press(mod + '+Alt+8')
  await expect(p.locator('.cm-activeLine')).toContainText('def summarize')
  await expect(digit(7)).toHaveAttribute('data-digit', '8')
  await p.keyboard.press(mod + '+F3')
  await p.getByLabel('查找书签').fill('#0')
  await expect(p.locator('.find-list button')).toHaveCount(1)
  await expect(p.locator('.find-list')).toContainText('forecast.ts:6')
  await p.keyboard.press('Enter')
  await p.keyboard.press(mod + '+2')
  await expect(p.locator('.sidebar .bookmark-digit')).toHaveText(['0', '8'])
})
test('reassigning a digit preserves the old bookmark, and jump shortcuts can be customized', async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 720, height: 470 })
  const seven = b(p, '数字书签 7')
  await row(p, 2).click({ button: 'right' })
  await seven.click()
  await row(p, 10).click({ button: 'right' })
  await expect(p.getByRole('menu')).toBeInViewport({ ratio: 1 })
  await seven.click()
  await expect(marked(p)).toHaveText(['2', '10'])
  await expect(p.locator('.cm-lineNumbers .cm-numbered')).toHaveText(['10'])
  await settings(p, '快捷键')
  await p.getByLabel('搜索快捷键').fill('跳转到书签 7')
  await p.getByRole('button', { name: /修改跳转到书签 7/ }).click()
  await p.keyboard.press('Shift+F8')
  await b(p, '应用快捷键').click()
  await p.keyboard.press('Escape')
  await p.keyboard.press('Shift+F8')
  await expect(p.locator('.status')).toContainText('行 10，列 1')
  await row(p, 10).click({ button: 'right' })
  await expect(seven).toHaveAttribute('aria-pressed', 'true')
  await expect(p.locator('.bookmark-numbers kbd')).toContainText('F8')
  await seven.click()
  await expect(marked(p)).toHaveText(['2', '10'])
  await expect(p.locator('.cm-lineNumbers .cm-numbered')).toHaveCount(0)
  await p.keyboard.press('Shift+F8')
  await expect(p.locator('.toast')).toContainText('尚未设置书签 7')
})
test('a keyboard and right-click sequence replaces the original binding and targets the clicked line', async ({
  page: p,
}) => {
  await settings(p, '快捷键')
  const row = p.locator('[data-action=bookmark]')
  await row.getByRole('button', { name: /修改切换书签/ }).click()
  await p.keyboard.press(mod + '+k')
  await b(p, '第二组合').click()
  await p.locator('.gesture-pad').click({ modifiers: ['Shift'], button: 'right' })
  await b(p, '应用快捷键').click()
  await expect(row).toContainText('右键')
  await p.keyboard.press('Escape')
  await p.keyboard.press('F3')
  await expect(marked(p)).toHaveCount(0)
  await p.keyboard.press(mod + '+k')
  await expect(p.locator('.key-pending')).toBeVisible()
  await p
    .locator('.cm-line')
    .nth(4)
    .click({ button: 'right', modifiers: ['Shift'] })
  await expect(marked(p)).toHaveText(['5'])
  await expect(p.locator('.key-pending')).toHaveCount(0)
  await p.reload()
  await expect(marked(p)).toHaveText(['5'])
  await p.keyboard.press(mod + '+k')
  await expect(p.locator('.key-pending')).toBeVisible()
  await p
    .locator('.cm-line')
    .nth(4)
    .click({ button: 'right', modifiers: ['Shift'] })
  await expect(marked(p)).toHaveCount(0)
  await settings(p, '快捷键')
  await b(p, '恢复切换书签默认快捷键').click()
  await p.keyboard.press('Escape')
  await p.locator('.cm-line').first().click()
  await p.keyboard.press('F3')
  await expect(marked(p)).toHaveText(['1'])
})
test('force click can be reassigned, conflict resolution keeps alternate bindings', async ({
  page: p,
}) => {
  await settings(p, '快捷键')
  await b(p, '添加切换书签快捷键').click()
  await force(p.locator('.gesture-pad'))
  await expect(p.getByRole('alert')).toContainText('跳转到定义')
  await b(p, '替换冲突并应用').click()
  await p.keyboard.press('Escape')
  const call = editor(p).getByText('fetchWeather', { exact: true }).last()
  expect(await force(call)).toBe(true)
  await expect(marked(p)).toHaveText(['20'])
  await call.click({ modifiers: [mod] })
  await expect(tab(p, 'client.ts')).toHaveAttribute('aria-selected', 'true')
  await p.keyboard.press('Alt+ArrowLeft')
  await expect(marked(p)).toHaveText(['20'])
})
test('a two-key binding replaces an editor command and the former command stops firing', async ({
  page: p,
}) => {
  await settings(p, '快捷键')
  await p.locator('[data-action=comment] .binding button').first().click()
  await p.keyboard.press(mod + '+k')
  await b(p, '第二组合').click()
  await p.keyboard.press(mod + '+i')
  await b(p, '应用快捷键').click()
  await p.keyboard.press('Escape')
  const first = p.locator('.cm-line').first()
  await p.keyboard.press(mod + '+/')
  await expect(first).not.toContainText('//')
  await p.keyboard.press(mod + '+k')
  await p.keyboard.press(mod + '+i')
  await expect(first).toContainText('//')
  await p.keyboard.press(mod + '+k')
  await p.keyboard.press('Escape')
  await expect(p.locator('.key-pending')).toHaveCount(0)
})

test('trigger and accept completion use new bindings after disabling all of their defaults', async ({
  page: p,
}) => {
  await settings(p, '常规')
  await toggle(p, '输入时自动补全').click()
  await b(p, '快捷键').click()
  for (const [action, name, keys] of [
    ['complete', '触发补全', 'Control+Shift+Space'],
    ['accept', '接受补全', 'Shift+Enter'],
  ]) {
    const group = p.locator('[data-action=' + action + ']')
    for (let i = 0; i < 2; i++) await group.getByRole('button', { name: /^移除/ }).first().click()
    await expect(group).toContainText('未设置')
    await b(p, '添加' + name + '快捷键').click()
    await p.keyboard.press(keys)
    await b(p, '应用快捷键').click()
  }
  await p.keyboard.press('Escape')
  await replace(p, 'const item = { total: 1 }\nitem.')
  const popup = p.locator('.cm-tooltip-autocomplete')
  await p.keyboard.press('Alt+/')
  await p.waitForTimeout(220)
  await expect(popup).toHaveCount(0)
  await p.keyboard.press('Control+Shift+Space')
  await expect(popup).toContainText('total')
  await p.waitForTimeout(120)
  await p.keyboard.press('Shift+Enter')
  await expect(editor(p)).toContainText('item.total')
})
test('trackpad pinch gesture, wheel capture and keyboard can be used together at minimum desktop size', async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 720, height: 470 })
  await settings(p, '快捷键')
  await p.getByLabel('搜索快捷键').fill('书签')
  await b(p, '添加切换书签快捷键').click()
  const pinch = async (target: Locator) =>
    target.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      const send = (type: string, scale: number) =>
        !el.dispatchEvent(
          Object.assign(
            new MouseEvent(type, {
              bubbles: true,
              cancelable: true,
              clientX: rect.x + 6,
              clientY: rect.y + 6,
              shiftKey: true,
            }),
            { scale },
          ),
        )
      send('gesturestart', 1)
      return send('gesturechange', 1.25)
    })
  expect(await pinch(p.locator('.gesture-pad'))).toBe(true)
  await expect(b(p, '第一组合')).toContainText('触控板放大')
  await b(p, '第二组合').click()
  await p.keyboard.press('Shift+F8')
  await b(p, '应用快捷键').click()
  await expect(p.locator('[data-action=bookmark]')).toContainText('F8')
  await b(p, '添加切换书签快捷键').click()
  expect(await wheel(p.locator('.gesture-pad'), -100)).toBe(true)
  await expect(p.getByRole('alert')).toContainText('增大字号')
  await p.keyboard.press('Escape')
  await expect(p.locator('.key-list')).toBeVisible()
  await expect(p.locator('.dialog')).toBeInViewport({ ratio: 1 })
  await p.keyboard.press('Escape')
  expect(await pinch(p.locator('.cm-line').nth(4))).toBe(true)
  await expect(p.locator('.key-pending')).toContainText('放大')
  await p.keyboard.press('Shift+F8')
  await expect(marked(p)).toHaveText(['5'])
  await wheel(editor(p), -100)
  await expect(editor(p)).toHaveCSS('font-size', '15px')
})
test('a previously opened file loses diagnostics and navigation when its plugin is off', async ({
  page: p,
}) => {
  await replace(p, 'function sample() {}\nsample()\nconst broken = ;')
  await expect(p.locator('.cm-lintRange-error').first()).toBeVisible()
  await tab(p, 'analyze.py').click()
  await settings(p, '语言插件')
  await toggle(p, 'TypeScript').click()
  await p.keyboard.press('Escape')
  await tab(p, 'forecast.ts').click()
  await expect(p.locator('.cm-lintRange-error,.cm-content .tok-keyword')).toHaveCount(0)
  await p.locator('.cm-line').nth(1).click()
  await p.keyboard.press('F12')
  await expect(p.locator('.toast')).toContainText('TypeScript 插件已停用')
  await expect(p.locator('.status')).toContainText('行 2')
  await settings(p, '语言插件')
  await toggle(p, 'TypeScript').click()
  await p.keyboard.press('Escape')
  await expect(p.locator('.cm-lintRange-error').first()).toBeVisible()
})
test('an existing Daylight setup retains the saved choices through the settings upgrade', async ({
  page: p,
}) => {
  await p.evaluate(() =>
    localStorage.setItem(
      'feather.prefs',
      JSON.stringify({
        theme: 'dawn',
        font: 18,
        indent: 4,
        minimap: false,
        wrap: true,
        suggest: true,
        autoSave: true,
      }),
    ),
  )
  await p.reload()
  await expect(p.locator('.app')).toHaveAttribute('data-theme', 'dawn')
  await expect(editor(p)).toHaveCSS('font-size', '18px')
  await expect(p.locator('.minimap')).toHaveCount(0)
  await expect(p.locator('.status')).toContainText('空格 4')
  await p.keyboard.press(mod + '+,')
  await expect(toggle(p, '自动保存')).toHaveAttribute('aria-checked', 'true')
  await expect(toggle(p, '输入时自动补全')).toHaveAttribute('aria-checked', 'true')
  await expect(toggle(p, '自动换行')).toHaveAttribute('aria-checked', 'true')
})
