import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  renameSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, sep } from 'node:path'
import { buildBridge, connectDesktop, nativeSession } from './desktop'
import { put } from './mavenFixture'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const tab = (p: Page, name: string) => p.getByRole('tab', { name, exact: true })
const editor = (p: Page) => p.locator('.current .cm-content')
const code = (p: Page) => editor(p).locator('.cm-line')
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const list = (p: Page) => p.locator('.cm-tooltip-autocomplete')
const check = (p: Page) => p.locator('.check-code')
async function replace(p: Page, text: string) {
  await editor(p).focus()
  await p.keyboard.press(mod + '+a')
  await p.keyboard.insertText(text)
}
async function menu(p: Page, name: string) {
  await code(p).first().click({ button: 'right' })
  await button(p, name).click()
}
async function example(p: Page, extra: Record<string, string> = {}) {
  p.on('pageerror', (e) => {
    throw e
  })
  await p.addInitScript((entries) => {
    localStorage.setItem('feather.example', JSON.stringify(entries))
    if (!localStorage.getItem('feather.prefs'))
      localStorage.setItem('feather.prefs', JSON.stringify({ autoSave: false }))
  }, Object.entries(extra))
  await p.goto('/')
  await tab(p, 'analyze.py').click()
  await expect(editor(p)).toContainText('summarize')
}
async function complete(p: Page, source: string, name: string) {
  await replace(p, source.slice(0, -1))
  await p.keyboard.type(source.slice(-1))
  await expect(list(p).getByRole('option').filter({ hasText: name }).first()).toBeVisible()
  await p.keyboard.press('Escape')
}

test('Nimbus, Python indentation, stubs, signatures, docstrings and completion contexts', async ({
  page: p,
}) => {
  await example(p)
  await expect(check(p)).toHaveAttribute('data-check', 'ready')
  await expect(p.locator('.status')).toContainText('空格 4')
  await editor(p)
    .getByText('mean', { exact: true })
    .last()
    .click({ modifiers: [mod] })
  await expect(tab(p, 'statistics.pyi')).toHaveAttribute('aria-selected', 'true')
  await expect(editor(p)).toHaveAttribute('aria-readonly', 'true')
  await expect(editor(p)).toContainText('def mean(')
  await tab(p, 'analyze.py').click()
  await replace(p, 'if True:\n    if True:')
  await p.keyboard.press('Enter')
  await p.keyboard.type('pass')
  expect(await code(p).last().textContent()).toBe('        pass')
  await p.keyboard.press('Escape')
  await replace(
    p,
    'def add(x: int, y: int) -> int:\n    """Add two numbers."""\n    return x + y\n\nadd',
  )
  await p.keyboard.type('(')
  await expect(p.locator('.parameters strong')).toContainText('x: int')
  await p.keyboard.type('1, ')
  await expect(p.locator('.parameters strong')).toContainText('y: int')
  await p.keyboard.type('2)')
  await expect(p.locator('.parameters')).toHaveCount(0)
  await code(p).last().getByText('add', { exact: true }).hover()
  await expect(p.locator('.signature')).toContainText('Add two numbers.')
  for (const text of ['# comment ', 'message = "']) {
    await replace(p, text)
    await p.keyboard.type('sup')
    await p.waitForTimeout(450)
    await expect(list(p)).toHaveCount(0)
  }
  await complete(p, 'sup', 'super')
  await complete(p, 'hasat', 'hasattr')
  await complete(p, 'boo', 'bool')
  await complete(p, 'de', 'function')
})

test('parameter, return, inherited members, imports, auto import transaction and undo', async ({
  page: p,
}) => {
  await example(p)
  for (const [src, label] of [
    ['def f(xs: list[str]):\n    xs.ap', 'append'],
    ['def values() -> list[str]:\n    return []\nvalues().ap', 'append'],
    ['import os\nos.path.jo', 'join'],
    ['import json\njson.loa', 'loads'],
    ['from pathlib import Path\np = Path(".")\np.read_t', 'read_text'],
    ['from pathl', 'pathlib'],
  ])
    await complete(p, src, label)
  await replace(
    p,
    'class Report:\n    def allowedBad(self): pass\nclass Base:\n    def allowedGood(self): pass\nclass User(Base):\n    def go(self):\n        self.al',
  )
  await p.keyboard.type('l')
  await expect(list(p)).toContainText('allowedGood')
  await expect(list(p)).not.toContainText('allowedBad')
  await p.keyboard.press('Escape')
  await replace(p, 'value = Pa')
  await p.keyboard.type('th')
  await list(p).getByRole('option').filter({ hasText: 'pathlib' }).first().click()
  await expect(editor(p)).toContainText('from pathlib import Path')
  await expect(editor(p)).toContainText('value = Path')
  await p.keyboard.press(mod + '+z')
  await expect(editor(p)).not.toContainText('import')
})

