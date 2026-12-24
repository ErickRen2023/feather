import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildBridge, connectDesktop, nativeSession } from './desktop'
import { api, dep, fixture, lombok, pom, privateRepository, put } from './mavenFixture'

test.beforeAll(buildBridge)

test('a TypeScript project gains and loses its first POM without a manual refresh or trust', async ({
  page,
}) => {
  const f = fixture()
  try {
    put(join(f.folder, 'src/main.ts'), 'export const ready = true')
    put(join(f.folder, 'node_modules/vendor/pom.xml'), pom('ignored'))
    await connectDesktop(page, f.folder, false, f.config)
    await page.goto('/')
    const current = page.getByRole('tab', { selected: true })
    await expect(current).toContainText('main.ts')
    const maven = page.getByRole('button', { name: 'Maven', exact: true })
    const controls = page.locator('.maven-rail, aside.maven, .maven-notice')
    await expect(controls).toHaveCount(0)
    const file = join(f.folder, 'pom.xml')
    put(file, pom('new'))
    await expect(maven).toBeVisible({ timeout: 12000 })
    await expect(page.getByRole('treeitem', { name: 'pom.xml' })).toBeVisible()
    await page.getByRole('button', { name: '已检测到 Maven 工程' }).click()
    const panel = page.locator('aside.maven')
    await expect(panel.getByRole('button', { name: '信任并导入 Maven 工程' })).toBeVisible()
    await expect(current).toContainText('main.ts')
    put(
      join(f.folder, '.mvn/wrapper/maven-wrapper.properties'),
      'distributionUrl=https://invalid.invalid/unused.zip',
    )
    await expect(panel).toContainText('检测到项目 Maven Wrapper')
    expect(existsSync(join(f.config, 'tools'))).toBe(false)
    expect(existsSync(join(f.folder, 'target'))).toBe(false)
    rmSync(file)
    await expect(controls).toHaveCount(0)
    await expect(current).toContainText('main.ts')
    await expect(page.getByRole('treeitem', { name: 'pom.xml' })).toHaveCount(0)
  } finally {
    await page.close()
    f.remove()
  }
})

test('the desktop sample exposes Maven detection, example files and the automatic runtime in settings', async ({
  page,
}) => {
  const f = fixture()
  try {
    const native = await connectDesktop(page, f.folder, true, f.config)
    await page.goto('/')
    const panel = page.locator('aside.maven')
    await expect(panel).toContainText('已检测到 Maven 工程')
    await expect(panel).toContainText('maven-lombok/pom.xml')
    await expect(panel.locator('.maven-detected')).toContainText('Maven')
    await expect(page.getByRole('treeitem', { name: 'pom.xml' })).toBeVisible()
    for (const name of ['WeatherReadingTest.java', 'WeatherReading.java', 'LombokDemo.java']) {
      await panel.getByRole('button', { name }).click()
      await expect(page.getByRole('tab', { selected: true })).toContainText(name)
    }
    await expect(page.locator('.cm-content')).toContainText('WeatherReading.builder()')
    await page.getByRole('tab', { name: /main\.ts/ }).click()
    await expect(page.getByRole('tab', { selected: true })).toContainText('main.ts')
    await expect(panel).toContainText('maven-lombok/pom.xml')
    await page.getByRole('button', { name: '编辑器设置' }).click()
    await page.getByRole('button', { name: 'Java 语言设置' }).click()
    const auto = page.locator('.maven-settings .maven-detected')
    await expect(auto).toContainText('Maven')
    await page.getByRole('button', { name: '重新检测' }).click()
    const home = page.getByRole('textbox', { name: 'Maven 主目录' })
    await expect(home).toHaveValue(f.home)
    await expect(home).not.toHaveAttribute('placeholder')
    const installation = await api(native).mv<import('../src/workspace/maven').Installation>('detect')
    if (installation.source === 'missing') {
      expect(installation).toEqual({ source: 'missing' })
      await expect(auto).toHaveText('未找到 Maven')
      if (!f.home) await expect(panel.locator('.maven-detected')).toHaveText('未找到 Maven')
    }
    if (installation.path) await expect(auto).toContainText(installation.path)
    if (installation.version) await expect(auto).toContainText(installation.version)
    expect(existsSync(join(f.folder, 'maven-lombok/target'))).toBe(false)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Maven', exact: true }).click()
    await page.reload()
    await expect(page.getByRole('button', { name: 'Maven', exact: true })).toBeVisible()
    await expect(panel).toHaveCount(0)
  } finally {
    await page.close()
    f.remove()
  }
})

