import { test, expect } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { buildBridge, connectDesktop } from './desktop'
import { sample, at, current, editor, destination } from './reading-ui'
test.beforeAll(buildBridge)
test('javac binds calls to an overload, and selects only its overriding implementation', async ({
  page: p,
}) => {
  test.skip(spawnSync('javac', ['-version']).status !== 0)
  const declaration = '  void render(int value);'
  const call = '    painter.render(42);'
  const impl = '  public void render(int value) {}'
  await sample(p, {
    'Main.java':
      'class Main {\n  void draw(Painter painter){\n    painter.render("42");\n' + call + '\n  }\n}',
    'Painter.java': 'interface Painter {\n  void render(String value);\n' + declaration + '\n}',
    'Brush.java':
      'class Brush implements Painter {\n' + impl + '\n  public void render(String value) {}\n}',
    'Other.java': 'class Other { void render(int value){} void run(){render(42);} }',
  })
  await at(p, 'render')
  await destination(p, 'Painter.java', declaration, 'render', 3)
  await p.keyboard.press('Shift+F12')
  const candidates = p.locator('.navigation-popup [role=option]')
  await expect(candidates).toHaveCount(1)
  await candidates.first().click()
  await destination(p, 'Main.java', call, 'render', 4)
  await p.keyboard.press('Alt+ArrowLeft')
  await editor(p).getByText('render', { exact: true }).last().click({ button: 'right' })
  await p.getByRole('button', { name: '转到实现', exact: true }).click()
  await destination(p, 'Brush.java', impl, 'render', 2)
})