test('type and syntax diagnostics, stale results, quick fix and plugin state', async ({ page: p }) => {
  await example(p)
  await check(p).click()
  for (const [text, expected] of [
    ['def broken(x)\n    pass', 'Expected ":"'],
    ['if True:\nprint(1)', 'indented block'],
    ['print(unknown)', 'not defined'],
    ['import missing_fixture_xyz', 'could not be resolved'],
    ['age: int = "hello"', 'not assignable'],
    ['def f(x): pass\nf()', 'Argument missing'],
  ]) {
    await replace(p, text)
    await expect(p.locator('.results')).toContainText(expected)
    await expect(p.locator('.cm-lintRange-error,.cm-lintPoint-error').first()).toBeAttached()
  }
  await replace(p, 'bad = missing')
  await replace(p, 'age: int = 12')
  await expect(check(p)).toHaveAttribute('data-check', 'ready')
  await expect(p.locator('.results')).toContainText('当前文件没有已知问题')
  await replace(p, 'import json\n\nprint(1)')
  await expect(p.locator('.results')).toContainText('unused')
  await editor(p).getByText('json', { exact: true }).click({ button: 'right' })
  await p.getByRole('button', { name: /Remove unused import/ }).click()
  await expect(editor(p)).not.toContainText('json')
  await button(p, '编辑器设置').click()
  await button(p, '语言插件').click()
  await p.getByRole('switch', { name: 'Python', exact: true }).click()
  await p.keyboard.press('Escape')
  await expect(check(p)).toHaveAttribute('data-check', 'off')
  await expect(p.locator('.cm-lintRange-error')).toHaveCount(0)
  await expect(p.locator('.results')).not.toContainText('当前文件没有已知问题')
})

test('problem icons distinguish Ruff warnings from type errors', async ({ page: p }) => {
  await example(p)
  await replace(p, 'import json\n\nage: int = "hello"')
  await check(p).click()
  const rows = p.locator('.results .issue')
  const error = rows.filter({ hasText: 'not assignable' })
  const warning = rows.filter({ hasText: 'unused' })
  await expect(error).toHaveCount(1)
  await expect(warning).toHaveCount(1)
  const errorIcon = error.getByRole('img', { name: '错误' })
  const warningIcon = warning.getByRole('img', { name: '警告' })
  await expect(errorIcon).toBeVisible()
  await expect(warningIcon).toBeVisible()
  const red = await errorIcon.evaluate((el) => getComputedStyle(el).color)
  await expect(warningIcon).not.toHaveCSS('color', red)
  await warning.click()
  await expect(p.locator('.status')).toContainText('行 1')
  await error.click()
  await expect(p.locator('.status')).toContainText('行 3')
})

test('cross-file alias, receiver-specific references, semantic rename and unsaved updates', async ({
  page: p,
}) => {
  await example(p, {
    'api.py': 'def load() -> list[str]:\n    return []\n',
    'users/service.py': 'def load(): return 10',
    'orders/service.py': 'def load(): return 20',
  })
  await replace(p, 'from users.service import load\nload()')
  await code(p)
    .last()
    .getByText('load', { exact: true })
    .click({ modifiers: [mod] })
  await expect(editor(p)).toContainText('return 10')
  await tab(p, 'analyze.py').click()
  await replace(p, 'from api import load as fetch\nfetch()')
  await code(p)
    .last()
    .getByText('fetch', { exact: true })
    .click({ modifiers: [mod] })
  await expect(tab(p, 'api.py')).toHaveAttribute('aria-selected', 'true')
  await editor(p)
    .getByText('load', { exact: true })
    .click({ modifiers: [mod] })
  await expect(tab(p, 'analyze.py')).toHaveAttribute('aria-selected', 'true')
  await expect(p.locator('.status')).toContainText('行 2')
  await tab(p, 'api.py').click()
  await editor(p).getByText('load', { exact: true }).click({ button: 'right' })
  await button(p, '重命名符号').click()
  await p.getByLabel('新符号名').fill('read_data')
  await p.getByRole('dialog').getByRole('button', { name: '重命名符号' }).click()
  await expect(editor(p)).toContainText('def read_data')
  await replace(p, 'def read_data() -> dict[str, int]:\n    return {}\n')
  await tab(p, 'analyze.py').click()
  await expect(editor(p)).toContainText('from api import read_data as fetch')
  await complete(p, 'from api import read_data as fetch\nfetch().ke', 'keys')
  await replace(
    p,
    'class User:\n    def save(self): pass\nclass Report:\n    def save(self): pass\nUser().save()\nReport().save()',
  )
  await editor(p).getByText('save', { exact: true }).first().click()
  await p.keyboard.press('Shift+F12')
  await expect(p.locator('.navigation-popup')).toContainText('User().save')
  await expect(p.locator('.navigation-popup')).not.toContainText('Report().save')
})

