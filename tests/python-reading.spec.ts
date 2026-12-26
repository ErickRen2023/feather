import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { buildBridge } from './desktop'
import { sample, at, destination, editor } from './reading-ui'
import { put } from './mavenFixture'
test.beforeAll(buildBridge)
async function activate(p: Page, bin?: string) {
  await p.getByRole('button', { name: 'Python 解释器', exact: true }).click()
  if (bin) await p.getByLabel('Python 可执行文件绝对路径').fill(bin)
  else await expect(p.getByLabel('已发现的解释器')).toHaveValue(/\.venv/)
  await p.getByRole('button', { name: '信任并使用解释器', exact: true }).click()
  await expect(p.getByRole('dialog').getByRole('status')).toContainText('Python', { timeout: 20000 })
  await p.keyboard.press('Escape')
}
test('two selected venvs keep editable namespaces, transitive packages and stub implementations separate', async ({
  page: p,
}) => {
  test.setTimeout(60000)
  const main = 'from fixture import report\nreport()\n'
  const { root } = await sample(
    p,
    {
      'main.py': main,
      'pyproject.toml': '[project]\nname="one"',
      'backend/Pipfile': '[packages]\nfixture="*"',
      'backend/child.py': main,
    },
    (root) => {
      for (const [module, version] of [
        ['', '1'],
        ['backend', '2'],
      ]) {
        const venv = join(root, module, '.venv')
        execFileSync(process.env.FEATHER_PYTHON ?? 'python3', ['-m', 'venv', '--without-pip', venv])
        const bin = join(venv, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
        const site = execFileSync(
          bin,
          ['-I', '-c', 'import sysconfig;print(sysconfig.get_path("purelib"))'],
          { encoding: 'utf8' },
        ).trim()
        put(join(site, 'fixture/__init__.pyi'), 'def report() -> int: ...')
        put(
          join(site, 'fixture/__init__.py'),
          'from climate.service import read_sensor\n\ndef report():\n    return read_sensor()',
        )
        put(join(site, 'climate/other.py'), 'def read_sensor(): return 0')
        const editable = join(root, '..', 'editable' + version)
        put(join(site, 'climate.pth'), editable + '\n')
        put(join(editable, 'climate/service.py'), '# editable\ndef read_sensor(): return ' + version)
        expect(
          execFileSync(bin, ['-I', '-c', 'from fixture import report; print(report())'], {
            encoding: 'utf8',
          }).trim(),
        ).toBe(version)
      }
    },
  )
  expect(root).toContain('#')
  for (const version of ['1', '2']) {
    if (version === '2') {
      await p.getByRole('treeitem', { name: 'backend', exact: true }).click()
      await p.getByRole('treeitem', { name: 'child.py', exact: true }).click()
    }
    await activate(p)
    await at(p, 'report')
    const base = 'Python/' + (version === '2' ? 'env/backend/' : '') + 'site/'
    await destination(p, base + 'fixture/__init__.py', 'def report():', 'report', 3)
    await at(p, 'read_sensor', 'click')
    await destination(
      p,
      base + 'climate/service.py',
      'def read_sensor(): return ' + version,
      'read_sensor',
      2,
    )
    await expect(editor(p)).toHaveAttribute('aria-readonly', 'true')
  }
  await p.getByRole('tab', { name: 'main.py', exact: true }).click()
  const tree = p.locator('.tree[role=tree]')
  await tree.getByRole('treeitem', { name: '外部库' }).click()
  const libraries = tree.locator('.java-branch').first()
  await libraries.getByRole('treeitem', { name: 'demo', exact: true }).click()
  await libraries.getByRole('treeitem', { name: 'backend', exact: true }).click()
  await expect(libraries.getByRole('treeitem', { name: /Python .*stdlib/ })).toHaveCount(2)
  await tree.getByRole('treeitem', { name: '外部库' }).click()
  await at(p, 'report')
  await destination(p, 'Python/site/fixture/__init__.py', 'def report():', 'report', 3)
  await at(p, 'read_sensor')
  await destination(p, 'Python/site/climate/service.py', 'def read_sensor(): return 1', 'read_sensor', 2)
})
test('httpx HTTPTransport follows the installed httpcore implementation without importing it in the project', async ({
  page: p,
}) => {
  test.skip(!process.env.FEATHER_HTTPX_IT || !process.env.FEATHER_PYTEST)
  test.setTimeout(50000)
  await sample(p, {
    'main.py': 'from httpx import HTTPTransport\ntransport = HTTPTransport()',
    'requirements.txt': 'httpx==0.28.1',
  })
  await activate(p, process.env.FEATHER_PYTEST)
  await at(p, 'HTTPTransport')
  await destination(
    p,
    'Python/site/httpx/_transports/default.py',
    'class HTTPTransport(BaseTransport):',
    'HTTPTransport',
    135,
  )
  await at(p, 'ConnectionPool')
  await destination(
    p,
    'Python/site/httpcore/_sync/connection_pool.py',
    'class ConnectionPool(RequestInterface):',
    'ConnectionPool',
    43,
  )
})
