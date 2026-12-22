import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Model, Status } from '../src/workspace/go'
import { buildBridge, nativeSession } from './desktop'
import { goProxy } from './go-proxy'

test.skip(process.env.FEATHER_GO_IT !== '1', 'Set FEATHER_GO_IT=1 with a Go SDK installed')
test.skip(({ browserName }) => browserName !== 'chromium', 'Native integration runs once')
test.beforeAll(buildBridge)

type Reply = { status: string; log: string[]; model: Model }
type Probe = { stamp: string; modules: string[]; works: string[]; files: boolean; trusted: boolean }

function project(install = false) {
  test.setTimeout(install ? 600_000 : 90_000)
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'feather-model-')))
  const dir = join(home, 'Go workspace'),
    config = join(home, 'config')
  mkdirSync(dir)
  const env = install
    ? process.env
    : {
        ...process.env,
        GOTOOLCHAIN: 'local',
        GOWORK: 'auto',
        GOENV: 'off',
        GOPROXY: 'off',
        GONOPROXY: 'none',
        GOMODCACHE: join(home, 'mod'),
        GOSUMDB: 'off',
        GOFLAGS: '',
      }
  const native = nativeSession(dir, config, env)
  const go = <T = Reply>(kind: string, data = {}) =>
    native.request<T>('go_action', { request: { kind, ...data } })
  const configure = (config: object) => go('configure', { config })
  const put = (path: string, text: string) => {
    const file = join(dir, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  const sync = async () => {
    const r = await go('sync')
    expect(r.status, JSON.stringify(r)).toBe('success')
    return r.model.modules
  }
  const close = async () => {
    await go('close')
    native.close()
    const cache = join(home, 'cache')
    if (existsSync(cache))
      execFileSync('go', ['clean', '-modcache'], {
        cwd: home,
        env: { ...env, GOMODCACHE: cache, GOWORK: 'off', GOTOOLCHAIN: 'local' },
      })
    rmSync(home, { recursive: true, force: true })
  }
  return { home, dir, config, go, configure, put, sync, close }
}

test('Go discovery, nested ownership, SDK selection and build constraints use the active Go command', async () => {
  const p = project()
  try {
    p.put('src/page.ts', 'const x = true')
    p.put('vendor/unused/ignored.go', 'package ignored')
    p.put('cache/example.test/ignored@v1.0.0/go.mod', 'module example.test/ignored\n')
    const env = { GOMODCACHE: join(p.dir, 'cache'), GOARCH: 'amd64', GOOS: 'linux', CGO_ENABLED: '0' }
    await p.configure({ env })
    expect(await p.go<Probe>('probe')).toMatchObject({
      modules: [],
      works: [],
      files: false,
      trusted: false,
    })
    p.put('standalone.go', 'package main\nfunc main() {}\n')
    await expect(p.go('sync')).rejects.toThrow()
    await p.go('trust')
    expect((await p.sync())[0]).toMatchObject({
      dir: '',
      hasMod: false,
      packages: [{ main: true, files: ['standalone.go'] }],
    })
    const sdk = await p.go<Status>('sdk')
    expect(sdk.targets).toContain('windows/amd64')
    const { home, version } = sdk.sdks[0]
    expect(existsSync(join(home, 'src', 'fmt', 'print.go'))).toBeTruthy()
    p.put('go.mod', 'module example.test/main\n\ngo 1.22\n\ntoolchain go1.22.5\n')
    p.put('source_linux.go', 'package main\n')
    p.put('source_windows.go', 'package main\n')
    p.put('tags.go', '//go:build enterprise\n\npackage main\n')
    p.put('cgo.go', 'package main\nimport "C"\n')
    p.put('cmd/worker/main.go', 'package main\nfunc main(){}\n')
    p.put('pkg/nested/go.mod', 'module example.test/nested\n\ngo 1.22\n')
    p.put('pkg/nested/lib.go', 'package nested\n')
    const probe = await p.go<Probe>('probe')
    expect(probe.modules).toEqual(['', 'pkg/nested'])
    await p.configure({ sdk: home, env, tags: 'enterprise' })
    const [main, nested] = await p.sync()
    expect(main).toMatchObject({
      path: 'example.test/main',
      version,
      goVersion: '1.22',
      toolchain: 'go1.22.5',
    })
    expect(main.packages.map((p) => p.dir)).toEqual(['', 'cmd/worker'])
    expect(main.packages[0].files).toEqual(expect.arrayContaining(['source_linux.go', 'tags.go']))
    expect(main.packages[0].ignored).toEqual(expect.arrayContaining(['source_windows.go', 'cgo.go']))
    expect(nested.packages[0].files).toEqual(['pkg/nested/lib.go'])
    await p.configure({
      sdk: join(home, 'bin', process.platform === 'win32' ? 'go.exe' : 'go'),
      env: { ...env, GOOS: 'windows' },
    })
    const [windows] = await p.sync()
    expect(windows.packages[0].files).toContain('source_windows.go')
    expect(windows.packages[0].ignored).toEqual(expect.arrayContaining(['source_linux.go', 'tags.go']))
    rmSync(join(p.dir, 'pkg/nested/go.mod'))
    expect((await p.go<Probe>('probe')).modules).toEqual([''])
    expect((await p.sync())[0].packages.map((p) => p.dir)).toContain('pkg/nested')
    await expect(p.configure({ env: { GOFLAGS: '-mod=mod' } })).rejects.toThrow()
  } finally {
    await p.close()
  }
})

test('Workspace use and replace, local dependencies, GOWORK=off and independent modules', async () => {
  const p = project()
  try {
    p.put(
      'go.work',
      'go 1.22\n\ntoolchain go1.22.6\n\nuse (\n ./app\n ./lib\n)\n\nreplace example.test/extra => ./work-lib\n',
    )
    p.put(
      'app/go.mod',
      'module example.test/app\n\ngo 1.22\n\nrequire example.test/extra v1.0.0\n\nreplace example.test/extra => ../module-lib\n',
    )
    p.put('app/app.go', 'package app\nimport _ "example.test/extra"\nimport _ "example.test/lib"\n')
    for (const [folder, path] of [
      ['lib', 'lib'],
      ['work-lib', 'extra'],
      ['module-lib', 'extra'],
    ]) {
      p.put(folder + '/go.mod', 'module example.test/' + path + '\n\ngo 1.22\n')
      p.put(folder + '/lib.go', 'package lib\n')
    }
    await p.go('trust')
    const initial = await p.go<Probe>('probe')
    expect(initial.works).toEqual(['go.work'])
    const [app, lib, independent] = await p.sync()
    expect(app.workUses).toEqual([join(p.dir, 'app'), join(p.dir, 'lib')])
    expect(lib.work).toBe(join(p.dir, 'go.work'))
    expect(app.toolchain).toBe('go1.22.6')
    expect(app.workReplacements).toEqual(['example.test/extra => ./work-lib'])
    expect(app.dependencies).toMatchObject([
      { path: 'example.test/extra', local: true, vendor: false, dir: join(p.dir, 'work-lib') },
      { path: 'example.test/lib', version: '', local: true, dir: join(p.dir, 'lib') },
    ])
    expect(independent.work).toBe('')
    expect(independent.env.GOWORK).toBe('off')
    p.put('app/app.go', 'package app\nimport _ "example.test/extra"\n')
    await p.configure({ env: { GOWORK: 'off' } })
    const [off] = await p.sync()
    expect(off.work).toBe('')
    expect(off.dependencies).toMatchObject([{ local: true, dir: join(p.dir, 'module-lib') }])
    p.put('go.work', 'go 1.22\n\nuse ./app\n')
    expect((await p.go<Probe>('probe')).stamp).not.toBe(initial.stamp)
    await p.configure({})
    expect((await p.sync())[0].workUses).toEqual([join(p.dir, 'app')])
  } finally {
    await p.close()
  }
})

test('Missing private dependencies, proxy fallback, automatic download, cache reuse, vendor and redaction', async () => {
  const p = project()
  try {
    const proxy = goProxy(p.home)
    const env = {
      GOPROXY: pathToFileURL(join(p.home, 'empty')).href + ',' + proxy + '|off',
      GOPRIVATE: 'example.test',
      GONOPROXY: 'none',
      GONOSUMDB: 'example.test',
      GOMODCACHE: join(p.home, 'cache'),
      GOPATH: join(p.home, 'path'),
      GOSUMDB: 'sum.golang.org',
    }
    const manifest =
      'module example.test/app\n\ngo 1.22\n\nrequire example.test/alias v1.0.0\n\nreplace example.test/alias v1.0.0 => example.test/remote v1.0.0\n'
    p.put('go.mod', manifest)
    p.put(
      'use.go',
      'package app\nimport "example.test/alias"\nfunc Message() string { return remote.Greeting() }\n',
    )
    await p.go('trust')
    await p.configure({ env, autoDownload: false })
    const failure = await p.go('sync')
    expect(failure.status).toBe('failed')
    expect(failure.model.problems).toMatchObject([{ path: 'use.go', line: 2, column: 8 }])
    expect(existsSync(join(p.dir, 'go.sum'))).toBeFalsy()
    await p.configure({ env })
    const [app] = await p.sync()
    expect(app.env).toMatchObject(env)
    const module = join(env.GOMODCACHE, 'example.test/remote@v1.0.0')
    expect(app.dependencies).toMatchObject([
      {
        path: 'example.test/alias',
        version: 'v1.0.0',
        replace: 'example.test/remote@v1.0.0',
        local: false,
        vendor: false,
        dir: module,
      },
    ])
    expect(readFileSync(join(module, 'hello.go'), 'utf8')).toContain('func Greeting()')
    expect(readFileSync(join(p.dir, 'go.mod'), 'utf8')).toBe(manifest)
    expect(readFileSync(join(p.dir, 'go.sum'), 'utf8')).toContain('example.test/remote v1.0.0 h1:')
    rmSync(join(p.home, 'proxy'), { recursive: true })
    const cached = await p.go('sync')
    expect(cached.status).toBe('success')
    expect(cached.log.join('')).not.toContain('download')
    expect(cached.model.problems).toEqual([])
    expect(cached.model.modules[0].dependencies).toEqual(app.dependencies)
    expect((await p.go('run', { action: 'vendor', path: '' })).status).toBe('success')
    const [vendor] = await p.sync()
    expect(vendor.vendor).toBeTruthy()
    expect(vendor.dependencies).toMatchObject([
      { vendor: true, local: false, dir: join(p.dir, 'vendor/example.test/alias') },
    ])
    const before = await p.go<Probe>('probe')
    const mods = 'vendor/modules.txt'
    p.put(mods, readFileSync(join(p.dir, mods), 'utf8') + '\n')
    expect((await p.go<Probe>('probe')).stamp).not.toBe(before.stamp)
    await p.configure({
      env: {
        ...env,
        GOPROXY: 'https://user:private-pass@invalid.invalid/proxy?auth=secret-value,direct',
      },
    })
    const result = await p.go('sync')
    const log = await p.go('run', { action: 'env', path: '' })
    expect(JSON.stringify([result, log])).not.toMatch(/private-pass|secret-value/)
    expect(result.model.modules[0].env.GOPROXY).toBe('https://invalid.invalid/proxy,direct')
  } finally {
    await p.close()
  }
})

test('Install, reuse and switch a private Go SDK and install compatible editor tools', async () => {
  test.skip(
    process.env.FEATHER_GO_INSTALL_IT !== '1',
    'Enable FEATHER_GO_INSTALL_IT=1 for real network downloads',
  )
  const p = project(true)
  try {
    const version = process.env.FEATHER_GO_INSTALL_VERSION || '1.26.5'
    const install = () => p.go('install', { tool: 'sdk', version })
    await expect(p.go('install', { tool: 'sdk', version: '../../not-a-release' })).rejects.toThrow()
    expect((await install()).status).toBe('success')
    const status = await p.go<Status>('sdk')
    const selected = status.sdks.find(
      (s) => s.version === 'go' + version && s.home.startsWith(p.config),
    )!
    expect(selected).toBeTruthy()
    const timestamp = statSync(join(selected.home, 'VERSION')).mtimeMs
    expect((await install()).log).toEqual([])
    expect(statSync(join(selected.home, 'VERSION')).mtimeMs).toBe(timestamp)
    p.put('go.mod', 'module example.test/private\n\ngo 1.22\n')
    p.put('main.go', 'package main\nfunc main(){}\n')
    await p.go('trust')
    await p.configure({ sdk: selected.home, env: { GOTOOLCHAIN: 'local' } })
    const [app] = await p.sync()
    expect(app.version).toBe(selected.version)
    expect(app.env.GOROOT).toBe(selected.home)
    const older = status.sdks.find(
      (sdk) => sdk.version.localeCompare(selected.version, 'en', { numeric: true }) < 0,
    )
    if (older) {
      await p.configure({ sdk: older.home, env: { GOTOOLCHAIN: 'path' }, autoDownload: false })
      p.put('go.mod', 'module example.test/private\n\ngo 1.22\n\ntoolchain ' + selected.version + '\n')
      expect((await p.sync())[0].version).toBe(selected.version)
      p.put('go.mod', 'module example.test/private\n\ngo 1.22\n')
      p.put('go.work', 'go 1.22\n\ntoolchain ' + selected.version + '\n\nuse .\n')
      expect((await p.sync())[0].version).toBe(selected.version)
      await p.configure({ sdk: older.home, env: { GOTOOLCHAIN: 'local' } })
      expect((await p.sync())[0].version).toBe(older.version)
    }
    await p.configure({ sdk: selected.home, env: { GOOS: 'windows', GOARCH: 'amd64' } })
    for (const tool of ['goimports', 'gopls'] as const) {
      const r = await p.go('install', { tool })
      expect(r.status, JSON.stringify(r.log)).toBe('success')
      const file = (await p.go<Status>('sdk'))[tool]!
      expect(file.startsWith(p.config)).toBeTruthy()
      expect(execFileSync('go', ['version', '-m', file], { encoding: 'utf8' })).toContain(
        'golang.org/x/tools',
      )
    }
    await p.configure({ sdk: selected.home, env: { GOTOOLCHAIN: 'local' } })
    await p.sync()
    for (const name of ['missingVariable', '123']) {
      const { issues } = await p.go<{ issues: { message: string }[] }>('query', {
        query: {
          operation: 'diagnostics',
          path: 'main.go',
          text: 'package main\nfunc main(){println(' + name + ')}\n',
        },
      })
      if (name === '123') expect(issues).toEqual([])
      else expect(issues[0].message).toContain(name)
    }
  } finally {
    await p.close()
  }
})
