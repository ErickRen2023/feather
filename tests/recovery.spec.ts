import { expect, test, type Page } from '@playwright/test'
import { chmodSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildBridge, connectDesktop } from './desktop'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const editor = (page: Page) => page.locator('.current .cm-content')
async function replace(page: Page, text: string) {
  await editor(page).focus()
  await page.keyboard.press(mod + '+a')
  await page.keyboard.insertText(text)
  await page.keyboard.press(mod + '+s')
}
const changes = (page: Page) =>
  page.evaluate(() => Object.fromEntries(JSON.parse(localStorage.getItem('feather.example') ?? '[]')))

test('corrupt Nimbus data cannot block startup or be silently overwritten', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('feather.example', '[["incomplete"'))
  await page.goto('/')
  await expect(editor(page)).toContainText('fetchWeather')
  await replace(page, 'const local = 1')
  await expect(page.locator('.save-status')).toContainText('未保存')
  expect(await page.evaluate(() => localStorage.getItem('feather.example'))).toBe('[["incomplete"')
  await expect(editor(page)).toHaveText('const local = 1')
})

test('invalid appearance and indentation keep valid preferences and an editable window', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      'feather.prefs',
      JSON.stringify({
        customThemes: [null],
        fontFamily: 12,
        indent: -1,
        theme: 'dawn',
        font: 'bad',
        autoSave: false,
      }),
    ),
  )
  await page.goto('/')
  await expect(editor(page)).toContainText('fetchWeather')
  await expect(page.locator('.app')).toHaveAttribute('data-theme', 'dawn')
  await editor(page).focus()
  await page.keyboard.press(mod + '+a')
  await page.keyboard.insertText('const value = 7')
  await expect(page.locator('.save-status')).toHaveText('未保存')
})

test('two Nimbus windows merge distinct saves and reject a stale same-file write', async ({
  context,
  page,
}) => {
  const second = await context.newPage()
  for (const window of [page, second]) {
    await window.goto('/')
    await expect(editor(window)).toContainText('fetchWeather')
  }
  await replace(page, 'const first = 1')
  await expect.poll(() => changes(page)).toMatchObject({ 'src/services/forecast.ts': 'const first = 1' })
  await second.getByRole('tab').filter({ hasText: 'types.ts' }).click()
  await replace(second, 'type City = string')
  await expect.poll(() => changes(second)).toMatchObject({ 'src/types.ts': 'type City = string' })
  expect(await changes(second)).toMatchObject({ 'src/services/forecast.ts': 'const first = 1' })
  await second.getByRole('tab').filter({ hasText: 'forecast.ts' }).click()
  await replace(second, 'const stale = 2')
  await expect(second.locator('.toast')).toContainText('未覆盖')
  await expect(editor(second)).toHaveText('const stale = 2')
  expect(await changes(page)).toMatchObject({ 'src/services/forecast.ts': 'const first = 1' })
})

test.describe('disk recovery', () => {
  test.beforeAll(buildBridge)
  test('BOM, CRLF, stale disk, denied and deleted files retain the latest buffer until retry', async ({
    page,
  }) => {
    const root = mkdtempSync(join(tmpdir(), 'Feather 测试 🌤-'))
    const file = join(root, 'main.ts'),
      raw = '\ufeffconst m = 1\r\n'
    writeFileSync(file, raw, { mode: 0o755 })
    try {
      await connectDesktop(page, root)
      await page.goto('/')
      await expect(editor(page)).toContainText('const m = 1')
      await replace(page, 'const 城市 = "🌤"\n')
      const saved = '\ufeffconst 城市 = "🌤"\r\n'
      await expect.poll(() => readFileSync(file, 'utf8')).toBe(saved)
      for (const failure of ['external', 'denied', 'deleted']) {
        // The watcher now reloads clean tabs. Establish an unsaved edit
        // before the external operation to exercise the save-conflict path.
        await editor(page).focus()
        await page.keyboard.press(mod + '+a')
        await page.keyboard.insertText('const draft = "' + failure + '"')
        if (failure === 'external') writeFileSync(file, 'other')
        if (failure === 'denied') chmodSync(file, 0o444)
        if (failure === 'deleted') unlinkSync(file)
        await page.keyboard.press(mod + '+s')
        await expect(page.locator('.save-status button')).toBeVisible()
        await expect(editor(page)).toHaveText('const draft = "' + failure + '"')
        if (failure === 'deleted') expect(() => readFileSync(file)).toThrow()
        else expect(readFileSync(file, 'utf8')).toBe(failure === 'external' ? 'other' : saved)
        if (failure === 'denied') chmodSync(file, 0o755)
        writeFileSync(file, saved)
      }
      await page.locator('.save-status button').click()
      await expect.poll(() => readFileSync(file, 'utf8')).toBe('\ufeffconst draft = "deleted"')
      await expect(page.locator('.save-status')).toContainText('已保存')
    } finally {
      await page.close()
      rmSync(root, { force: true, recursive: true })
    }
  })
})

