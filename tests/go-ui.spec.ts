import { expect, test, type Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildBridge, connectDesktop } from './desktop'
import { goEvidence } from './go-evidence'
import { pom, put } from './mavenFixture'

test.beforeAll(buildBridge)

async function project(page: Page, files: Record<string, string>, confirmGo?: () => Promise<boolean>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'feather-go-ui-')))
  const root = join(dir, 'project')
  const path = (name: string) => join(root, name)
  const write = (name: string, value: string) => put(path(name), value)
  for (const [name, value] of Object.entries(files)) write(name, value)
  await connectDesktop(page, root, false, join(dir, 'config'), confirmGo)
  await page.goto('/')
  return {
    path,
    write,
    async close() {
      await page.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

const goMod = 'module example.test/app\n\ngo 1.22\n'

test('external libraries discover nested projects before trust and skip bundled examples', async ({
  page,
}) => {
  const p = await project(page, {
    'README.md': '# Mixed workspace',
    Makefile: 'all:\n\ttrue\n',
    'services/api/go.mod': goMod,
    'services/api/cmd/main.go': 'package main\nfunc main() {}\n',
    'apps/web/package.json': '{"name":"web"}',
    // Beyond the initial source index. Expanding the group should resolve
    // the module without having to open a source tab first.
    'apps/web/src/main.ts': 'import { label } from "weather"\nlabel()\n//' + ' '.repeat(350001),
    'apps/web/node_modules/weather/package.json': '{"version":"1.2.0","types":"index.d.ts"}',
    'apps/web/node_modules/weather/index.d.ts': 'export function label(): string',
    '.tools/runtime/protobuf/examples/AddPerson.java': 'class AddPerson {}',
    '.tools/runtime/protobuf/examples/go/go.mod': 'module bundled',
    'services/api/vendor/thirdparty/pom.xml': pom('library'),
    'services/api/vendor/thirdparty/README.java': 'class Sample {}',
  })
  try {
    const tree = page.locator('.tree[role=tree]')
    const item = (name: string) => tree.getByRole('treeitem', { name, exact: true })
    await item('外部库').click()
    await expect(tree.locator('.java-branch .java-heading span.truncate')).toHaveText([
      '外部库',
      'Go',
      'JavaScript / TypeScript',
    ])
    await expect(tree.locator('.branch-note')).toHaveText(['services/api', 'apps/web'])
    await expect(item('.tools')).toBeVisible()
    await expect(page.locator('.maven-rail')).toHaveCount(0)
    await item('Go').click()
    await item('打开 Go 面板').click()
    await expect(page.locator('aside.go')).toContainText('信任并导入 Go 工程')
    await expect(tree).not.toContainText('Go SDK')
    await item('JavaScript / TypeScript').click()
    await item('weather 1.2.0').click()
    await item('index.d.ts').click()
    await expect(page.locator('.current .cm-content')).toContainText('export function label')
    await expect(page.locator('.current .cm-content')).toHaveAttribute('contenteditable', 'false')
    p.write('services/api/client/pom.xml', pom('client'))
    await page.getByRole('button', { name: '刷新项目', exact: true }).click()
    await expect(item('Java')).toBeVisible()
    rmSync(p.path('services/api/client'), { recursive: true })
    await page.getByRole('button', { name: '刷新项目', exact: true }).click()
    await expect(item('Java')).toHaveCount(0)
    await expect(item('Go')).toBeVisible()
  } finally {
    await p.close()
  }
})

test('the first and last Go file control the right rail independently of Maven', async ({ page }) => {
  test.setTimeout(55000)
  const p = await project(page, { 'main.ts': 'export const ready = true\n' })
  try {
    const go = page.locator('.go-rail button[aria-label="Go"]')
    const maven = page.locator('.maven-rail button[aria-label="Maven"]')
    const active = page.getByRole('tab', { selected: true })
    await expect(active).toContainText('main.ts')
    await expect(go).toHaveCount(0)
    await expect(maven).toHaveCount(0)
    await goEvidence(page, 'U01-typescript')
    p.write('go.mod', goMod)
    p.write('main.go', 'package main\nfunc main(){}\n')
    await expect(go).toBeVisible({ timeout: 15000 })
    await expect(maven).toHaveCount(0)
    await go.click()
    await expect(page.locator('aside.go')).toContainText('信任并导入 Go 工程')
    await expect(page.locator('aside.go .goal')).toHaveCount(0)
    p.write('pom.xml', pom('mixed'))
    await expect(maven).toBeVisible({ timeout: 15000 })
    await expect(page.locator('.tools-rail')).toHaveCount(1)
    await maven.click()
    await expect(page.locator('aside.go')).toHaveCount(0)
    await expect(page.locator('aside.maven')).toBeVisible()
    await go.click()
    await expect(page.locator('aside.maven')).toHaveCount(0)
    await expect(page.locator('aside.go')).toBeVisible()
    await go.click()
    await expect(page.locator('aside.go')).toHaveCount(0)
    rmSync(p.path('go.mod'))
    rmSync(p.path('main.go'))
    await expect(go).toHaveCount(0, { timeout: 15000 })
    await expect(maven).toBeVisible()
    await expect(active).toContainText('main.ts')
    await page.locator('.tree-row[title="main.ts"]').click({ button: 'right' })
    await expect(page.locator('.menu-item').filter({ hasText: /^Go / })).toHaveCount(0)
  } finally {
    await p.close()
  }
})

test.describe('real Go tools', () => {
  test.skip(spawnSync('go', ['version']).status !== 0, 'Go SDK is required')
  test.setTimeout(180000)

  async function trust(page: Page) {
    const panel = page.locator('aside.go')
    await page.locator('.go-rail button[aria-label="Go"]').click()
    await panel.getByRole('button', { name: '信任并导入 Go 工程' }).click()
    await expect(panel.getByLabel('目标模块')).toBeVisible({ timeout: 90000 })
    await expect(panel.getByRole('status')).toContainText('成功', { timeout: 90000 })
    return panel
  }

  test('Java and Go share one tree and a workspace selects the real SDK and replacement sources', async ({
    page,
  }) => {
    const p = await project(page, {
      'pom.xml': pom('mixed'),
      'Main.java': 'public class Main {}\n',
      'go.work': 'go 1.22\nuse (\n .\n ./other\n)\n',
      'go.mod':
        goMod + '\nrequire example.test/helper v0.0.0\nreplace example.test/helper => ../helper\n',
      'main.go': 'package main\nimport "example.test/helper"\nfunc main(){ println(helper.Label) }\n',
      '../helper/go.mod': 'module example.test/helper\ngo 1.22\n',
      '../helper/helper.go': 'package helper\nconst Label = "local dependency"\n',
      'other/go.mod': 'module example.test/other\ngo 1.22\n',
      'other/value.go': 'package other\nconst Value = 1\n',
      '.tools/runtime/examples/go/go.mod': 'module bundled\ngo 1.22\n',
    })
    try {
      const panel = await trust(page)
      const module = panel.getByLabel('目标模块')
      await expect(module.locator('option')).toHaveCount(2)
      await module.selectOption('other')
      await expect(panel.getByRole('treeitem', { name: 'Go Run' })).toBeDisabled()
      await module.selectOption('')
      await expect(panel.getByRole('treeitem', { name: 'Go Run' })).toBeEnabled()
      await panel.getByRole('treeitem', { name: '工作区' }).click()
      await expect(panel).toContainText('go.work')
      await expect(panel).toContainText('use ' + p.path('other'))
      await panel.getByRole('treeitem', { name: 'Go Work Sync' }).dblclick()
      await expect(panel.getByRole('log')).toContainText('work sync')
      await expect(panel.getByRole('status')).toContainText('成功')
      const node = (name: string | RegExp) =>
        page.getByRole('treeitem', { name, exact: typeof name === 'string' })
      await expect(node('外部库')).toHaveCount(1)
      await node('外部库').click()
      await node('Java').click()
      if (spawnSync('javac', ['-version']).status === 0)
        await expect(node(/^JDK /)).toBeVisible({ timeout: 30000 })
      await node('Go').click()
      await node('example.test/app').click()
      await node('Go Modules').click()
      const dependency = node(/^example\.test\/helper@v0\.0\.0/)
      expect(await dependency.getAttribute('title')).toContain(p.path('../helper'))
      await dependency.click()
      await node('helper.go').click()
      const code = page.locator('.current .cm-content')
      await expect(code).toContainText('local dependency')
      await goEvidence(page, 'U02-replace')
      await expect(code).toHaveAttribute('contenteditable', 'false')
      await node(/^Go SDK go1\./).click()
      await node('fmt').click()
      await node('print.go').click()
      await expect(code).toContainText('package fmt')
      await expect(code).toHaveAttribute('contenteditable', 'false')
      await expect(module).toHaveValue('')
      await page.locator('.tree-row[title="go.mod"]').click({ button: 'right' })
      await expect(page.getByRole('button', { name: 'Go Mod Tidy', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Go Fmt 文件' })).toHaveCount(0)
      await page.keyboard.press('Escape')
      await page.locator('.tree-row[title="main.go"]').click({ button: 'right' })
      await expect(page.getByRole('button', { name: 'Go Vet 包' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Go Generate 文件' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Go Mod Tidy' })).toHaveCount(0)
      await page.keyboard.press('Escape')
      await page.locator('.tree-row[title="main.go"]').click()
      await code.click({ button: 'right' })
      await expect(page.getByRole('button', { name: 'Goimports 文件' })).toBeVisible()
      await page.keyboard.press('Escape')
      await panel.getByRole('button', { name: 'Go 语言设置' }).click()
      const dialog = page.locator('.go-settings')
      await expect(dialog.getByLabel('Go SDK', { exact: true }).locator('option')).toContainText([
        /go1\./,
      ])
      await expect(dialog.getByLabel('GOOS', { exact: true }).locator('option')).toContainText([
        'linux',
        'windows',
      ])
      await expect(dialog.getByRole('switch')).toHaveCount(3)
      for (const item of await dialog.getByRole('switch').all()) await expect(item).toBeChecked()
      await dialog.getByLabel('GOWORK').fill('off')
      await dialog.getByLabel('GOPROXY').fill('off')
      await dialog.getByLabel('GOPRIVATE').fill('example.test/*')
      await dialog.getByRole('switch', { name: '整理导入' }).click()
      await dialog.getByRole('button', { name: '应用 Go 设置' }).click()
      await expect(dialog).toContainText('已保存', { timeout: 60000 })
      await page.keyboard.press('Escape')
      await expect(panel.getByRole('treeitem', { name: '工作区' })).toHaveCount(0)
      await panel.getByRole('treeitem', { name: '环境变量' }).click()
      await panel.getByRole('treeitem', { name: 'Go Version' }).dblclick()
      await expect(panel.getByRole('log')).toContainText('go version go1.')
      await panel.getByRole('treeitem', { name: 'Go Env' }).dblclick()
      await expect(panel.getByRole('log')).toContainText('example.test/*')
      await expect(panel.getByRole('log')).toContainText('"GOPROXY": "off"')
      await panel.getByRole('button', { name: 'Go 语言设置' }).click()
      await expect(dialog.getByRole('switch', { name: '整理导入' })).not.toBeChecked()
      await expect(dialog.getByLabel('GOWORK')).toHaveValue('off')
    } finally {
      await p.close()
    }
  })

  test('module commands respect nested roots and refresh the vendored source tree', async ({ page }) => {
    const manifest =
      goMod +
      `
require (
  example.test/used v0.0.0
  example.test/unused v0.0.0
)
replace example.test/used => ../used
replace example.test/unused => ../unused
`
    const inner = 'package inner\nconst    Name="inner"\n'
    const nested = 'package other\nconst    Name="other"\n'
    const p = await project(page, {
      'go.mod': manifest,
      'main.go': 'package main\nimport "example.test/used"\nfunc main(){println(used.Value)}\n',
      'inner/value.go': inner,
      'other/go.mod': 'module example.test/other\ngo 1.22\n',
      'other/value.go': nested,
      '../used/go.mod': 'module example.test/used\ngo 1.22\n',
      '../used/used.go': 'package used\nconst Value = 100\n',
      '../unused/go.mod': 'module example.test/unused\ngo 1.22\n',
      '../unused/unused.go': 'package unused\n',
    })
    try {
      const panel = await trust(page)
      const log = panel.getByRole('log')
      const item = (name: string) => panel.getByRole('treeitem', { name, exact: true })
      const succeeded = async (command: string) => {
        await expect(log).toContainText(command, { timeout: 30000 })
        await expect(panel.getByRole('status')).toContainText('成功', { timeout: 30000 })
      }
      const read = (name: string) => readFileSync(p.path(name), 'utf8')
      await page.locator('.tree-row[title="main.go"]').click()
      await page.locator('.root-row').click({ button: 'right' })
      await page.getByRole('button', { name: 'Go Fmt 包', exact: true }).click()
      await succeeded('go fmt .')
      expect(read('main.go')).toContain('func main() { println(used.Value) }')
      expect(read('inner/value.go')).toBe(inner)
      await item('格式化').click()
      await item('Go Fmt 模块').dblclick()
      await expect.poll(() => read('inner/value.go')).toContain('const Name = "inner"')
      await succeeded('go fmt ./...')
      expect(read('other/value.go')).toBe(nested)
      await item('检查').click()
      await item('Go Vet 模块').dblclick()
      await succeeded('vet ./...')
      expect(read('go.mod')).toBe(manifest)
      expect(existsSync(p.path('vendor'))).toBeFalsy()
      await page.locator('.tree-row[title="go.mod"]').click({ button: 'right' })
      await page.getByRole('button', { name: 'Go Mod Tidy', exact: true }).click()
      await succeeded('mod tidy')
      expect(read('go.mod')).not.toContain('example.test/unused v0.0.0')
      for (const action of ['Download', 'Verify', 'Vendor']) {
        await item('Go Mod ' + action).dblclick()
        await succeeded('mod ' + action.toLowerCase())
      }
      expect(read('vendor/modules.txt')).toContain('example.test/used')
      await page.getByRole('treeitem', { name: '外部库' }).click()
      await page.getByRole('treeitem', { name: 'example.test/app', exact: true }).click()
      await page.getByRole('treeitem', { name: 'Go Modules' }).click()
      const source = page.getByRole('treeitem', { name: /example\.test\/used.*vendor/ })
      await source.click()
      expect(await source.getAttribute('title')).toContain(p.path('vendor/example.test/used'))
      await page.getByRole('treeitem', { name: 'used.go', exact: true }).click()
      await expect(page.locator('.current .cm-content')).toHaveAttribute('contenteditable', 'false')
      await expect(item('Go Fmt 文件')).toBeDisabled()
    } finally {
      await p.close()
    }
  })

  test('Run, Stop, Rerun, Build, Generate, custom command and Vet use the target package', async ({
    page,
  }) => {
    const p = await project(page, {
      'go.mod': goMod,
      'main.go': `package main
import ("fmt";"os")
//go:generate go run ./cmd/gen
func main(){fmt.Println(greeting, os.Getenv("REGION"), os.Args[1:])}
`,
      'sibling.go': 'package main\nconst greeting="Feather"\n',
      'cmd/worker/main.go':
        'package main\nimport ("fmt";"time")\nfunc main(){fmt.Println("worker ready"); time.Sleep(time.Minute)}\n',
      'cmd/gen/main.go': `package main
import "os"
func main(){if err:=os.WriteFile("generated.go", []byte("package main\\nconst Generated = 42\\n"), 0644); err!=nil{panic(err)}}
`,
      'bad/printf.go': 'package bad\nimport "fmt"\nfunc Print(){fmt.Printf("%d", "wrong")}\n',
    })
    try {
      const panel = await trust(page)
      const item = (name: string) => panel.getByRole('treeitem', { name, exact: true })
      const button = (name: string) => panel.getByRole('button', { name, exact: true })
      const log = panel.getByRole('log')
      const status = panel.getByRole('status')
      const pkg = panel.getByLabel('目标包')
      await page.locator('.tree-row[title="main.go"]').click()
      await expect(pkg).toHaveValue('')
      await expect(pkg.locator('option')).toHaveCount(4)
      await button('运行配置').click()
      const dialog = page.locator('.go-settings')
      await expect(dialog.getByLabel('程序参数')).toBeInViewport()
      await dialog.getByLabel('程序参数').fill('"alpha beta"')
      await dialog.getByLabel('Go 工具参数').fill('-trimpath')
      await dialog.getByLabel('运行环境变量').fill('REGION=west')
      await dialog.getByLabel('构建输出路径').fill('feather-app')
      await dialog.getByRole('button', { name: '应用 Go 设置' }).click()
      await expect(dialog).toContainText('已保存', { timeout: 60000 })
      await page.keyboard.press('Escape')
      await item('Go Run').dblclick()
      await expect(log).toContainText('Feather west [alpha beta]', { timeout: 90000 })
      await expect(status).toContainText('成功')
      await expect(status).toContainText('退出码 0')
      await item('Go Build').click({ button: 'right' })
      await panel.getByRole('menuitem', { name: '运行 Go Build' }).click()
      await expect(log).toContainText('build -trimpath')
      await expect(status).toContainText('成功', { timeout: 45000 })
      expect(existsSync(p.path('feather-app'))).toBeTruthy()
      await pkg.selectOption('cmd/worker')
      await item('Go Run').dblclick()
      await expect(log).toContainText('worker ready', { timeout: 45000 })
      await goEvidence(page, 'U06-worker')
      await button('停止').click()
      await expect(status).toContainText('已取消')
      await button('重新执行').click()
      await expect(status).toContainText('正在运行')
      await expect(log).toContainText('worker ready', { timeout: 45000 })
      await button('停止').click()
      await expect(status).toContainText('已取消')
      await item('代码生成').click()
      await expect(item('Go Generate 文件')).toBeDisabled()
      await pkg.selectOption('')
      expect(existsSync(p.path('generated.go'))).toBeFalsy()
      await item('Go Generate 文件').dblclick()
      await expect(page.locator('.tree-row[title="generated.go"]')).toBeVisible({ timeout: 45000 })
      expect(readFileSync(p.path('generated.go'), 'utf8')).toContain('const Generated = 42')
      for (const scope of ['包', '模块']) {
        await expect(status).toContainText('成功')
        rmSync(p.path('generated.go'))
        await item('Go Generate ' + scope).dblclick()
        await expect.poll(() => existsSync(p.path('generated.go')), { timeout: 30000 }).toBeTruthy()
      }
      await expect(status).toContainText('成功')
      const custom = panel.getByRole('textbox', { name: '执行 Go 命令' })
      await custom.fill('list .')
      await custom.press('Enter')
      await expect(log).toContainText('example.test/app')
      await expect(status).toContainText('成功')
      await pkg.selectOption('bad')
      await expect(item('Go Run')).toBeDisabled()
      await item('检查').click()
      await item('Go Vet 包').dblclick()
      await expect(status).toContainText('失败', { timeout: 45000 })
      await panel.locator('.go-problems button').filter({ hasText: 'bad/printf.go:3:' }).first().click()
      await expect(page.getByRole('tab', { selected: true })).toContainText('printf.go')
      await expect(page.locator('.status')).toContainText('行 3')
      await goEvidence(page, 'U07-vet')
      await item('执行历史').click()
      await expect(panel.getByRole('treeitem', { name: /Go Run · cmd\/worker/ }).first()).toBeVisible()
    } finally {
      await p.close()
    }
  })
})

test('a second click cannot queue another Go trust dialog while confirmation is pending', async ({
  page,
}) => {
  const p = await project(page, { 'go.mod': goMod, 'main.go': 'package main\nfunc main(){}\n' })
  try {
    await page.locator('.go-rail button[aria-label="Go"]').click()
    // Keep the actual request pending for the duration of a double click.
    await page.evaluate(() => {
      type Transport = { invoke: (name: string, data: { request?: { kind?: string } }) => unknown }
      const w = window as unknown as {
        __TAURI_INTERNALS__: Transport
        requests: number
        resume: () => void
      }
      const invoke = w.__TAURI_INTERNALS__.invoke
      w.requests = 0
      const pending = new Promise<void>((resolve) => (w.resume = resolve))
      w.__TAURI_INTERNALS__.invoke = async (name, data) => {
        if (name === 'go_action' && data.request?.kind === 'trust') {
          w.requests++
          await pending
        }
        return invoke(name, data)
      }
    })
    const trust = page.locator('aside.go .trust-maven')
    await trust.dblclick()
    const requests = await page.evaluate(() => {
      const w = window as unknown as { requests: number; resume: () => void }
      w.resume()
      return w.requests
    })
    expect(requests).toBe(1)
    await expect(trust).toHaveCount(0)
  } finally {
    await p.close()
  }
})

test.describe('Go workflow across workspace changes', () => {
  test.skip(process.env.FEATHER_GO_IT !== '1', 'Set FEATHER_GO_IT=1 with a Go SDK installed')
  test.setTimeout(150000)

  test('external go.work creation, edits and deletion update use paths without a manual reload', async ({
    page,
  }) => {
    const p = await project(page, {
      'go.mod': goMod,
      'main.go': 'package main\nfunc main(){}\n',
      'other/go.mod': 'module example.test/other\ngo 1.22\n',
      'other/value.go': 'package other\nconst Value = 1\n',
    })
    try {
      const panel = page.locator('aside.go')
      await page.locator('.go-rail button[aria-label="Go"]').click()
      await panel.getByRole('button', { name: '信任并导入 Go 工程' }).click()
      await expect(panel.getByRole('status')).toContainText('成功', { timeout: 45000 })
      await panel.getByLabel('目标模块').selectOption('')
      const workspace = panel.getByRole('treeitem', { name: '工作区', exact: true })
      await expect(workspace).toHaveCount(0)
      const first = 'go 1.22\nuse (\n .\n ./other\n)\n'
      p.write('go.work', first)
      await expect(workspace).toBeVisible({ timeout: 20000 })
      await workspace.click()
      const other = panel.getByText('use ' + p.path('other'), { exact: true })
      await expect(other).toBeVisible()
      await goEvidence(page, 'U18-workspace')
      p.write('go.work', 'go 1.22\nuse .\n')
      await expect(other).toHaveCount(0, { timeout: 20000 })
      await expect(panel.getByText('use ' + p.path(''), { exact: true })).toBeVisible()
      await expect(panel.getByRole('status')).toContainText('成功')
      expect(readFileSync(p.path('go.work'), 'utf8')).toBe('go 1.22\nuse .\n')
      rmSync(p.path('go.work'))
      await expect(workspace).toHaveCount(0, { timeout: 20000 })
      await expect(panel.getByLabel('目标模块').locator('option')).toHaveCount(2)
      await expect(panel.getByRole('status')).toContainText('成功')
    } finally {
      await p.close()
    }
  })

  test('mixed project from cancelled trust to import, run, SDK sources, generation and revoke', async ({
    page,
  }) => {
    // Only the confirmation surface changes in a headless browser. The Rust service
    // decides whether to persist trust and whether the tools may run.
    const p = await project(
      page,
      {
        'pom.xml': pom('mixed'),
        'Desktop.java': 'public class Desktop {}\n',
        'go.mod': goMod,
        'main.go':
          'package main\n\nimport "fmt"\n\n//go:generate go run ./tool\nfunc main() { fmt.Println(greeting()) }\n',
        'sibling.go': 'package main\n\nfunc greeting() string { return "Feather desktop 42" }\n',
        'tool/main.go':
          'package main\nimport "os"\nfunc main(){if err:=os.WriteFile("generated.go",[]byte("package main\\nconst Created = 42\\n"),0644);err!=nil{panic(err)}}\n',
      },
      () => page.evaluate(() => window.confirm('Go')),
    )
    try {
      const go = page.locator('.go-rail button[aria-label="Go"]')
      const maven = page.locator('.maven-rail button[aria-label="Maven"]')
      const panel = page.locator('aside.go')
      const trust = panel.getByRole('button', { name: '信任并导入 Go 工程' })
      const status = panel.getByRole('status')
      const output = panel.getByRole('log')
      const main = page.locator('.tree-row[title="main.go"]')
      const editor = page.locator('.current .cm-content')
      const button = (name: string) => panel.getByRole('button', { name, exact: true })
      const item = (name: string) => panel.getByRole('treeitem', { name, exact: true })
      await expect(maven).toBeVisible()
      await expect(go).toBeVisible()
      await main.click()
      await go.click()
      await expect(trust).toBeEnabled()
      await goEvidence(page, 'U19-trust')
      const confirm = async (accept: boolean) => {
        const dialog = page.waitForEvent('dialog')
        const click = trust.click()
        const prompt = await dialog
        expect(prompt.type()).toBe('confirm')
        if (accept) await prompt.accept()
        else await prompt.dismiss()
        await click
      }
      await confirm(false)
      await expect(trust).toBeEnabled()
      await expect(panel.getByLabel('目标模块')).toHaveCount(0)
      await expect(page.locator('.go-launch')).toHaveCount(0)
      expect(existsSync(p.path('generated.go'))).toBe(false)
      await confirm(true)
      await expect(status).toContainText('成功', { timeout: 45000 })
      await expect(panel.getByLabel('目标模块')).toContainText('example.test/app')
      await maven.click()
      await expect(page.locator('aside.maven')).toBeVisible()
      await expect(panel).toHaveCount(0)
      await goEvidence(page, 'U19-maven')
      await go.click()
      await button('隐藏侧栏').click()
      await expect(panel).toHaveCount(0)
      await go.click()
      await expect(editor).toContainText('fmt.Println(greeting())')
      await item('Go Run').dblclick()
      await expect(output).toContainText('Feather desktop 42', { timeout: 45000 })
      await expect(output).toContainText('run .')
      await expect(status).toContainText('退出码 0')
      await goEvidence(page, 'U19-run')
      await button('Go 语言设置').click()
      const settings = page.locator('.go-settings')
      await expect(settings.locator('#go-sdk')).toContainText('go1.')
      await expect(settings.getByLabel('GOPROXY')).toBeAttached()
      const switches = settings.getByRole('switch')
      await expect(switches).toHaveCount(3)
      for (const toggle of await switches.all()) await expect(toggle).toBeChecked()
      await goEvidence(page, 'U19-settings')
      await page.keyboard.press('Escape')
      const node = (name: string | RegExp) =>
        page.getByRole('treeitem', { name, exact: typeof name === 'string' })
      await node('外部库').click()
      await node('Go').click()
      await node(/^Go SDK go1\./).click()
      await node('fmt').click()
      await node('print.go').click()
      await expect(editor).toContainText('package fmt')
      await expect(editor).toHaveAttribute('contenteditable', 'false')
      await expect(panel).toBeVisible()
      await goEvidence(page, 'U19-library')
      await main.click()
      await item('检查').click()
      await item('Go Vet 包').dblclick()
      await expect(output).toContainText('vet .', { timeout: 45000 })
      await expect(status).toContainText('退出码 0', { timeout: 45000 })
      expect(existsSync(p.path('generated.go'))).toBe(false)
      await page.locator('.go-launch[aria-label="Go Generate 文件"]').click()
      await expect(page.locator('.tree-row[title="generated.go"]')).toBeVisible({ timeout: 45000 })
      await expect(status).toContainText('成功')
      expect(readFileSync(p.path('generated.go'), 'utf8')).toContain('const Created = 42')
      await goEvidence(page, 'U19-generate')
      await button('撤销信任').click()
      await expect(trust).toBeEnabled()
      await expect(page.locator('.go-launch')).toHaveCount(0)
      await expect(item('Go Run')).toHaveCount(0)
      await expect(node(/^Go SDK go1\./)).toHaveCount(0)
      await expect(node('打开 Go 面板')).toBeVisible()
      await expect(maven).toBeVisible()
      await goEvidence(page, 'U19-revoked')
    } finally {
      await p.close()
    }
  })
})