test('Ruff organizes imports separately, supports undo and formats on save', async ({ page: p }) => {
  await example(p)
  await replace(p, 'import sys\nimport os\nimport json\nprint( sys.path,json.load )')
  await menu(p, '整理并清理未使用的导入')
  await expect(code(p).first()).toHaveText('import json')
  await expect(editor(p)).not.toContainText('import os')
  await editor(p).focus()
  await p.keyboard.press(mod + '+z')
  await expect(editor(p)).toContainText('import os')
  await menu(p, '格式化代码')
  await expect(editor(p)).toContainText('print(sys.path, json.load)')
  await p.keyboard.press(mod + '+z')
  await expect(editor(p)).toContainText('print( sys.path,json.load )')
  await button(p, 'Python 解释器').click()
  await p.getByRole('switch', { name: '保存时使用 Ruff 格式化' }).click()
  await p.keyboard.press('Escape')
  await replace(p, 'x=  1')
  await p.keyboard.press(mod + '+s')
  await expect(editor(p)).toContainText('x = 1')
  await p.keyboard.press(mod + '+z')
  await expect(editor(p)).toContainText('x=  1')
})

test('server load failure keeps local editing and never reports a clean check', async ({ page: p }) => {
  await p.route('**/pyright.worker-*.js', (r) => r.abort())
  await example(p)
  await replace(p, 'def broken(x)\n    pass')
  await expect(check(p)).toHaveAttribute('data-check', 'failed')
  await expect(p.locator('.cm-lintRange-error,.cm-lintPoint-error').first()).toBeAttached()
  await complete(p, 'sup', 'super')
})