test.describe('real Maven', () => {
  test.skip(
    process.env.FEATHER_MAVEN_IT !== '1',
    'Set FEATHER_MAVEN_IT=1 to enable tool and dependency downloads',
  )
  test.beforeEach(() => test.setTimeout(480_000))

  test('import the built-in Nimbus project, navigate real Lombok calls and run its JUnit tests', async ({
    page,
  }) => {
    const f = fixture()
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    try {
      await connectDesktop(page, f.folder, true, f.config)
      await page.goto('/')
      const panel = page.locator('aside.maven')
      const button = (name: string) => panel.getByRole('button', { name, exact: true })
      await button('信任并导入 Maven 工程').click()
      await expect(panel.locator('.maven-status')).toHaveText('成功', { timeout: 210000 })
      await expect(panel).toContainText('Nimbus · Maven + Lombok')
      const code = page.locator('.cm-content')
      await button('LombokDemo.java').click()
      await code.getByText('getCelsius', { exact: true }).click({ modifiers: [mod] })
      await expect(page.getByRole('tab', { selected: true })).toContainText('WeatherReading.java')
      await expect(page.getByRole('button', { name: '定位到 celsius' })).toBeVisible()
      await code
        .getByText('Getter', { exact: true })
        .last()
        .click({ modifiers: [mod] })
      await expect(page.getByRole('tab', { selected: true })).toContainText('Getter.java')
      await expect(code).toHaveAttribute('contenteditable', 'false')
      await button('运行示例测试').click()
      await expect(panel.getByRole('log')).toContainText('BUILD SUCCESS', { timeout: 210000 })
      await expect(panel.getByRole('log')).toContainText('Tests run: 3, Failures: 0, Errors: 0')
      await page.reload()
      await expect(panel.locator('.maven-status')).toHaveText('成功', { timeout: 45000 })
      await expect(button('运行示例测试')).toBeEnabled()
    } finally {
      await page.close()
      f.remove()
    }
  })

  test('authenticated mirror, reactor, BOM, profiles, partial failure and isolated classpaths', async ({
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'Native integration runs once')
    const f = fixture(),
      repo = await privateRepository(f.tmp)
    const native = nativeSession(f.folder, f.config)
    const { mv, java, library } = api(native)
    try {
      put(f.settings, repo.xml)
      const parent = `<parent><groupId>feather.it</groupId><artifactId>parent</artifactId><version>1</version></parent>`
      const app = join(f.folder, 'app/pom.xml')
      const parentFile = join(f.folder, 'pom.xml')
      const body = `<packaging>pom</packaging>
      <modules><module>core</module><module>app</module></modules>
      <properties><maven.compiler.release>11</maven.compiler.release></properties>
      <repositories><repository><id>original</id><url>https://invalid.invalid/repo</url></repository></repositories>
      <pluginRepositories><pluginRepository><id>plugins</id><url>https://invalid.invalid/plugins</url></pluginRepository></pluginRepositories>
      <dependencyManagement><dependencies>${dep('bom', '1', '<scope>import</scope><type>pom</type>')}</dependencies></dependencyManagement>
      <profiles><profile><id>extra</id></profile></profiles>`
      put(parentFile, pom('parent', body))
      put(join(f.folder, '.mvn/maven.config'), '-Pextra\n')
      put(
        join(f.folder, 'core/pom.xml'),
        pom('core', parent + '<dependencies>' + dep('Text') + '</dependencies>'),
      )
      put(
        join(f.folder, 'core/src/main/java/core/Core.java'),
        'package core; public class Core { public void ready(){} }',
      )
      const appPom = (version: string) =>
        pom(
          'app',
          parent +
            '<dependencies>' +
            dep('Tools', '') +
            dep('core') +
            dep('Binary', version) +
            dep('TestOnly', '1', '<scope>test</scope>') +
            dep('Text', '2') +
            '</dependencies>',
        )
      put(app, appPom('1'))
      await expect(mv('sync')).rejects.toThrow()
      await mv('trust')
      const result = await mv('sync')
      expect(result.model.projects).toHaveLength(1)
      const build = result.model.projects[0]
      expect(build.problems).toEqual([])
      expect(build.repository).toBe(f.repository)
      expect(build.modules.map((m) => m.pom).sort()).toEqual(['app/pom.xml', 'core/pom.xml', 'pom.xml'])
      expect(build.modules.find((m) => m.pom === 'pom.xml')!.children).toEqual([
        'core/pom.xml',
        'app/pom.xml',
      ])
      const target = build.modules.find((m) => m.pom === 'app/pom.xml')!
      expect(target.release).toBe('11')
      expect(target.active).toEqual(expect.arrayContaining(['extra', 'internal']))
      expect(target.repositories).toContainEqual({ id: 'isolated', original: ['original'] })
      expect(target.pluginRepositories).toContainEqual({ id: 'isolated', original: ['plugins'] })
      expect(target.plugins.find((p) => p.id.endsWith('maven-compiler-plugin'))?.goals).toContain(
        'compile',
      )
      expect(target.dependencies.find((d) => d.id.endsWith(':core'))?.module).toBe('core/pom.xml')
      expect(target.dependencies.find((d) => d.id.endsWith(':Tools'))?.version).toBe('1')
      expect(repo.requested.has('/feather/it/Tools/1/Tools-1-sources.jar')).toBe(true)
      expect(JSON.stringify(build)).not.toContain(repo.password)
      expect(JSON.stringify(build)).not.toContain(repo.username)
      expect(existsSync(join(f.folder, 'app/target'))).toBe(false)
      const src =
        'import example.*; class Main { void run(core.Core c, Tools t, Binary b) {c.ready();t.hello();b.greet(Text.value());} }'
      const path = 'app/src/main/java/Main.java'
      const call = (word: string) => java(path, src, word)
      expect((await call('ready')).target?.path).toBe('core/src/main/java/core/Core.java')
      const resolved = await call('hello')
      expect(resolved.issues).toEqual([])
      expect(resolved.target?.text).toContain('return "hello"')
      const checkScope = 'class Main {example.TestOnly fixture;}'
      expect((await java(path, checkScope)).issues.length).toBeGreaterThan(0)
      expect((await java('app/src/test/java/Main.java', checkScope)).issues).toEqual([])
      expect((await call('value')).target?.text).toContain('"v2"')
      expect(
        (
          await java(
            'core/src/main/java/Main.java',
            'class Main { String x=example.Text.value(); }',
            'value',
          )
        ).target?.text,
      ).toContain('"v1"')
      const binary = (await call('greet')).target!
      expect(binary.path).toMatch(/^decompiled:/)
      expect(binary.text).toContain('.trim()')
      expect((await java(binary.path, binary.text, 'trim', path)).target?.path).toMatch(/String.java$/)
      const roots = (await library('roots', path)).entries
      const archive = roots.find((e) => e.name === 'feather.it:Tools:1')!
      expect(archive.sources).toBe(true)
      const entries = (await library('children', path, archive.path + 'example/')).entries
      expect((await library('open', path, entries[0].path)).target?.text).toContain('class Tools')
      expect(
        (await library('children', path, 'jdk:/java.base/java/util/')).entries.some(
          (e) => e.name === 'HashMap.class',
        ),
      ).toBe(true)
      const source = target.dependencies.find((d) => d.id.endsWith(':Tools'))!.source!
      const timestamp = statSync(source).mtimeMs
      const stamp = async () => (await mv<{ stamp: string }>('probe')).stamp
      const before = await stamp()
      put(app, appPom('404'))
      expect(await stamp()).not.toBe(before)
      const partial = (await mv('sync')).model.projects[0]
      expect(partial.problems).toContainEqual(
        expect.objectContaining({ id: 'Binary', pom: 'app/pom.xml', kind: 'dependency' }),
      )
      expect(
        partial.modules
          .find((m) => m.pom === 'app/pom.xml')
          ?.dependencies.some((d) => d.id.endsWith(':Tools') && d.source),
      ).toBe(true)
      // Remove the direct Text declaration. Maven must now import the transitive dependency.
      put(app, appPom('1').replace(dep('Text', '2'), ''))
      // The same version gains a source attachment after the initial 404.
      execFileSync(
        'jar',
        ['cf', join(f.tmp, 'private/feather/it/Binary/1/Binary-1-sources.jar'), 'example/Binary.java'],
        { cwd: join(f.tmp, 'Binary1') },
      )
      const repaired = await mv('sources')
      expect(repaired.model.projects[0].problems).toEqual([])
      const attached = (await call('greet')).target!
      expect(attached.path).toMatch(/^jar:\//)
      expect(attached.text).toBe(readFileSync(join(f.tmp, 'Binary1/example/Binary.java'), 'utf8'))
      expect(
        repaired.model.projects[0].modules.find((m) => m.pom === 'app/pom.xml')!.dependencies,
      ).toContainEqual(expect.objectContaining({ id: 'feather.it:Text', version: '2', depth: 1 }))
      expect(statSync(source).mtimeMs).toBe(timestamp)
      const run = await mv('run', { pom: 'core/pom.xml', goals: 'validate' })
      expect(run.status).toBe('success')
      expect(run.log.join('\n')).toContain('Building core')
      expect(run.log.join('\n')).not.toContain('Building app')
      const check = await stamp()
      put(f.settings, repo.xml.replaceAll('internal', 'office'))
      expect(await stamp()).not.toBe(check)
      put(
        parentFile,
        pom(
          'parent',
          body.replace(
            dep('bom', '1', '<scope>import</scope><type>pom</type>'),
            dep('bom', '404', '<scope>import</scope><type>pom</type>'),
          ),
        ),
      )
      const broken = await mv('sync')
      expect(broken.model.projects[0].problems).toContainEqual(
        expect.objectContaining({ pom: 'pom.xml', kind: 'BOM', line: expect.any(Number) }),
      )
    } finally {
      native.close()
      repo.close()
      f.remove()
    }
  })

  test('real Lombok generation, overloaded JDK declarations and source-to-source navigation', async ({
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'Native integration runs once')
    const f = fixture(),
      native = nativeSession(f.folder, f.config)
    const { mv, java } = api(native)
    try {
      put(join(f.folder, 'pom.xml'), pom('annotations', '<dependencies>' + lombok + '</dependencies>'))
      await mv('trust')
      expect((await mv('sync')).status).toBe('success')
      const path = 'src/main/java/demo/User.java'
      const main = 'src/main/java/demo/Main.java'
      const user = `package demo;
import lombok.*;
@Data @Builder public class User {
  @Getter @Setter private String name;
  private boolean active;
  private int age;
  @Getter(AccessLevel.NONE) private String hidden;
  @Setter(AccessLevel.NONE) private String fixed;
  private final int id;
  private String custom;
  public String getCustom(){return custom.trim();}
}
@Getter @Setter class Person { private String contact; }
class ViaConstructor { @Builder ViaConstructor(String value) {} }
class ViaFactory { @Builder static ViaFactory create(int amount){return null;} }`
      put(join(f.folder, path), user)
      const program = `package demo;
class Main {void run(User u,Person p){
  u.getName();u.setName("ok");u.isActive();u.setActive(true);u.getCustom();
  User.builder().name("n").age(1).build();
  p.getContact();p.setContact("ok");
  ViaConstructor.builder().value("x").build();
  ViaFactory.builder().amount(2).build();
}}`
      // Other package-private types must be resolvable from their own source file too.
      put(join(f.folder, main), program)
      for (const [token, wanted, field] of [
        ['getName', '@Getter', 'name'],
        ['setName', '@Setter', 'name'],
        ['isActive', '@Data', 'active'],
        ['setActive', '@Data', 'active'],
        ['getCustom', 'getCustom'],
        ['getContact', '@Getter', 'contact'],
        ['setContact', '@Setter', 'contact'],
        ['builder', '@Builder'],
        ['build()', '@Builder'],
        ['name("', '@Builder', 'name'],
        ['age(1)', '@Builder', 'age'],
        ['value("', '@Builder', 'value'],
        ['amount(2)', '@Builder', 'amount'],
      ]) {
        const result = await java(main, program, token)
        expect(result.issues, token).toEqual([])
        expect(result.target?.path, token).toBe(path)
        const { from, to } = result.target!
        expect(user.slice(from, to), token).toBe(wanted)
        if (field) expect(result.related && user.slice(...result.related), token).toBe(field)
      }
      for (const [clazz, signature] of [
        ['ViaConstructor', '@Builder ViaConstructor'],
        ['ViaFactory', '@Builder static'],
      ]) {
        for (const method of ['builder()', 'build()']) {
          const code = 'package demo; class Main {User u; Object x=' + clazz + '.builder().build();}'
          const result = await java(main, code, method)
          expect(result.target?.from, clazz + '.' + method).toBe(user.indexOf(signature))
        }
      }
      for (const token of ['getHidden()', 'setFixed("no")', 'setId(1)']) {
        const result = await java(
          main,
          'package demo; class Main {void f(User u){u.' + token + ';}}',
          token,
        )
        expect(result.issues.length).toBeGreaterThan(0)
        expect(result.target).toBeNull()
        expect(result.resolved).toBe(true)
      }
      for (const name of ['Data', 'Getter', 'Setter', 'Builder']) {
        const target = (await java(path, user, name)).target!
        expect(target.path).toContain('lombok-1.18.30.jar/lombok/' + name + '.java')
        expect(target.text.slice(target.from, target.to)).toBe(name)
      }
      const bean = (await java(path, user, 'Getter')).target!
      const level = (await java(bean.path, bean.text, 'AccessLevel value', path)).target!
      expect(level.path).toContain('lombok/AccessLevel.java')
      for (const [arg, signature] of [
        ['1', 'int'],
        ['1L', 'long'],
        ['true', 'boolean'],
        ['1.0', 'double'],
      ]) {
        const call = (await java(main, `class Main {String x=String.valueOf(${arg});}`, 'valueOf'))
          .target!
        expect(call.text.slice(call.from, call.to + signature.length + 1)).toBe('valueOf(' + signature)
      }
      for (const name of [
        'HashMap',
        'ArrayList',
        'ConcurrentHashMap',
        'Optional',
        'CompletableFuture',
      ]) {
        const cls = (
          await java(
            main,
            'import java.util.*; import java.util.concurrent.*; class Main { ' + name + ' x; }',
            name,
          )
        ).target!
        expect(cls.path).toMatch(/^jdk:\//)
        expect(cls.text.slice(cls.from, cls.to)).toBe(name)
      }
      const field = (await java(main, 'class Main {int x=Integer.MAX_VALUE;}', 'MAX_VALUE')).target!
      expect(field.text.slice(field.from, field.to)).toBe('MAX_VALUE')
    } finally {
      native.close()
      f.remove()
    }
  })

  test('real Apache Wrapper, multiple roots, settings, lifecycle, plugin, logs and cancellation', async ({
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'Native integration runs once')
    const f = fixture()
    const wrapper = join(f.folder, 'wrapped')
    const env = { ...process.env, MAVEN_USER_HOME: join(f.tmp, 'm2') }
    const native = nativeSession(f.folder, f.config, env)
    const { mv } = api(native)
    try {
      put(join(wrapper, 'pom.xml'), pom('wrapped'))
      put(join(f.folder, 'second/pom.xml'), pom('second'))
      put(
        join(wrapper, '.mvn/wrapper/maven-wrapper.properties'),
        'distributionUrl=https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/3.9.9/apache-maven-3.9.9-bin.zip\ndistributionSha256Sum=4ec3f26fb1a692473aea0235c300bd20f0f9fe741947c82c1234cefd76ac3a3c\n',
      )
      const zip = join(f.tmp, 'wrapper.zip')
      execFileSync('curl', [
        '-q',
        '-fsSL',
        '--retry',
        '2',
        'https://repo.maven.apache.org/maven2/org/apache/maven/wrapper/maven-wrapper-distribution/3.3.2/maven-wrapper-distribution-3.3.2-only-script.zip',
        '-o',
        zip,
      ])
      execFileSync('unzip', ['-q', zip, '-d', wrapper])
      await mv('trust')
      const sync = await mv('sync')
      expect(sync.status, sync.log.join('\n')).toBe('success')
      expect(sync.model.projects).toHaveLength(2)
      const wrapped = sync.model.projects.find((p) => p.root === 'wrapped/pom.xml')!
      expect(wrapped.home).toContain(join(f.tmp, 'm2/wrapper/dists/apache-maven-3.9.9'))
      const run = (goals: string) => mv('run', { pom: 'wrapped/pom.xml', goals })
      const plugin = wrapped.modules[0].plugins.find((p) => p.id.endsWith('maven-compiler-plugin'))!
      expect(plugin.goals).toContain('help')
      const help = await run(plugin.id + ':' + plugin.version + ':help')
      expect(help.log.join('\n')).toContain('compiler:compile')
      expect((await run('clean package -DskipTests')).status).toBe('success')
      expect(existsSync(join(wrapper, 'target/wrapped-1.jar'))).toBe(true)
      expect((await run('clean install -DskipTests')).status).toBe('success')
      expect(existsSync(join(f.repository, 'feather/it/wrapped/1/wrapped-1.jar'))).toBe(true)
      expect((await run('missing-phase')).status).toBe('failed')
      const running = run('clean package '.repeat(60))
      await expect
        .poll(async () => (await mv<string[]>('logs')).length, { timeout: 15000, intervals: [30] })
        .toBeGreaterThan(0)
      await mv('stop')
      expect((await running).status).toBe('cancelled')
      expect((await run('validate')).status).toBe('success')
      // A repository that only checks in the properties still pins the distribution.
      for (const script of ['mvnw', 'mvnw.cmd']) rmSync(join(wrapper, script))
      const pinned = await mv('sync')
      expect(pinned.status, pinned.log.join('\n')).toBe('success')
      expect(pinned.model.projects.find((p) => p.root === 'wrapped/pom.xml')!.home).toContain(
        join(f.config, 'tools/maven'),
      )
      await mv('revoke')
      await expect(run('validate')).rejects.toThrow()
    } finally {
      native.close()
      f.remove()
    }
  })

  test('effective settings, automatic project JDK, independent runner and XML problem locations', async ({
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'Native integration runs once')
    const f = fixture(),
      native = nativeSession(f.folder, f.config)
    const { mv, java, library } = api(native)
    try {
      const jdks = await native.request<import('../src/language/java').JavaSettings>('java_jdk', {
        request: { kind: 'status' },
      })
      const runner = jdks.entries.find((e) => e.info?.major === 21) ?? jdks.entries.find((e) => e.info)!
      const project = jdks.entries.find((e) => e.info?.major === 17) ?? runner
      const file = join(f.folder, 'pom.xml')
      const description = pom(
        'settings',
        `<properties><maven.compiler.release>${project.info!.major}</maven.compiler.release></properties>
        <profiles><profile><id>test-profile</id></profile></profiles>`,
      )
      put(file, description)
      put(f.settings, `<settings><localRepository>${f.repository}</localRepository></settings>`)
      await mv('configure', {
        config: { settings: f.settings, home: f.home, jdk: runner.home, profiles: 'test-profile' },
      })
      await mv('trust')
      const first = (await mv('sync')).model.projects[0]
      expect(first.settings).toBe(f.settings)
      expect(first.globalSettings).toContain(join('conf', 'settings.xml'))
      expect(first.repository).toBe(f.repository)
      expect(first.modules[0].active).toContain('test-profile')
      expect(first.jdk).toBe(runner.home)
      const roots = async () => (await library('roots', 'pom.xml')).entries[0]
      expect((await roots()).name).toContain(project.info!.version)
      const string = async () =>
        (await java('Main.java', 'class Main {String s;}', 'String')).target!.text
      const initial = await string()
      expect(initial).toContain('class String')
      await native.request('java_jdk', { request: { kind: 'use', home: runner.home } })
      expect((await roots()).name).toContain(runner.info!.version)
      if (project.home !== runner.home) expect(await string()).not.toBe(initial)
      put(join(f.folder, '.mvn/maven.config'), '-o\n')
      put(
        file,
        pom(
          'broken',
          `<build><plugins><plugin>
        <groupId>feather.it</groupId>
        <artifactId>missing-plugin</artifactId><version>1</version>
      </plugin></plugins></build>`,
        ),
      )
      const broken = (await mv('sync')).model.projects[0]
      expect(broken.problems).toContainEqual(
        expect.objectContaining({ pom: 'pom.xml', line: 6, id: 'missing-plugin', kind: 'plugin' }),
      )
      put(
        file,
        pom(
          'orphan',
          '<parent><groupId>feather.it</groupId><artifactId>gone</artifactId><version>1</version><relativePath/></parent>',
        ),
      )
      const orphan = (await mv('sync')).model.projects[0]
      expect(orphan.problems).toContainEqual(
        expect.objectContaining({ pom: 'pom.xml', line: 4, kind: 'parent' }),
      )
      put(file, description)
      expect((await mv('sync')).model.projects[0].problems).toEqual([])
    } finally {
      native.close()
      f.remove()
    }
  })

  test('tool window, automatic import, POM error ranges, sources, navigation, actions and auto refresh', async ({
    page: p,
  }) => {
    const f = fixture()
    p.setDefaultTimeout(10000)
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    try {
      const file = join(f.folder, 'pom.xml')
      const source = `import lombok.*;
@Data @Builder class Bean {private String name;}
class Main { Bean sample=Bean.builder().name("Feather").build(); }`
      const good = pom(
        'editor',
        '<profiles><profile><id>desktop</id><activation><activeByDefault>true</activeByDefault></activation></profile></profiles>\n<dependencies>' +
          lombok +
          '</dependencies>',
      )
      const bad = good.replace('</dependencies>', dep('unavailable', '0.0.0') + '</dependencies>')
      put(file, bad)
      put(join(f.folder, 'Main.java'), source)
      const session = await connectDesktop(p, f.folder, false, f.config)
      const { mv } = api(session)
      const button = (name: string) => p.getByRole('button', { name, exact: true })
      const tree = (name: string) => p.getByRole('treeitem', { name, exact: true })
      const panel = p.locator('aside.maven')
      await p.goto('/')
      await button('Maven').click()
      await button('信任并导入 Maven 工程').click()
      await p.locator('.tree-row[title="pom.xml"]').first().click()
      await expect(panel.locator('.maven-status')).toHaveText('失败', { timeout: 180000 })
      const error = p.locator('.cm-lintRange-error').first()
      await expect(error).toHaveText('unavailable')
      await error.hover()
      await expect(p.locator('.cm-tooltip-lint')).toContainText('unavailable')
      await p.locator('.cm-content').focus()
      await p.keyboard.press(mod + '+a')
      await p.keyboard.insertText(good)
      await p.keyboard.press(mod + '+s')
      await expect(panel.locator('.maven-status')).toHaveText('成功', { timeout: 45000 })
      await expect(error).toHaveCount(0)
      expect(readFileSync(file, 'utf8')).toBe(good)
      await panel.getByRole('treeitem', { name: '配置文件（Profiles）' }).first().click()
      await expect(panel).toContainText('✓ desktop')
      await tree('生命周期').click()
      const validate = tree('validate')
      await validate.dblclick()
      await expect(panel.getByRole('log')).toContainText('BUILD SUCCESS', { timeout: 45000 })
      await validate.click({ button: 'right' })
      await p.getByRole('menuitem', { name: '运行 validate' }).click()
      await expect(panel.locator('.maven-status')).toHaveText('正在运行…')
      await expect(panel.getByRole('log')).toContainText('BUILD SUCCESS', { timeout: 45000 })
      await tree('生命周期').click()
      await tree('插件').click()
      await panel.getByText(/^maven-compiler-plugin /).click()
      await panel.getByRole('treeitem', { name: 'help', exact: true }).dblclick()
      await expect(panel.getByRole('log')).toContainText('compiler:compile', { timeout: 240000 })
      await p.getByLabel('快捷操作', { exact: true }).selectOption('clean')
      await expect(panel.getByRole('log')).toContainText('BUILD SUCCESS', { timeout: 240000 })
      const goals = p.getByRole('textbox', { name: '执行 Maven 目标' })
      await goals.fill('validate -DskipTests')
      await goals.press('Enter')
      await expect(panel.locator('.maven-status')).toHaveText('正在运行…')
      await expect(panel.getByRole('log')).toContainText('BUILD SUCCESS', { timeout: 45000 })
      await goals.fill('clean package')
      await goals.press('Enter')
      await button('停止').click()
      await expect(panel.locator('.maven-status')).toHaveText('已取消')
      await button('下载依赖源码').click()
      await expect(panel.locator('.maven-status')).toHaveText('成功', { timeout: 45000 })
      await button('Maven').click()
      await expect(panel).toHaveCount(0)
      await tree('Main.java').click()
      const code = p.locator('.cm-content')
      await code
        .getByText('name', { exact: true })
        .last()
        .click({ modifiers: [mod] })
      await button('定位到 name').click()
      await expect(p.locator('.status')).toContainText('行 2')
      await code
        .getByText('Data', { exact: true })
        .first()
        .click({ modifiers: [mod] })
      await expect(p.locator('[role=tab][aria-selected=true]')).toContainText('Data.java')
      await expect(code).toHaveAttribute('contenteditable', 'false')
      await tree('外部库').click()
      await tree('org.projectlombok:lombok:1.18.30').click()
      await tree('lombok').click()
      await tree('Getter.class').click()
      await expect(p.locator('[role=tab][aria-selected=true]')).toContainText('Getter.java')
      await code
        .getByText('AccessLevel', { exact: true })
        .first()
        .click({ modifiers: [mod] })
      await expect(p.locator('[role=tab][aria-selected=true]')).toContainText('AccessLevel.java')
      await p.reload()
      await button('Maven').click()
      await expect(panel.locator('.maven-status')).toHaveText('成功', { timeout: 45000 })
      put(file, good.replace(lombok, ''))
      await expect(panel).toContainText('依赖 · 0', { timeout: 45000 })
      put(join(f.folder, 'other/pom.xml'), pom('other', '<packaging>pom</packaging>'))
      await expect(panel.getByRole('treeitem', { name: 'other' })).toBeVisible({ timeout: 45000 })
      rmSync(join(f.folder, 'other'), { recursive: true })
      await expect(panel.getByRole('treeitem', { name: 'other' })).toHaveCount(0, { timeout: 45000 })
      const before = await mv<{ stamp: string }>('probe')
      put(f.settings, '<settings><offline>true</offline></settings>')
      await expect.poll(async () => (await mv<{ stamp: string }>('probe')).stamp).not.toBe(before.stamp)
      rmSync(file)
      await expect(button('Maven')).toHaveCount(0, { timeout: 45000 })
    } finally {
      await p.close()
      f.remove()
    }
  })

  test('all requested lifecycle phases deploy only to an isolated file repository', async ({
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'Native integration runs once')
    const f = fixture()
    const native = nativeSession(f.folder, f.config)
    const { mv } = api(native)
    try {
      put(
        join(f.folder, 'pom.xml'),
        pom('local-build', '<build><defaultGoal>deploy</defaultGoal></build>'),
      )
      put(
        join(f.folder, 'src/main/java/Main.java'),
        'public class Main { public int value(){return 1;} }',
      )
      put(join(f.folder, 'src/test/java/Check.java'), 'class Check { int sample = new Main().value(); }')
      const published = join(f.tmp, 'published')
      const artifact = 'feather/it/local-build/1/local-build-1'
      const run = (goals: string) => mv('run', { pom: 'pom.xml', goals })
      await mv('trust')
      expect((await mv('sync')).status).toBe('success')
      expect(existsSync(join(f.folder, 'target'))).toBe(false)
      expect(existsSync(published)).toBe(false)
      const phases = 'clean validate compile test-compile test package verify install deploy'
      const repo = pathToFileURL(published)
      expect(repo.protocol).toBe('file:')
      const build = await run(phases + ' -DaltDeploymentRepository=local::' + repo.href)
      expect(build.status).toBe('success')
      expect(build.log.join('\n')).toContain('BUILD SUCCESS')
      expect(existsSync(join(f.folder, 'target/classes/Main.class'))).toBe(true)
      expect(existsSync(join(f.folder, 'target/test-classes/Check.class'))).toBe(true)
      expect(existsSync(join(f.repository, artifact + '.jar'))).toBe(true)
      expect(existsSync(join(published, artifact + '.jar'))).toBe(true)
      expect(existsSync(join(published, artifact + '.pom'))).toBe(true)
      expect((await run('site')).status).toBe('success')
      expect(readFileSync(join(f.folder, 'target/site/index.html'), 'utf8')).toContain('local-build')
    } finally {
      native.close()
      f.remove()
    }
  })

  test('browse a local JAR without Maven, decompile read-only and follow the JDK symbol', async ({
    page,
  }) => {
    const f = fixture()
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    try {
      put(join(f.folder, 'Main.java'), 'class Main { example.Local field; }')
      put(
        join(f.tmp, 'Local.java'),
        'package example; public class Local { public String read(String v) {return v.trim();} }',
      )
      execFileSync('javac', ['--release', '11', '-proc:none', '-d', '.', 'Local.java'], { cwd: f.tmp })
      mkdirSync(join(f.folder, 'libs'))
      execFileSync('jar', ['cf', join(f.folder, 'libs/local.jar'), 'example/Local.class'], {
        cwd: f.tmp,
      })
      await connectDesktop(page, f.folder, false, f.config)
      await page.goto('/')
      const tree = (name: string) => page.getByRole('treeitem', { name, exact: true })
      await expect(page.getByRole('button', { name: 'Maven', exact: true })).toHaveCount(0)
      await tree('外部库').click()
      await tree('local.jar').click()
      await tree('example').click()
      await tree('Local.class').click()
      const code = page.locator('.cm-content')
      await expect(page.locator('.save-status')).toContainText('反编译', { timeout: 90000 })
      await expect(code).toHaveAttribute('contenteditable', 'false')
      await code.getByText('trim', { exact: true }).click({ modifiers: [mod] })
      await expect(page.getByRole('tab', { selected: true })).toContainText('String.java')
      await expect(code).toHaveAttribute('contenteditable', 'false')
    } finally {
      await page.close()
      f.remove()
    }
  })
})

test('Maven allows one pending trust prompt and re-enables it after cancellation', async ({ page }) => {
  const f = fixture()
  try {
    put(join(f.folder, 'pom.xml'), pom('pending'))
    await connectDesktop(page, f.folder, false, f.config)
    await page.goto('/')
    await page.getByRole('button', { name: 'Maven', exact: true }).click()
    // Model a pending native dialog and a user cancelling it. Never run Maven here.
    await page.evaluate(() => {
      type Transport = { invoke: (name: string, data: { request?: { kind?: string } }) => unknown }
      const w = window as unknown as {
        __TAURI_INTERNALS__: Transport
        requests: number
        cancel: () => void
      }
      const invoke = w.__TAURI_INTERNALS__.invoke
      w.requests = 0
      const pending = new Promise<void>((resolve) => (w.cancel = resolve))
      w.__TAURI_INTERNALS__.invoke = async (name, data) => {
        if (name === 'maven_action' && data.request?.kind === 'trust') {
          w.requests++
          await pending
          return false
        }
        return invoke(name, data)
      }
    })
    const trust = page.getByRole('button', { name: '信任并导入 Maven 工程' })
    await trust.dblclick()
    const requests = await page.evaluate(() => (window as unknown as { requests: number }).requests)
    expect(requests).toBe(1)
    await expect(trust).toBeDisabled()
    await page.evaluate(() => (window as unknown as { cancel: () => void }).cancel())
    await expect(trust).toBeEnabled()
    await trust.click()
    await expect(trust).toBeEnabled()
    expect(await page.evaluate(() => (window as unknown as { requests: number }).requests)).toBe(2)
    expect(existsSync(join(f.folder, 'target'))).toBe(false)
  } finally {
    await page.close()
    f.remove()
  }
})
