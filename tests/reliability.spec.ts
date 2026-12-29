import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildBridge, nativeSession } from './desktop'
import { sample, at, current, destination, editor, mod } from './reading-ui'
import { defaults, type Batch } from '../src/workspace/searchModel'

test.beforeAll(buildBridge)
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const input = (p: Page) => p.getByPlaceholder('搜索项目内容')
const results = (p: Page) => p.locator('.search-panel')
const hits = (p: Page) => results(p).locator('.result-hit')
async function find(p: Page, q: string) {
  if (!(await input(p).count())) await p.keyboard.press(mod + '+Shift+f')
  await input(p).fill(q)
}
async function count(p: Page, n: number, state = 'done') {
  await expect(results(p)).toHaveAttribute('data-search-state', state)
  await expect(results(p)).toHaveAttribute('data-search-total', String(n))
}
async function edit(p: Page, text: string) {
  await editor(p).focus()
  await p.keyboard.press(mod + '+a')
  await p.keyboard.insertText(text)
}
async function manual(p: Page) {
  await p.addInitScript(() => localStorage.setItem('feather.prefs', JSON.stringify({ autoSave: false })))
}
async function split(p: Page) {
  await current(p).click({ button: 'right' })
  await button(p, '向右拆分').click()
  await expect(p.locator('.editor-group')).toHaveCount(2)
}