test.describe('native Python integration', () => {
  test.beforeAll(buildBridge)
  test('create .venv, install a local wheel, refresh packages and detect replacement', async ({
    page: p,
  }) => {
    test.setTimeout(80000)
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'feather venv ')))
    const py = process.env.FEATHER_PYTHON ?? 'python3'
    const env = join(dir, '.venv')
    const bin = join(env, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    const interpreter = execFileSync(py, ['-I', '-c', 'import sys; print(sys.executable)'], {
      encoding: 'utf8',
    }).trim()
    try {
      const wheel = 'feather_sample-1.0-py3-none-any.whl'
      // Build a minimal local wheel with only the standard library. Keep pip offline.
      execFileSync(py, [
        '-I',
        '-c',
        `import zipfile,sys
with zipfile.ZipFile(sys.argv[1], 'w') as f:
    d = 'feather_sample-1.0.dist-info/'
    f.writestr('feather_sample/__init__.py', 'def forecast() -> str: return "sunny"')
    f.writestr(d+'METADATA', 'Metadata-Version: 2.1\\nName: feather-sample\\nVersion: 1.0\\n')
    f.writestr(d+'WHEEL','Wheel-Version: 1.0\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n')
    f.writestr(d+'RECORD',''.join(n+',,\\n' for n in f.namelist()+[d+'RECORD']))`,
        join(dir, wheel),
      ])
      put(join(dir, 'requirements.txt'), '--no-index\n./' + wheel + '\n')
      put(
        join(dir, 'main.py'),
        `import os, sys, subprocess, shutil
from pathlib import Path
from feather_sample import forecast
env = Path(__file__).parent / '.venv'
assert Path(sys.prefix) == env == Path(os.environ['VIRTUAL_ENV'])
assert Path(shutil.which('pip')).parent == Path(sys.executable).parent
child = subprocess.check_output(['python', '-c', 'import sys; print(sys.prefix)'], text=True)
assert Path(child.strip()) == env
print('child in .venv', forecast())
`,
      )
      put(
        join(dir, 'test_venv.py'),
        `import unittest, sys, os
from feather_sample import forecast
class Env(unittest.TestCase):
    def test_env(self):
        self.assertEqual(sys.prefix, os.environ['VIRTUAL_ENV'])
        self.assertEqual(forecast(), 'sunny')
`,
      )
      const native = await connectDesktop(p, dir)
      const action = (kind: string, pythonTrust: boolean) =>
        native.request('python_action', { request: { kind, interpreter }, pythonTrust })
      await expect(action('create', false)).rejects.toThrow(/trust/i)
      expect(existsSync(env)).toBe(false)
      await p.addInitScript(() =>
        localStorage.setItem('feather.prefs', JSON.stringify({ autoSave: false })),
      )
      await p.goto('/')
      await button(p, 'Python 解释器').click()
      const dialog = p.getByRole('dialog')
      const path = p.getByLabel('Python 可执行文件绝对路径')
      await path.fill(interpreter)
      await button(p, '创建并使用 .venv').click()
      await expect(dialog.getByRole('status')).toContainText(bin, { timeout: 30000 })
      await expect(p.getByLabel('已发现的解释器')).toHaveValue(bin)
      expect(readFileSync(join(env, 'pyvenv.cfg'), 'utf8')).toContain(
        'include-system-site-packages = false',
      )
      expect(readFileSync(join(env, '.gitignore'), 'utf8')).toContain('*')
      await expect(action('create', true)).rejects.toThrow(/already/)
      await expect(action('install', false)).rejects.toThrow(/trust/i)
      const install = button(p, '将 requirements.txt 安装到 .venv')
      await expect(install).toBeEnabled()
      await p.locator('summary').first().click()
      await expect(dialog).not.toContainText('feather-sample · 1.0')
      await install.click()
      await expect(dialog).toContainText('feather-sample · 1.0', { timeout: 20000 })
      const site = execFileSync(
        bin,
        ['-I', '-c', 'import sysconfig; print(sysconfig.get_path("purelib"))'],
        { encoding: 'utf8' },
      ).trim()
      put(
        join(site, 'weatherkit-2.0.dist-info/METADATA'),
        'Metadata-Version: 2.1\nName: weatherkit\nVersion: 2.0\n',
      )
      await button(p, '刷新依赖').click()
      await expect(dialog).toContainText('weatherkit · 2.0')
      await p.keyboard.press('Escape')
      await expect(p.locator('.status')).toContainText('.venv')
      await expect(p.getByRole('treeitem', { name: '.venv', exact: true })).toHaveCount(0)
      await menu(p, '运行当前 Python 文件')
      await expect(p.getByRole('log')).toContainText('child in .venv sunny')
      await menu(p, '运行 unittest')
      await expect(p.getByRole('log')).toContainText('OK')
      await complete(p, 'import feather_sample\nfeather_sample.fore', 'forecast')
      await menu(p, 'Python 语言设置')
      renameSync(env, join(dir, 'old'))
      await button(p, '重新扫描').click()
      await expect(dialog.getByRole('alert')).toContainText('环境已变更')
      await expect(dialog.getByRole('status')).toHaveCount(0)
      await expect(path).toHaveValue(bin)
      await expect(button(p, '信任并使用解释器')).toBeDisabled()
      await button(p, '忘记已保存的路径').click()
      await expect(path).not.toHaveValue(bin)
      renameSync(join(dir, 'old'), env)
      await path.fill(env)
      await button(p, '信任并使用解释器').click()
      await expect(dialog.getByRole('status')).toContainText(bin)
      const cfg = join(env, 'pyvenv.cfg')
      writeFileSync(cfg, readFileSync(cfg, 'utf8') + '\n')
      await expect(
        native.request('python_action', {
          request: { kind: 'run', action: 'file', path: 'main.py', args: '', env: '', cwd: '' },
        }),
      ).rejects.toThrow(/changed/)
      await p.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(dialog.getByRole('status')).toHaveCount(0)
      await expect(button(p, '信任并使用解释器')).toBeEnabled()
    } finally {
      await p.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('Ruff restoring the last snapshot must still detect external changes', async ({ page: p }) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'feather-ruff-')))
    const file = join(dir, 'main.py')
    const initial = '\ufeffvalue = 0\r\n'
    const saved = '\ufeffvalue = 3\r\nprint(value)\r\n'
    const input = 'value=  3\nprint( value )'
    try {
      put(file, initial)
      await connectDesktop(p, dir)
      await p.addInitScript(() =>
        localStorage.setItem('feather.prefs', JSON.stringify({ autoSave: false })),
      )
      await p.goto('/')
      await button(p, 'Python 解释器').click()
      await p.getByRole('switch', { name: '保存时使用 Ruff 格式化' }).click()
      await p.keyboard.press('Escape')
      await replace(p, input)
      await p.keyboard.press(mod + '+s')
      await expect(p.locator('.save-status')).toContainText('已保存')
      expect(readFileSync(file, 'utf8')).toBe(saved)
      await editor(p).focus()
      await p.keyboard.press(mod + '+z')
      expect(await code(p).allTextContents()).toEqual(input.split('\n'))
      writeFileSync(file, 'external change')
      await p.keyboard.press(mod + '+s')
      await expect(p.locator('.save-status .error')).toBeVisible()
      expect(readFileSync(file, 'utf8')).toBe('external change')
      expect(await code(p).allTextContents()).toEqual(input.split('\n'))
      writeFileSync(file, saved)
      await p.locator('.save-status .error').click()
      await expect(p.locator('.save-status')).toContainText('已保存')
      expect(readFileSync(file, 'utf8')).toBe(saved)
    } finally {
      await p.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('a broken virtual environment never falls back to the system interpreter', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'feather 环境 # ')))
    const native = nativeSession(dir)
    const py = process.env.FEATHER_PYTHON ?? 'python3'
    const activate = (interpreter: string) =>
      native.request<{ prefix: string; venv: boolean }>('python_action', {
        request: { kind: 'activate', interpreter },
      })
    try {
      for (const name of ['.venv', 'venv', 'env']) {
        const env = join(dir, name)
        execFileSync(py, ['-m', 'venv', '--without-pip', env])
        const marker = join(env, 'pyvenv.cfg')
        const original = readFileSync(marker, 'utf8')
        await expect(activate(env)).resolves.toMatchObject({ prefix: env, venv: true })
        writeFileSync(marker, 'invalid configuration\n')
        await expect(activate(env)).rejects.toThrow(/pyvenv\.cfg/)
        rmSync(marker)
        const scan = await native.request<{
          active: string | null
          missing: boolean
          candidates: { path: string }[]
        }>('python_action', { request: { kind: 'probe', preferred: env } })
        expect(scan.active).toBeNull()
        expect(scan.missing).toBe(true)
        expect(scan.candidates.some((c) => c.path.startsWith(env + sep))).toBe(false)
        await expect(activate(env)).rejects.toThrow(/pyvenv\.cfg/)
        writeFileSync(marker, original)
        await expect(activate(env)).resolves.toMatchObject({ prefix: env, venv: true })
      }
    } finally {
      native.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('project environments isolate launches from the parent shell and keep package installs local', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'feather-parent-')))
    const active = join(dir, 'backend', '.venv')
    const parent = join(dir, 'other')
    const scripts = process.platform === 'win32' ? 'Scripts' : 'bin'
    const py = process.env.FEATHER_PYTHON ?? 'python3'
    const native = nativeSession(dir, undefined, {
      ...process.env,
      VIRTUAL_ENV: parent,
      CONDA_PREFIX: parent,
      PYTHONPATH: parent,
      PATH: join(parent, scripts) + delimiter + (process.env.PATH ?? ''),
    })
    try {
      execFileSync(py, ['-m', 'venv', '--without-pip', active])
      put(join(dir, 'backend/pyproject.toml'), '[project]\nname="backend"\n')
      put(join(dir, 'requirements.txt'), '--no-index\n')
      put(
        join(dir, 'main.py'),
        `import os, sys
from pathlib import Path
assert Path(sys.prefix) == Path(__file__).parent / 'backend' / '.venv'
assert os.environ['VIRTUAL_ENV'] == sys.prefix
assert 'CONDA_PREFIX' not in os.environ and 'PYTHONPATH' not in os.environ
assert not any('other' in Path(p).parts for p in os.environ['PATH'].split(os.pathsep))
print("isolated")
`,
      )
      const request = <T>(kind: string, options: object = {}) =>
        native.request<T>('python_action', { request: { kind, ...options } })
      const scan = await request<{ candidates: { path: string }[] }>('probe', { folders: ['backend'] })
      expect(scan.candidates[0].path).toBe(
        join(active, scripts, process.platform === 'win32' ? 'python.exe' : 'python'),
      )
      await request('activate', { interpreter: active })
      await expect(request('install')).rejects.toThrow(/local .venv/)
      await expect(request('bootstrapPip')).rejects.toThrow(/local .venv/)
      const launch = () =>
        request<{ status: string; log: string[] }>('run', {
          action: 'file',
          path: 'main.py',
          args: '',
          cwd: '',
          env: '',
        })
      expect(await launch()).toMatchObject({ status: 'success', log: ['isolated'] })
      await request('close')
      await expect(launch()).rejects.toThrow(/trust/)
    } finally {
      native.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('remember a nondefault venv, require new trust and guard dirty requirements', async ({
    page: p,
  }) => {
    test.setTimeout(60000)
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'feather-choice-')))
    const py = process.env.FEATHER_PYTHON ?? 'python3'
    const manifest = join(dir, 'requirements.txt')
    const original = '--no-index\nfeather-nonexistent-local-dependency==1\n'
    try {
      for (const name of ['.venv', 'venv']) {
        execFileSync(py, ['-m', 'venv', ...(name === 'venv' ? ['--without-pip'] : []), join(dir, name)])
      }
      const bin = process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
      const other = join(dir, 'venv', bin)
      put(join(dir, 'main.py'), 'print("test")')
      put(manifest, original)
      await connectDesktop(p, dir)
      await p.addInitScript(() =>
        localStorage.setItem('feather.prefs', JSON.stringify({ autoSave: false })),
      )
      await p.goto('/')
      const dialog = p.getByRole('dialog')
      const select = p.getByLabel('已发现的解释器')
      await button(p, 'Python 解释器').click()
      await select.selectOption(other)
      await button(p, '信任并使用解释器').click()
      await expect(dialog.getByRole('status')).toContainText(other)
      await p.keyboard.press('Escape')
      await p.reload()
      await button(p, 'Python 解释器').click()
      await expect(select).toHaveValue(other)
      await expect(dialog.getByRole('status')).toHaveCount(0)
      await button(p, '信任并使用 .venv').click()
      await expect(dialog.getByRole('status')).toContainText(join(dir, '.venv', bin))
      const install = button(p, '将 requirements.txt 安装到 .venv')
      await install.click()
      await expect(dialog.getByRole('alert')).toContainText('安装依赖失败')
      await p.keyboard.press('Escape')
      await p.getByRole('treeitem', { name: 'requirements.txt', exact: true }).click()
      await replace(p, '--no-index\n# unsaved')
      await tab(p, 'main.py').click()
      await menu(p, 'Python 语言设置')
      await install.click()
      await expect(dialog.getByRole('alert')).toContainText('安装依赖前请先保存')
      expect(readFileSync(manifest, 'utf8')).toBe(original)
      await button(p, '断开解释器').click()
      await expect(dialog.getByRole('status')).toHaveCount(0)
      expect(existsSync(join(dir, '.venv', 'pyvenv.cfg'))).toBe(true)
    } finally {
      await p.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('venv, installed dependencies, source navigation, run configuration, traceback and tests', async ({
    page: p,
  }) => {
    test.setTimeout(60000)
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'feather-python-')))
    const file = join(dir, 'main.py')
    try {
      const py = process.env.FEATHER_PYTHON ?? 'python3'
      execFileSync(py, ['-m', 'venv', '--without-pip', join(dir, '.venv')])
      const bin = join(dir, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
      const site = execFileSync(bin, ['-c', 'import sysconfig;print(sysconfig.get_path("purelib"))'], {
        encoding: 'utf8',
      }).trim()
      put(
        join(site, 'weatherkit/__init__.py'),
        'class Station:\n    def reading(self) -> float:\n        return 1.0\n',
      )
      put(
        join(site, 'weatherkit-1.0.dist-info/METADATA'),
        'Metadata-Version: 2.1\nName: weatherkit\nVersion: 1.0\n',
      )
      put(join(dir, 'pyproject.toml'), '[project]\nname="demo"\nversion="1.0"\n')
      put(join(dir, 'requirements.txt'), 'weatherkit==1.0\n')
      put(
        join(dir, 'test_demo.py'),
        'import unittest\nclass TestDemo(unittest.TestCase):\n    def test_real(self): self.assertEqual(2+2,4)\n',
      )
      put(join(dir, 'sub/empty.txt'), '')
      put(file, 'from weatherkit import Station\n\nStation().reading()\n')
      await connectDesktop(p, dir)
      await p.addInitScript(() =>
        localStorage.setItem('feather.prefs', JSON.stringify({ autoSave: false })),
      )
      await p.goto('/')
      await button(p, 'Python 解释器').click()
      await expect(p.getByLabel('已发现的解释器')).toHaveValue(bin)
      await expect(p.getByRole('dialog')).toContainText('pyproject.toml')
      await expect(p.getByRole('dialog')).toContainText('requirements.txt')
      await expect(p.getByRole('dialog')).toContainText('weatherkit==1.0')
      await button(p, '信任并使用解释器').click()
      await p.locator('summary').first().click()
      await expect(p.getByRole('dialog')).toContainText('weatherkit · 1.0')
      await expect(button(p, '将 requirements.txt 安装到 .venv')).toHaveCount(0)
      await button(p, '在 .venv 中启用 pip').click()
      await expect(button(p, '将 requirements.txt 安装到 .venv')).toBeEnabled({ timeout: 30000 })
      await expect(p.getByRole('dialog')).toContainText('pip · ')
      await p.keyboard.press('Escape')
      await expect(check(p)).toHaveAttribute('data-check', 'ready')
      const libraries = p.getByRole('treeitem', { name: '外部库' })
      await libraries.click()
      await p
        .getByRole('treeitem', { name: /Python .*site-packages/ })
        .first()
        .click()
      await p.getByRole('treeitem', { name: 'weatherkit', exact: true }).click()
      await expect(p.getByRole('treeitem', { name: '__init__.py', exact: true })).toBeVisible()
      await libraries.click()
      await editor(p)
        .getByText('reading', { exact: true })
        .click({ modifiers: [mod] })
      await expect(tab(p, '__init__.py')).toHaveAttribute('aria-selected', 'true')
      await expect(editor(p)).toHaveAttribute('aria-readonly', 'true')
      await tab(p, 'main.py').click()
      await complete(p, 'from weatherkit import Station\nStation().rea', 'reading')
      await replace(p, 'from statistics import mean\nprint(mean([1]))')
      await editor(p)
        .getByText('mean', { exact: true })
        .last()
        .click({ modifiers: [mod] })
      await expect(tab(p, 'statistics.py')).toHaveAttribute('aria-selected', 'true')
      await tab(p, 'main.py').click()
      await replace(
        p,
        'import os, sys\nprint(sys.argv[1], os.getenv("CITY"), os.path.basename(os.getcwd()))\nraise ValueError("oops")',
      )
      await p.keyboard.press(mod + '+s')
      await expect(p.locator('.save-status')).toContainText('已保存')
      await menu(p, 'Python 语言设置')
      await p.getByLabel('程序参数').fill('"two words"')
      await p.getByLabel('本次会话的环境变量').fill('CITY=Tokyo')
      await p.getByLabel('工作目录').fill('sub')
      await p.keyboard.press('Escape')
      await menu(p, '运行当前 Python 文件')
      await expect(p.getByRole('log')).toContainText('two words Tokyo sub')
      await expect(p.getByRole('log')).toContainText('ValueError: oops')
      await p.getByRole('log').getByRole('button').first().click()
      await expect(p.locator('.status')).toContainText('行 3')
      await menu(p, 'Python 语言设置')
      await p.getByLabel('程序参数').clear()
      await p.getByLabel('工作目录').clear()
      await p.keyboard.press('Escape')
      await menu(p, '运行 unittest')
      await expect(p.getByRole('log')).toContainText('Ran 1 test')
      await expect(p.getByRole('log')).toContainText('OK')
      await replace(p, 'import time\nprint("running...")\ntime.sleep(30)')
      await p.keyboard.press(mod + '+s')
      await expect(p.locator('.save-status')).toContainText('已保存')
      await menu(p, '运行当前 Python 文件')
      await expect(p.getByRole('log')).toContainText('running...')
      await p.locator('.results').getByRole('button', { name: '停止' }).click()
      await expect(p.locator('.results').getByRole('status')).toContainText('已取消')
      if (process.env.FEATHER_PYTEST) {
        await menu(p, 'Python 语言设置')
        await p.getByLabel('Python 可执行文件绝对路径').fill(process.env.FEATHER_PYTEST)
        await button(p, '信任并使用解释器').click()
        await expect(p.getByRole('dialog').getByRole('status')).toContainText(process.env.FEATHER_PYTEST)
        await p.keyboard.press('Escape')
        await menu(p, '运行 pytest')
        await expect(p.getByRole('log')).toContainText('1 passed')
        await replace(p, 'import weatherkit')
        await check(p).click()
        await expect(p.locator('.results')).toContainText('could not be resolved')
        await check(p).click()
        await complete(p, 'from packaging.version import Version\nVersion("1.2").maj', 'major')
      }
      await menu(p, 'Python 语言设置')
      await p.getByRole('switch', { name: '保存时使用 Ruff 格式化' }).click()
      await p.keyboard.press('Escape')
      await replace(p, 'x  = 3')
      writeFileSync(file, 'external change')
      await p.keyboard.press(mod + '+s')
      await expect(p.locator('.save-status .error')).toBeVisible()
      expect(readFileSync(file, 'utf8')).toBe('external change')
      await expect(editor(p)).toContainText('x = 3')
    } finally {
      await p.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

test('project analysis paths, formatter settings and unsaved dependency diagnostics', async ({
  page: p,
}) => {
  await example(p, {
    'pyproject.toml': '[tool.pyright]\nextraPaths = ["lib"]\n[tool.ruff.format]\nquote-style = "single"',
    'lib/metrics.py': 'def count() -> str:\n    return "2"\n',
  })
  await replace(p, 'from metrics import count\n\nitems: int = count()')
  await check(p).click()
  await expect(p.locator('.results')).toContainText('not assignable')
  await code(p)
    .last()
    .getByText('count', { exact: true })
    .click({ modifiers: [mod] })
  await expect(editor(p)).toContainText('def count')
  await replace(p, 'def count() -> int:\n    return 2')
  await tab(p, 'analyze.py').click()
  await expect(check(p)).toHaveAttribute('data-check', 'ready')
  await expect(p.locator('.results')).toContainText('当前文件没有已知问题')
  await tab(p, 'metrics.py').click()
  await replace(p, 'def count() -> str:\n    return "2"')
  await tab(p, 'analyze.py').click()
  await expect(p.locator('.results')).toContainText('not assignable')
  await replace(p, 'message= "abc"')
  await menu(p, '格式化代码')
  await expect(editor(p)).toContainText("message = 'abc'")
})

test('project Python indent is independent of per-language and global settings', async ({ page: p }) => {
  await example(p)
  await button(p, '编辑器设置').click()
  await button(p, '语言插件').click()
  await p.getByLabel('TypeScript · 缩进宽度', { exact: true }).selectOption('8')
  await p.keyboard.press('Escape')
  await expect(p.locator('.status')).toContainText('空格 4')
  await button(p, 'Python 解释器').click()
  await p.getByLabel('缩进宽度', { exact: true }).selectOption('2')
  await p.keyboard.press('Escape')
  await replace(p, 'if True:')
  await p.keyboard.press('Enter')
  await p.keyboard.type('pass')
  expect(await code(p).last().textContent()).toBe('  pass')
  await p.reload()
  await expect(p.locator('.status')).toContainText('空格 8')
  await tab(p, 'analyze.py').click()
  await expect(p.locator('.status')).toContainText('空格 2')
})

test('Ruff never overwrites a newer edit or invalid source', async ({ page: p }) => {
  await example(p)
  await replace(p, 'n= 1')
  await editor(p).evaluate((el, mac) => {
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
    document.execCommand('insertText', false, '  # latest')
  }, mod === 'Meta')
  await expect(p.locator('.toast')).toContainText('内容已变化')
  await expect(editor(p)).toHaveText('n= 1  # latest')
  await replace(p, 'def broken(')
  await menu(p, '格式化代码')
  await expect(p.locator('.toast')).toContainText('格式化失败')
  await expect(editor(p)).toHaveText('def broken(')
})