import { join } from 'node:path'
import { mkdtempSync, realpathSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { put, dep, pom } from './mavenFixture'
import type { Build } from '../src/workspace/maven'

test('Gradle evaluates a catalog and BOM using the approved Wrapper, keeps classpaths separate and opens transitive sources', async ({
  page: p,
}) => {
  const zip = process.env.FEATHER_GRADLE_ZIP
  test.skip(!zip || spawnSync('gradle', ['--version']).status !== 0)
  test.setTimeout(120000)
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'feather gradle # ')))
  const root = join(tmp, 'project')
  const lib = join(tmp, 'repository/feather/it')
  const main = 'app/src/main/java/Main.java',
    source = 'import demo.Leaf;\nclass Main { int n = Leaf.read(); }'
  const leaf = 'package demo;\npublic class Leaf { public static int read(){return 8;} }'
  const write = (file: string, text: string) => put(join(root, file), text)
  write('settings.gradle', "rootProject.name='demo'\ninclude 'app', 'peer', 'shared'")
  write(
    'build.gradle',
    "subprojects { apply plugin: 'java'; repositories { maven { url=rootProject.file('../repository') } } }\nfile('evaluated').text='yes'",
  )
  write(
    'app/build.gradle',
    "dependencies { implementation platform(libs.bom); implementation libs.cloud; implementation project(':shared') }",
  )
  write(
    'gradle/libs.versions.toml',
    '[libraries]\nbom = {module="feather.it:bom",version="1"}\ncloud = {module="feather.it:cloud"}',
  )
  write(main, source)
  write('peer/src/main/java/Main.java', source)
  write('shared/src/main/java/Shared.java', 'public class Shared {}')
  put(
    join(lib, 'bom/1/bom-1.pom'),
    pom(
      'bom',
      '<packaging>pom</packaging><dependencyManagement><dependencies>' +
        dep('cloud') +
        '</dependencies></dependencyManagement>',
    ),
  )
  put(join(lib, 'cloud/1/cloud-1.pom'), pom('cloud', '<dependencies>' + dep('leaf') + '</dependencies>'))
  put(join(lib, 'leaf/1/leaf-1.pom'), pom('leaf'))
  put(join(tmp, 'demo/Leaf.java'), leaf)
  execFileSync('javac', ['-proc:none', 'demo/Leaf.java'], { cwd: tmp })
  execFileSync('jar', ['cf', join(lib, 'leaf/1/leaf-1.jar'), 'demo/Leaf.class'], { cwd: tmp })
  execFileSync('jar', ['cf', join(lib, 'leaf/1/leaf-1-sources.jar'), 'demo/Leaf.java'], { cwd: tmp })
  execFileSync('jar', ['cf', join(lib, 'cloud/1/cloud-1.jar'), 'project/settings.gradle'], { cwd: tmp })
  execFileSync(
    'gradle',
    [
      '--no-daemon',
      '--offline',
      '-q',
      'wrapper',
      '--gradle-distribution-url',
      pathToFileURL(zip!).toString(),
    ],
    { cwd: root },
  )
  rmSync(join(root, 'evaluated'))
  const bridge = await connectDesktop(p, root, false, join(tmp, 'config'))
  try {
    const options = { file: 'settings.gradle', wrapper: true }
    const request = { kind: 'gradle', options }
    expect(await bridge.request('maven_action', { request, buildTrust: false })).toBeNull()
    expect(existsSync(join(root, 'evaluated'))).toBe(false)
    const model = await bridge.request<{ projects: Build[] }>('maven_action', { request })
    const modules = model.projects[0].modules
    expect(modules).toHaveLength(3)
    const deps = modules.find((m) => m.name === 'app')!.dependencies
    expect(deps).toContainEqual(
      expect.objectContaining({ id: 'feather.it:cloud', depth: 1, version: '1' }),
    )
    expect(deps).toContainEqual(
      expect.objectContaining({
        id: 'feather.it:leaf',
        depth: 2,
        version: '1',
        source: expect.stringMatching(/leaf-1-sources.jar$/),
      }),
    )
    expect(deps).toContainEqual(expect.objectContaining({ module: 'shared/build.gradle' }))
    expect(modules.find((m) => m.name === 'peer')!.dependencies).toEqual([])
    const query = (path: string) =>
      bridge.request<{ target: null | { text: string; from: number; to: number; path: string } }>(
        'java_analyze',
        { query: { path, text: source, pos: source.indexOf('read') + 1 } },
      )
    const target = (await query(main)).target!
    expect(target.path).toMatch(/demo\/Leaf.java$/)
    expect(target.text).toBe(leaf)
    expect([target.from, target.to]).toEqual([leaf.indexOf('read'), leaf.indexOf('read') + 4])
    const peer = 'peer/src/main/java/Main.java'
    expect((await query(peer)).target).toBeNull()

    // The editor also has a local fallback index and a cache for closed read-only tabs.
    await p.goto('/')
    const open = async (path: string) => {
      let prefix = ''
      for (const part of path.split('/')) {
        prefix += (prefix ? '/' : '') + part
        const row = p.locator('.tree-row[title="' + prefix + '"]')
        if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click()
      }
      await expect(current(p)).toHaveAttribute('title', path)
    }
    await open(peer)
    await p.locator('button.reading-status').click()
    await p.getByLabel('使用项目 Wrapper').check()
    await p.getByRole('button', { name: '导入 Gradle 工程' }).click()
    await expect(p.locator('.reading-tools')).toContainText('已导入模块', { timeout: 40000 })
    await p.keyboard.press('Escape')
    const cannotResolve = async () => {
      const message = p.locator('.toast')
      await expect(message).toBeHidden()
      await at(p, 'read')
      await expect(message).toContainText('无法确认目标')
      await expect(current(p)).toHaveAttribute('title', peer)
      await expect(p.locator('.navigation-popup')).toHaveCount(0)
    }
    await cannotResolve()
    await open(main)
    await at(p, 'read')
    await destination(p, /leaf-1\.jar\/demo\/Leaf.java$/, leaf.split('\n')[1], 'read', 2)
    await open(peer)
    await cannotResolve()
    await p.locator('.tab').filter({ hasText: 'Leaf.java' }).locator('.close-tab').click()
    await cannotResolve()
    await open(main)
    await at(p, 'read')
    await destination(p, /leaf-1\.jar\/demo\/Leaf.java$/, leaf.split('\n')[1], 'read', 2)
  } finally {
    await p.close()
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('the Gradle settings UI imports a module before reading its sibling project', async ({
  page: p,
}) => {
  test.skip(!process.env.FEATHER_GRADLE_ZIP)
  test.setTimeout(60000)
  const decl = 'public class Forecast {}'
  await sample(p, {
    'settings.gradle': "rootProject.name='reader'\ninclude 'weather'",
    'build.gradle':
      "allprojects { apply plugin: 'java' }\nsourceSets.main.java.srcDirs=['src']\ndependencies {implementation project(':weather')}",
    'src/Main.java': 'import demo.Forecast;\nclass Main { Forecast weather; }',
    'weather/src/main/java/demo/Forecast.java': 'package demo;\n' + decl,
  })
  await p.locator('button.reading-status').click()
  await p.getByRole('button', { name: '导入 Gradle 工程' }).click()
  await expect(p.locator('.reading-tools')).toContainText('已导入模块', { timeout: 40000 })
  await p.keyboard.press('Escape')
  await at(p, 'Forecast')
  await destination(p, 'weather/src/main/java/demo/Forecast.java', decl, 'Forecast', 2)
})