test('native search agrees with independent disk reads at all tree and index boundaries', async ({
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Native fixture runs once')
  test.setTimeout(120000)
  const dir = mkdtempSync(join(tmpdir(), 'Feather 全文 🔎 '))
  const api = nativeSession(dir)
  try {
    const expected = new Map<string, number>()
    let i = 0
    for (const n of [800, 801, 5000, 30001]) {
      for (; i < n; i++) {
        const part = 'd' + (i >> 8)
        if (!(i % 256)) mkdirSync(join(dir, part))
        const path = part + '/part ' + i + '.txt'
        const file = join(dir, path)
        const text =
          (i === 0 ? 'x'.repeat(350001) : '') +
          ' // 🙂 needle #' +
          i +
          '\n' +
          (i % 7 === 0 ? 'needle\n' : '')
        writeFileSync(file, text)
        expected.set(path, readFileSync(file, 'utf8').split('needle').length - 1)
      }
      if (n > 30000)
        expect((await api.request<{ truncated: boolean }>('list_project', {})).truncated).toBe(true)
      const actual = new Map<string, number>()
      let previews = 0
      for (let first = true; ; first = false) {
        const batch: Batch = await api.request('search_project', {
          token: n,
          request: first ? { ...defaults, query: 'needle', buffers: {} } : null,
        })
        expect(batch.failed).toBe(0)
        for (const file of batch.files) {
          if (actual.has(file.path)) throw Error('duplicate ' + file.path)
          actual.set(file.path, file.count)
          previews += file.hits.length
        }
        if (batch.done) break
      }
      expect(previews).toBe(80)
      expect(actual.size).toBe(n)
      expect([...expected].filter(([path, count]) => actual.get(path) !== count)).toEqual([])
    }
  } finally {
    api.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('groups, masks, history, invalid regex, pagination, Unicode and partial status', async ({
  page: p,
}) => {
  const path = 'src/中 文 [v1]🌤.ts'
  const { root } = await sample(p, {
    'main.ts': '// word WORD wordy',
    [path]: '\uFEFF// 🙂\r\n// 🙂 中文 词组\r\n' + '// word\n'.repeat(151),
    'src/skip.ts': 'word',
    '.gitignore': 'skip.ts\n',
    'src/next.go': 'word',
    'hidden.unindexed': 'x'.repeat(350001) + 'word',
    'build/asset.go': 'word',
  })
  await find(p, 'word')
  await count(p, 156)
  await expect(hits(p)).toHaveCount(80)
  await button(p, '搜索筛选').click()
  await p.getByPlaceholder('src', { exact: true }).fill('src')
  await p.getByPlaceholder('*.ts, *.go').fill('*.ts, *.go')
  await p.getByPlaceholder('**/test/**').fill('**/next.go')
  await count(p, 151)
  await p.getByRole('checkbox').check()
  await count(p, 152)
  await p.getByRole('checkbox').uncheck()
  await count(p, 151)
  await button(p, '下一页').click()
  await expect(hits(p)).toHaveCount(71)
  await expect(hits(p).last()).toContainText('153:4')
  await hits(p).last().click()
  await destination(p, path, '// word', 'word', 153)
  await find(p, '词组')
  await count(p, 1)
  await expect(hits(p).locator('mark')).toHaveText('词组')
  await expect(hits(p)).toContainText('2:10')
  await input(p).press('Enter')
  await destination(p, path, '// 🙂 中文 词组', '词组', 2)
  await button(p, '搜索历史').click()
  await expect(p.locator('.search-history')).toContainText('word')
  await button(p, '搜索历史').click()
  await button(p, '正则表达式').click()
  await find(p, '[')
  await expect(results(p)).toHaveAttribute('data-search-state', 'failed')
  await find(p, 'w.rd')
  await count(p, 151)
  await find(p, 'xx')
  await input(p).press('Escape')
  await expect(results(p)).toHaveAttribute('data-search-state', 'cancelled')
  await find(p, 'abc')
  await find(p, 'notFound')
  await count(p, 0)
  await expect(results(p)).toContainText('未找到匹配项')
  writeFileSync(join(root, 'src/oversize.ts'), Buffer.alloc(5 * 1024 * 1024 + 1))
  writeFileSync(join(root, 'src/binary.ts'), Buffer.from([0, 1]))
  writeFileSync(join(root, 'src/denied.ts'), 'notFound')
  chmodSync(join(root, 'src/denied.ts'), 0)
  await count(p, 0, 'partial')
  await expect(results(p)).toContainText('无法读取 1')
  await expect(results(p)).toContainText('超过 5 MiB 1')
  await expect(results(p)).toContainText('二进制 1')
})

test('open only, dirty overlays, split views, case and word options', async ({ page: p }) => {
  await manual(p)
  await sample(p, { 'main.ts': '// RemovedOnly', 'other.ts': '// NewOne' })
  await split(p)
  await edit(p, '// NewOne newone NewOnes')
  await find(p, 'RemovedOnly')
  await count(p, 0)
  await find(p, 'NewOne')
  await count(p, 4)
  await button(p, '区分大小写').click()
  await count(p, 3)
  await button(p, '全词').click()
  await count(p, 2)
  await p.locator('.search-scope').click()
  await count(p, 1)
  await edit(p, '// new')
  await count(p, 0)
  await expect(p.locator('.editor .cm-content')).toHaveText(['// new', '// new'])
})

test('external edits, atomic saves, rename, deletion, keep and explicit disk reload', async ({
  page: p,
}) => {
  await manual(p)
  const { root, put } = await sample(p, { 'main.ts': 'const a = 1', 'src/second.ts': 'const x = 1' })
  await p.getByRole('treeitem', { name: /second.ts/ }).click()
  await p.getByRole('tab', { name: /main.ts/ }).click()
  put('src/second.ts', 'const y = 2')
  put('main.ts', 'const b = 2')
  await expect(editor(p)).toHaveText('const b = 2')
  await p.getByRole('tab', { name: /second.ts/ }).click()
  await expect(editor(p)).toHaveText('const y = 2')
  for (let i = 0; i < 40; i++) put('src/second.ts', 'const n = ' + i)
  put('src/swap', 'const n = 40')
  renameSync(join(root, 'src/swap'), join(root, 'src/second.ts'))
  await expect(editor(p)).toHaveText('const n = 40')
  renameSync(join(root, 'src'), join(root, 'relocated'))
  await expect(current(p)).toHaveAttribute('title', 'relocated/second.ts')
  renameSync(join(root, 'relocated/second.ts'), join(root, 'renamed.ts'))
  await expect(current(p)).toHaveAttribute('title', 'renamed.ts')
  await edit(p, 'const local = 3')
  put('renamed.ts', 'const disk = 4')
  await button(p, '比较版本').click()
  await expect(p.locator('.cm-merge-a')).toContainText('const disk = 4')
  await expect(p.locator('.cm-merge-b')).toContainText('const local = 3')
  await p.getByRole('dialog').getByText('保留本地修改').click()
  await expect(editor(p)).toHaveText('const local = 3')
  expect(readFileSync(join(root, 'renamed.ts'), 'utf8')).toBe('const disk = 4')
  put('renamed.ts', 'const disk = 5')
  await p.keyboard.press(mod + '+s')
  await expect(editor(p)).toHaveText('const local = 3')
  await button(p, '重新载入磁盘内容…').click()
  await button(p, '放弃本地修改并重新载入').click()
  await expect(editor(p)).toHaveText('const disk = 5')
  unlinkSync(join(root, 'renamed.ts'))
  await expect(p.locator('.external-notice')).toContainText('已删除')
  await button(p, '保留在编辑器').click()
  await expect(editor(p)).toHaveText('const disk = 5')
  await expect(button(p, '另存为…')).toBeVisible()
  await button(p, '重新创建文件').click()
  await expect(p.locator('.external-notice')).toHaveCount(0)
  expect(readFileSync(join(root, 'renamed.ts'), 'utf8')).toBe('const disk = 5')
})

test('preserves live split editors, scroll, selection, folds and bookmarks on reload', async ({
  page: p,
}) => {
  const rows = Array.from({ length: 350 }, (_, i) => '// ' + i + ' ' + '.'.repeat(200))
  rows[195] = 'function folded() {'
  rows[196] = '  return 123'
  rows[197] = '}'
  rows[200] = 'const anchor = 2'
  const text = rows.join('\n')
  const { put } = await sample(p, { 'main.ts': text })
  await split(p)
  await find(p, 'anchor')
  await hits(p).first().click()
  await expect(editor(p).locator('.cm-activeLine')).toContainText('anchor')
  await p.keyboard.press('F3')
  const scroller = p.locator('.current .editor .cm-scroller')
  await p.locator('.current .cm-foldGutter .fold-marker.expanded').first().click()
  await expect(p.locator('.current .cm-foldPlaceholder')).toBeVisible()
  await hits(p).first().click()
  await expect.poll(() => p.evaluate(() => getSelection()?.toString())).toBe('anchor')
  const element = await editor(p).elementHandle()
  await scroller.evaluate((s) => {
    s.scrollLeft = 100
  })
  const top = await scroller.evaluate((s) => s.scrollTop)
  put('main.ts', '// inserted\n' + text)
  await expect(p.locator('.status')).toContainText('行 202')
  expect(await element!.evaluate((el) => el.isConnected)).toBe(true)
  await expect.poll(() => p.evaluate(() => getSelection()?.toString())).toBe('anchor')
  await expect(p.locator('.current .cm-foldPlaceholder')).toBeVisible()
  await expect(p.locator('.current .cm-bookmarked')).toContainText('202')
  await expect.poll(() => scroller.evaluate((s) => s.scrollLeft)).toBeGreaterThan(50)
  expect(Math.abs((await scroller.evaluate((s) => s.scrollTop)) - top)).toBeLessThan(70)
  await expect(p.locator('.editor-group:not(.current) .cm-line').first()).toContainText('inserted')
})

test('updates an active search, file tree and language results after a branch switch', async ({
  page: p,
}) => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' })
  const { root, put } = await sample(
    p,
    {
      'main.ts': "import { total } from './dep'\ntotal()",
      'dep.ts': 'export function total(){return 1}',
    },
    (dir) => {
      git(dir, 'init', '-b', 'first')
      git(dir, 'config', 'user.name', 'Fixture')
      git(dir, 'config', 'user.email', 'test@example.invalid')
      git(dir, 'config', 'commit.gpgSign', 'false')
      git(dir, 'config', 'core.hooksPath', join(dir, '.git/no-hooks'))
      git(dir, 'add', '.')
      git(dir, 'commit', '-m', 'initial')
      git(dir, 'switch', '-c', 'second')
      writeFileSync(join(dir, 'dep.ts'), '// next branch\nexport function total(){return 2}')
      git(dir, 'add', '.')
      git(dir, 'commit', '-m', 'second')
      git(dir, 'switch', 'first')
    },
  )
  await find(p, 'next branch')
  await count(p, 0)
  git(root, 'switch', 'second')
  await count(p, 1)
  await expect(p.locator('.title-branch')).toContainText('second')
  await at(p, 'total')
  await destination(p, 'dep.ts', 'export function total(){return 2}', 'total', 2)
  await p.keyboard.press('Shift+F12')
  await button(p, '在引用栏展示').click()
  await expect(p.locator('.results .result-hit')).toHaveCount(1)
  put('main.ts', "import { total } from './dep'\n// next branch\ntotal()\ntotal()")
  await expect(p.locator('.results')).toContainText('文件已变化')
  await count(p, 2)
  await at(p, 'total', 'Shift+F12')
  await expect(p.locator('.navigation-popup [role=option]')).toHaveCount(2)
  await p.keyboard.press('Escape')
  git(root, 'reset', '--hard', 'HEAD')
  await count(p, 1)
  put('added.ts', '// next branch')
  await count(p, 2)
  renameSync(join(root, 'added.ts'), join(root, 'renamed.ts'))
  await expect(results(p)).toContainText('renamed.ts')
  unlinkSync(join(root, 'renamed.ts'))
  await count(p, 1)
  // The sibling bare repo and both branches live inside sample's temporary
  // home. Exercise checkout and pull without contacting a remote service.
  const origin = join(root, '..', 'origin.git')
  git(root, 'clone', '--bare', '--no-hardlinks', '.', origin)
  git(root, 'checkout', 'first')
  await expect(editor(p)).toContainText('return 1')
  await count(p, 0)
  git(root, 'pull', '--ff-only', origin, 'second')
  await expect(editor(p)).toContainText('return 2')
  await count(p, 1)
  await expect(p.locator('.title-branch')).toContainText('first')
})

test('Web Worker supports case, regex, recent drafts and paged results', async ({ page: p }) => {
  await manual(p)
  await p.goto('/')
  await expect(editor(p)).toContainText('fetchWeather')
  await edit(p, '// 🙂 ' + 'WebProbe '.repeat(500))
  await find(p, 'WebProbe')
  await count(p, 500)
  await button(p, '下一页').click()
  await expect(p.locator('.search-pages')).toContainText('81–160')
  await button(p, '正则表达式').click()
  await find(p, 'WebP[ro]+be')
  await count(p, 500)
  await find(p, '[')
  await expect(results(p)).toHaveAttribute('data-search-state', 'failed')
  await find(p, 'webprobe')
  await button(p, '区分大小写').click()
  await count(p, 0)
})

test('late search batches never win over edits, cancellation or a newer query', async ({ page: p }) => {
  const { put, root } = await sample(p, {
    'main.ts': '// OldToken',
    'gone.ts': '// OldToken',
    'move.ts': '// OldToken',
  })
  // Hold a real first IPC response after scanning but before React sees it.
  async function hold() {
    await p.evaluate(() => {
      const w = window as unknown as { __TAURI_INTERNALS__: { invoke: Function }; resume?: () => void }
      const api = w.__TAURI_INTERNALS__
      const invoke = api.invoke
      api.invoke = async (cmd: string, args: unknown) => {
        if (cmd !== 'search_project') return invoke(cmd, args)
        api.invoke = invoke
        const value = await invoke(cmd, args)
        await new Promise<void>((ok) => {
          w.resume = () => {
            delete w.resume
            ok()
          }
        })
        return value
      }
    })
  }
  const held = () => p.waitForFunction(() => 'resume' in window)
  const resume = () => p.evaluate(() => (window as unknown as { resume: () => void }).resume())
  await hold()
  await find(p, 'OldToken')
  await held()
  put('main.ts', '// NewToken')
  unlinkSync(join(root, 'gone.ts'))
  renameSync(join(root, 'move.ts'), join(root, 'new name.ts'))
  await count(p, 1)
  await expect(results(p)).toContainText('new name.ts')
  await resume()
  await hold()
  await find(p, 'NewToken')
  await held()
  await button(p, '取消搜索').click()
  await resume()
  await count(p, 0, 'cancelled')
  await hold()
  await find(p, 'OldToken')
  await held()
  await find(p, 'NewToken')
  await count(p, 1)
  await resume()
  await expect(p.locator('.result-path')).toContainText('main.ts')
  await expect(hits(p).locator('mark')).toHaveText('NewToken')
})

test('Web import or live directory handle searches unopened sources after switching projects', async ({
  page: p,
  browserName,
}) => {
  await p.goto('/')
  await expect(editor(p)).toContainText('fetchWeather')
  await find(p, 'fetchWeather')
  const contents = '\uFEFF// 🙂\r\n// 🙂 pathHit\r\n'
  if (browserName === 'chromium') {
    await p.evaluate(async (text) => {
      const root = await navigator.storage.getDirectory()
      const dir = await root.getDirectoryHandle('sample', { create: true })
      for (const [name, value] of Object.entries({
        'main.ts': '// start',
        'hidden.txt': 'pathHit',
        '.gitignore': 'hidden.txt\n',
        'other 文.ts': text,
      })) {
        const file = await dir.getFileHandle(name, { create: true })
        const writer = await file.createWritable()
        await writer.write(value)
        await writer.close()
      }
      Object.defineProperty(window, 'showDirectoryPicker', { value: async () => dir })
    }, contents)
    await p.keyboard.press(mod + '+o')
    await expect(editor(p)).toContainText('start')
  } else {
    const selecting = p.waitForEvent('filechooser')
    await p.locator('.project-button').click()
    await p.getByText('打开文件…').click()
    await (
      await selecting
    ).setFiles({ name: 'other 文.ts', mimeType: 'text/plain', buffer: Buffer.from(contents) })
    await expect(editor(p)).toContainText('pathHit')
  }
  await find(p, 'pathHit')
  await count(p, 1)
  await expect(hits(p)).toContainText('2:7')
  await input(p).press('Enter')
  await destination(p, 'other 文.ts', '// 🙂 pathHit', 'pathHit', 2)
  if (browserName === 'chromium') {
    await p.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('sample')
      const writer = await (await dir.getFileHandle('other 文.ts')).createWritable()
      await writer.write('// same size')
      await writer.close()
      window.dispatchEvent(new Event('focus'))
    })
    await expect(editor(p)).toContainText('same size')
    await count(p, 0)
  }
})

test('keyboard navigation wraps pages and ignores an unchanged focus check', async ({ page: p }) => {
  await sample(p, { 'main.ts': '// Match\n'.repeat(151) })
  await find(p, 'Match')
  await input(p).press('Enter')
  await destination(p, 'main.ts', '// Match', 'Match', 1)
  await count(p, 151)
  await p.keyboard.press('Shift+F4')
  await destination(p, 'main.ts', '// Match', 'Match', 151)
  await p.evaluate(() => window.dispatchEvent(new Event('focus')))
  await p.keyboard.press('F4')
  await destination(p, 'main.ts', '// Match', 'Match', 1)
  await p.keyboard.press('F4')
  await destination(p, 'main.ts', '// Match', 'Match', 2)
})

test('bulk creation, replacement and deletion converge without dropping a draft', async ({
  page: p,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Native burst fixture runs once')
  test.setTimeout(60000)
  await manual(p)
  const { root, put } = await sample(p, { 'main.ts': '// before', 'dep.ts': '// other' })
  await edit(p, '// my draft')
  await find(p, 'burstToken')
  await count(p, 0)
  for (let i = 0; i < 1200; i++) put('generated/part ' + i + '.data', 'burstToken')
  put('main.ts', '// someone else')
  await expect(results(p)).toHaveAttribute('data-search-total', '1200', { timeout: 15000 })
  await count(p, 1200)
  await expect(editor(p)).toContainText('my draft')
  await expect(p.locator('.external-notice')).toContainText('磁盘内容已变化')
  for (let i = 0; i < 1200; i++) {
    if (i % 3 === 0) unlinkSync(join(root, 'generated/part ' + i + '.data'))
    else put('generated/part ' + i + '.data', 'changed instead')
  }
  put('dep.ts', '// burstToken')
  await expect(results(p)).toHaveAttribute('data-search-total', '1', { timeout: 15000 })
  await count(p, 1)
  await expect(p.locator('.result-path')).toContainText('dep.ts')
  expect(readFileSync(join(root, 'main.ts'), 'utf8')).toBe('// someone else')
  await expect(editor(p)).toContainText('my draft')
})
