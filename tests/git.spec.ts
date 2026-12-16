import { test, expect, type Page } from '@playwright/test'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { resolve, join, delimiter } from 'node:path'

const root = resolve('src-tauri')
const bridge = join(
  root,
  'target/debug/examples/git_bridge' + (process.platform === 'win32' ? '.exe' : ''),
)
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const gitPanel = async (p: Page) => {
  await p
    .locator('.rail')
    .getByRole('button', { name: /Git 更改/ })
    .click()
  await expect(p.locator('.git .dialog')).toBeVisible()
}
let dir: string
const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
const put = (content: string, path = 'main.ts') => writeFileSync(join(dir, path), content)
const commit = (msg: string) => {
  git('add', '-A')
  git('commit', '-m', msg)
}
function init() {
  git('init', '-b', 'main')
  git('config', 'user.email', 'feather@example.invalid')
  git('config', 'user.name', 'Feather Tests')
  git('config', 'commit.gpgSign', 'false')
  git('config', 'core.hooksPath', join(dir, '.git/no-hooks'))
}
test.beforeAll(() => {
  test.setTimeout(240000)
  const caches = join(homedir(), 'Library/Caches/feather-tools')
  const env = { ...process.env }
  if (spawnSync('cargo', ['--version']).error && existsSync(join(caches, 'cargo/bin/cargo'))) {
    env.CARGO_HOME = join(caches, 'cargo')
    env.RUSTUP_HOME = join(caches, 'rustup')
    env.PATH = join(caches, 'cargo/bin') + delimiter + env.PATH
  }
  execFileSync('cargo', ['build', '--quiet', '--example', 'git_bridge'], {
    cwd: root,
    env,
    timeout: 240000,
  })
})
test.beforeEach(async ({ page: p }) => {
  dir = mkdtempSync(join(tmpdir(), 'feather-git-'))
  p.on('pageerror', (error) => {
    throw error
  })
  // Replace only desktop transport and windowing. All project I/O and Git requests
  // run through the Rust implementation against an isolated on-disk repository.
  await p.exposeFunction('requestFromDesktop', (cmd: string, args: unknown) => {
    if (cmd.startsWith('plugin:')) return cmd.endsWith('is_fullscreen') ? false : 1
    const result = JSON.parse(
      execFileSync(bridge, [dir], {
        encoding: 'utf8',
        input: JSON.stringify({ cmd, ...(args as object) }),
        maxBuffer: 25600000,
      }),
    )
    if (result.error) throw Error(result.error)
    return result.data
  })
  await p.addInitScript(() => {
    const w = window as unknown as {
      requestFromDesktop: Function
      isTauri: boolean
      __TAURI_INTERNALS__: unknown
    }
    w.isTauri = true
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      invoke: w.requestFromDesktop,
      transformCallback: () => 1,
      unregisterCallback: () => {},
    }
  })
})
test.afterEach(async ({ page: p }) => {
  await p.close()
  if (dir) rmSync(dir, { recursive: true, force: true })
})
async function open(p: Page) {
  await p.goto('/')
  await expect(p.locator('.project-button')).toContainText('feather-git-')
  await expect(p.locator('.editor .cm-content')).toBeVisible()
}
test('compare, stage, unstage, commit selected files, amend and inspect commit history', async ({
  page: p,
}) => {
  init()
  put('export const speed = 1\n')
  commit('initial version')
  put('export const speed = 2\n')
  put('export const external = true\n', 'extra.ts')
  await open(p)
  await gitPanel(p)
  await expect(p.locator('.git-file')).toHaveCount(2)
  const left = p.locator('.cm-merge-a .cm-content'),
    right = p.locator('.cm-merge-b .cm-content')
  await expect(left).toContainText('speed = 1')
  await expect(right).toContainText('speed = 2')
  await expect(p.locator('.cm-merge-a .cm-changedLine')).toHaveCount(1)
  await button(p, '暂存 main.ts').click()
  await expect(button(p, '取消暂存 main.ts')).toBeVisible()
  expect(git('diff', '--cached', '--name-only')).toBe('main.ts')
  await button(p, '取消暂存 main.ts').click()
  await expect(button(p, '暂存 main.ts')).toBeVisible()
  expect(git('diff', '--cached', '--name-only')).toBe('')
  await p.getByLabel('提交 extra.ts').uncheck()
  await p.getByLabel('提交说明').fill('update speed')
  await button(p, '提交 (1)').click()
  await expect(p.locator('.git-note')).toContainText('已提交')
  expect(git('status', '--short')).toBe('?? extra.ts')
  const old = git('rev-parse', 'HEAD')
  await p.getByLabel('修订上次提交').check()
  await expect(p.getByLabel('提交说明')).toHaveValue('update speed')
  await p.getByLabel('提交说明').fill('update speed and extra')
  await button(p, '修订提交 (1)').click()
  await button(p, '确认').click()
  await expect(p.locator('.git-note')).toContainText('已修订')
  expect(git('log', '-1', '--format=%s')).toBe('update speed and extra')
  expect(git('rev-parse', 'HEAD')).not.toBe(old)
  expect(git('rev-list', '--count', 'HEAD')).toBe('2')
  await button(p, '历史').click()
  await expect(p.locator('.git-log button')).toHaveCount(2)
  await p.locator('.git-file').filter({ hasText: 'main.ts' }).click()
  await expect(left).toContainText('speed = 1')
  await expect(right).toContainText('speed = 2')
  await p.locator('.git-log button').last().click()
  await expect(right).toContainText('speed = 1')
})
test('saved files opt into per-repository staging and automatic commits without unrelated changes', async ({
  page: p,
}) => {
  init()
  put('const n = 1\n')
  commit('base')
  await open(p)
  await p.keyboard.press(mod + '+9')
  await button(p, '自动操作').click()
  const mode = p.getByLabel('保存后自动 Git 操作')
  await expect(mode).toHaveValue('off')
  await mode.selectOption('stage')
  await p.keyboard.press('Escape')
  const edit = async (text: string) => {
    await p.locator('.editor .cm-content').focus()
    await p.keyboard.press(mod + '+a')
    await p.keyboard.insertText(text)
    await expect(p.locator('.save-status')).toContainText('已保存')
  }
  await edit('const n = 2\n')
  await expect.poll(() => git('diff', '--cached', '--name-only')).toBe('main.ts')
  put('unrelated', 'other.txt')
  git('add', 'other.txt')
  await gitPanel(p)
  await button(p, '自动暂存已开启').click()
  await mode.selectOption('commit')
  await p.keyboard.press('Escape')
  await p.reload()
  await expect(p.locator('.status')).toContainText('自动提交')
  await edit('const n = 3')
  await edit('const n = 4')
  await expect.poll(() => git('log', '-1', '--format=%s'), { timeout: 9500 }).toBe('Update main.ts')
  expect(git('rev-list', '--count', 'HEAD')).toBe('2')
  expect(git('show', 'HEAD:main.ts')).toBe('const n = 4')
  expect(git('diff', '--cached', '--name-only')).toBe('other.txt')
})
test('real merge conflict supports per-block choices, manual corrections, staging and a merge commit', async ({
  page: p,
}) => {
  init()
  const lines = Array.from({ length: 75 }, (_, i) => '// line ' + i).join('\n')
  const content = (label: string) => '// ' + label + ' 1\n' + lines + '\n// ' + label + ' 2\n'
  put(content('original'))
  commit('base')
  git('checkout', '-qb', 'feature')
  put(content('incoming'))
  commit('incoming')
  git('checkout', '-q', 'main')
  put(content('current'))
  commit('ours')
  await open(p)
  await gitPanel(p)
  await button(p, '管理本地分支').click()
  await p.getByLabel('本地分支', { exact: true }).selectOption('feature')
  await button(p, '合并到当前分支').click()
  await button(p, '确认').click()
  const save = button(p, '保存并标记已解决')
  await expect(save).toBeDisabled()
  await expect(p.locator('.conflict-tools')).toContainText('冲突 1 / 2')
  await button(p, '下一处冲突').click()
  const fragments = p.locator('.conflict-fragment')
  await expect(fragments).toHaveText(['// current 2', '// incoming 2'])
  await expect(fragments.last()).toBeInViewport()
  await p.setViewportSize({ width: 720, height: 470 })
  await expect(p.locator('.git-list')).toBeHidden()
  await expect(fragments.first()).toBeInViewport()
  await expect(fragments.last()).toBeInViewport()
  await button(p, '显示更改列表').click()
  await expect(p.locator('.git-list')).toBeVisible()
  await p.setViewportSize({ width: 1360, height: 860 })
  await button(p, '上一处冲突').click()
  await expect(fragments.first()).toHaveText('// current 1')
  await button(p, '查看共同祖先').click()
  await expect(p.locator('.merge-pane').first()).toContainText('original 1')
  await button(p, '显示当前版本').click()
  await button(p, '接受当前').click()
  await expect(p.locator('.conflict-tools')).toContainText('冲突 1 / 1')
  await p.keyboard.press('Escape')
  await expect(p.getByRole('alertdialog')).toBeVisible()
  await button(p, '取消').click()
  await button(p, '接受传入').click()
  await expect(save).toBeEnabled()
  const merged = p.getByLabel('合并结果 · 可编辑')
  await merged.focus()
  await p.keyboard.press(mod + '+ArrowUp')
  await p.keyboard.insertText('// reviewed\n')
  await save.click()
  await expect(p.locator('.git-note')).toContainText('已解决并暂存')
  expect(git('ls-files', '--unmerged')).toBe('')
  const result = '// reviewed\n// current 1\n' + lines + '\n// incoming 2\n'
  expect(readFileSync(join(dir, 'main.ts'), 'utf8')).toBe(result)
  await p.getByLabel('提交说明').fill('merged changes')
  await p.getByRole('button', { name: /完成合并/ }).click()
  await expect(p.locator('.git-note')).toContainText('已提交')
  expect(git('rev-list', '--parents', '-1', 'HEAD').split(' ')).toHaveLength(3)
  await p.keyboard.press('Escape')
  await expect(p.locator('.editor .cm-content')).toContainText('reviewed')
  await expect(p.locator('.editor .cm-content')).not.toContainText('<<<<<<<')
})
test('create and switch local branches, protect uncommitted files and refresh changed editors on fast-forward', async ({
  page: p,
}) => {
  init()
  put('export const env = "initial"\n')
  commit('initial')
  await open(p)
  await gitPanel(p)
  const branches = button(p, '管理本地分支')
  await branches.click()
  await p.getByLabel('新分支名').fill('work/demo')
  await button(p, '新建并切换').click()
  await expect(branches).toHaveText('work/demo')
  expect(git('branch', '--show-current')).toBe('work/demo')
  put('export const env = "demo"\n')
  await branches.click()
  await button(p, '切换').click()
  await expect(p.getByRole('alert')).toContainText('工作区有更改')
  expect(git('branch', '--show-current')).toBe('work/demo')
  commit('demo')
  await button(p, '切换').click()
  await expect(p.getByRole('alert')).toContainText('当前分支或提交已改变')
  await button(p, '刷新 Git').click()
  await expect(p.getByLabel('本地分支', { exact: true })).toHaveCount(0)
  await branches.click()
  await button(p, '切换').click()
  await expect(branches).toHaveText('main')
  await branches.click()
  await button(p, '合并到当前分支').click()
  await button(p, '确认').click()
  await expect(p.locator('.git-note')).toContainText('已合并 work/demo')
  expect(git('branch', '--show-current')).toBe('main')
  expect(git('log', '-1', '--format=%s')).toBe('demo')
  await p.keyboard.press('Escape')
  await expect(p.locator('.editor .cm-content')).toContainText('env = "demo"')
})
test('initialize an empty repository and keep the titlebar and dialog usable at minimum size', async ({
  page: p,
}) => {
  put('const start = 0')
  await p.setViewportSize({ width: 720, height: 470 })
  await open(p)
  await gitPanel(p)
  await button(p, '初始化 Git 仓库').click()
  await expect(p.locator('.git-file')).toHaveCount(1)
  await expect(p.locator('.git .dialog')).toBeInViewport({ ratio: 1 })
  await expect(p.locator('.git-commit .primary')).toBeInViewport({ ratio: 1 })
  await expect(p.locator('.title-left img')).toHaveCount(1)
  await expect(p.locator('.title-left img')).toHaveAttribute('src', '/feather.svg')
  expect(git('status', '--short')).toBe('?? main.ts')
})