test('a pending project picker prevents late edits and restores focus after cancellation', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', {
      value: () =>
        new Promise((_, reject) => {
          document.documentElement.dataset.picking = 'true'
          window.addEventListener(
            'cancel-picker',
            () => reject(new DOMException('Cancelled', 'AbortError')),
            { once: true },
          )
        }),
    })
  })
  await page.goto('/')
  await expect(editor(page)).toContainText('fetchWeather')
  await editor(page).focus()
  const initial = await editor(page).innerText()
  await page.keyboard.press(mod + '+o')
  await expect(page.locator('html')).toHaveAttribute('data-picking', 'true')
  await page.keyboard.insertText('lost edit')
  await page.evaluate(() => window.dispatchEvent(new Event('cancel-picker')))
  await expect(editor(page)).toBeFocused()
  expect(await editor(page).innerText()).toBe(initial)
  await page.keyboard.insertText('// resumed')
  await expect(editor(page)).toContainText('// resumed')
})

test('a delayed browser write cannot silently replace a second window’s save', async ({
  browserName,
  context,
  page,
}) => {
  const second = await context.newPage()
  let contents = 'const old = 1'
  if (browserName === 'webkit') {
    await context.exposeFunction('readSnapshot', () => contents)
    await context.exposeFunction('writeSnapshot', (text: string) => {
      contents = text
    })
  }
  for (const current of [page, second]) {
    await current.goto('/')
    await expect(editor(current)).toContainText('fetchWeather')
    await current.evaluate(
      async ({ first, opfs }) => {
        let dir
        if (opfs) {
          dir = await (
            await navigator.storage.getDirectory()
          ).getDirectoryHandle('shared', { create: true })
          if (first) {
            const file = await dir.getFileHandle('main.ts', { create: true })
            const stream = await file.createWritable()
            await stream.write('const old = 1')
            await stream.close()
          }
        } else {
          // WebKit's ephemeral context exposes OPFS but cannot initialize it.
          // Use one backing store in the test runner, independent of WebKit's
          // eventually consistent localStorage cache in each page.
          const store = window as unknown as {
            readSnapshot: () => Promise<string>
            writeSnapshot: (s: string) => Promise<void>
          }
          dir = {
            name: 'shared',
            kind: 'directory',
            async *values() {
              yield {
                kind: 'file',
                name: 'main.ts',
                getFile: async () => new File([await store.readSnapshot()], 'main.ts'),
                createWritable: async () => {
                  let data = ''
                  return {
                    write: async (text: string) => {
                      data = text
                    },
                    close: async () => store.writeSnapshot(data),
                  }
                },
              }
            },
          }
        }
        const selected = dir
        const picker = {
          name: 'shared',
          kind: 'directory',
          async *values() {
            for await (const file of selected.values()) {
              const handle = file as FileSystemFileHandle
              yield {
                kind: handle.kind,
                name: handle.name,
                getFile: () => handle.getFile(),
                createWritable: async () => {
                  if (first) {
                    document.documentElement.dataset.pending = 'yes'
                    await new Promise<void>((resolve) =>
                      window.addEventListener('resume-write', () => resolve(), { once: true }),
                    )
                  }
                  return handle.createWritable()
                },
              }
            }
          },
        }
        Object.defineProperty(window, 'showDirectoryPicker', { value: async () => picker })
      },
      { first: current === page, opfs: browserName === 'chromium' },
    )
    await current.keyboard.press(mod + '+o')
    await expect(editor(current)).toHaveText('const old = 1')
  }
  await replace(page, 'const first = 2')
  await expect(page.locator('html')).toHaveAttribute('data-pending', 'yes')
  await replace(second, 'const second = 3')
  await expect
    .poll(() =>
      second.evaluate(
        async () =>
          !!(await navigator.locks.query()).pending?.length ||
          document.querySelector('.save-status')?.textContent?.includes('已保存'),
      ),
    )
    .toBe(true)
  await page.evaluate(() => window.dispatchEvent(new Event('resume-write')))
  await expect(page.locator('.save-status')).toContainText('已保存')
  await expect(second.locator('.save-status button')).toBeVisible()
  await expect(editor(second)).toHaveText('const second = 3')
  const disk =
    browserName === 'webkit'
      ? contents
      : await page.evaluate(async () => {
          const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('shared')
          return (await (await dir.getFileHandle('main.ts')).getFile()).text()
        })
  expect(disk).toBe('const first = 2')
})
