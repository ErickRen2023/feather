import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Module, Query, Result } from '../src/workspace/go'
import { buildBridge, nativeSession } from './desktop'
import { goProxy } from './go-proxy'

test.skip(process.env.FEATHER_GO_IT !== '1', 'Set FEATHER_GO_IT=1 with go and gopls on PATH')
test.skip(({ browserName }) => browserName !== 'chromium', 'Native bridge only')
test.beforeAll(buildBridge)

function project(files: Record<string, string>, rootModule = true) {
  test.setTimeout(150_000)
  const home = mkdtempSync(join(tmpdir(), 'feather-go-'))
  const folder = join(home, '中文 workspace')
  const env = {
    ...process.env,
    GOTOOLCHAIN: 'local',
    GOWORK: 'auto',
    GOENV: 'off',
    GOFLAGS: '',
    GOPROXY: 'off',
    GONOPROXY: 'none',
    GOMODCACHE: join(home, 'mod'),
    GOSUMDB: 'off',
  }
  function put(path: string, text: string) {
    const file = join(folder, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  if (rootModule && !files['go.mod']) put('go.mod', 'module example.org/app\n\ngo 1.22\n')
  for (const [path, text] of Object.entries(files)) put(path, text)
  const native = nativeSession(folder, join(home, 'settings'), env)
  function request<T>(kind: string, data = {}) {
    return native.request<T>('go_action', { request: { kind, ...data } })
  }
  function query(operation: Query['operation'], path: string, data = {}) {
    return request<Required<Result>>('query', { query: { operation, path, ...data } })
  }
  function navigate(
    operation: Query['operation'],
    path: string,
    text: string,
    token: string,
    data = {},
  ) {
    const pos = text.indexOf(token)
    expect(pos, token).toBeGreaterThanOrEqual(0)
    return query(operation, path, { text, pos, ...data }).then((r) => r.targets)
  }
  async function sync(config = {}) {
    await request('trust')
    await request('configure', { config: { autoDownload: false, ...config } })
    const result = await request<{ status: string; model: { modules: Module[] } }>('sync')
    expect(result.status, JSON.stringify(result.model)).toBe('success')
    return result.model.modules
  }
  async function close() {
    await request('close')
    native.close()
    rmSync(home, { recursive: true, force: true })
  }
  return { folder, home, env, put, sync, query, navigate, close }
}

test('gopls provides editor suggestions, documentation and signatures from unsaved text', async () => {
  const f = project({ 'main.go': 'package app\n' })
  try {
    await f.sync()
    const text = 'package app\nimport "strings"\nfunc Upper() { _ = strings.ToUpper("hey") }'
    const query = (operation: Query['operation'], source: string, pos: number) =>
      f.query(operation, 'main.go', { text: source, pos }).then((v) => JSON.stringify(v.result))
    const pos = text.indexOf('ToUpper') + 3
    expect(await query('completion', text.slice(0, pos) + ' }', pos)).toContain('ToUpper')
    expect(await query('hover', text, pos)).toContain('ToUpper')
    expect(await query('signatureHelp', text.replace('"hey"', ''), text.indexOf('"hey"'))).toContain(
      'string',
    )
    expect(await query('documentHighlight', text, pos)).toContain('range')
  } finally {
    await f.close()
  }
})

test('gopls validates the latest unsaved snapshots and organizes imports using UTF-16 positions', async () => {
  const main = 'package app\nimport "fmt"\nfunc Run() { fmt.Println("🍊", Number) }\n'
  const pair = 'package app\nconst Number = 42\n'
  const f = project({
    'main.go': main,
    'pair.go': pair,
    'other/other.go': 'package other\nimport "example.org/app"\nfunc Test() { app.Run() }\n',
  })
  try {
    await f.sync()
    const issues = (text: string, buffers = {}) =>
      f.query('diagnostics', 'main.go', { text, buffers }).then((r) => r.issues)
    expect(await issues(main)).toEqual([])
    const broken = main.replace('Number', '未知变量')
    const bad = await issues(broken)
    expect(bad).toHaveLength(1)
    expect(bad[0]).toMatchObject({
      severity: 'error',
      from: broken.indexOf('未知变量'),
      to: broken.indexOf('未知变量') + 4,
    })
    expect(bad[0].message).toContain('undefined')
    expect(await issues(broken, { 'pair.go': pair.replace('Number', '未知变量') })).toEqual([])
    expect(await issues(broken)).toHaveLength(1)
    for (const [source, pattern] of [
      ['func Broken( {', /expected|missing/],
      ['func Run() { unused := 7 }', /not used/],
      ['import "math"\nfunc Run() {}', /not used/],
      ['func Run() { var _ int = "a" }', /cannot use/],
      ['func Run() { Run(1) }', /too many arguments/],
      ['import _ "example.org/nonexistent"\nfunc Run() {}', /could not import|no required module/],
      ['import _ "example.org/app/other"\nfunc Run() {}', /cycle/],
    ] as const) {
      const result = await issues('package app\n' + source + '\n')
      expect(result.map((d) => d.message).join('\n'), source).toMatch(pattern)
    }
    expect(await issues(main)).toEqual([])
    const source = main.replace('"fmt"', '"os"')
    const { formatted } = await f.query('organize', 'main.go', { text: source })
    expect(formatted).toContain('import "fmt"')
    expect(formatted).not.toContain('"os"')
    expect(formatted).toContain('🍊')
    expect(readFileSync(join(f.folder, 'main.go'), 'utf8')).toBe(main)
  } finally {
    await f.close()
  }
})

test('gopls navigates implicit interface implementations, pointer method sets, shadowing and promoted members', async () => {
  const iface = 'package app\ntype Payment interface { Pay(n int) error }\n'
  const ali = 'package app\ntype Ali struct{}\nfunc (a *Ali) Pay(n int) error { return nil }\n'
  const card = 'package cards\ntype Card struct{}\nfunc (a Card) Pay(n int) error { return nil }\n'
  const base = 'package app\ntype Base struct { ID int }\nfunc (b *Base) Name() string { return "ok" }\n'
  const use =
    'package app\ntype Middle struct { *Base }\ntype User struct { Middle }\nfunc Read(u User) { println("🌿", u.ID, u.Name()) }\n'
  const f = project({
    'pay.go': iface,
    'ali.go': ali,
    'cards/pay.go': card,
    'base.go': base,
    'use.go': use,
  })
  try {
    await f.sync()
    for (const token of ['Payment', 'Pay(n']) {
      const targets = await f.navigate('implementation', 'pay.go', iface, token)
      expect(targets.map((t) => t.path).sort()).toEqual(['ali.go', 'cards/pay.go'])
      for (const target of targets) {
        const source = target.path === 'ali.go' ? ali : card
        const value = source.slice(target.from, target.to)
        expect(value).toBe(token === 'Payment' ? (source === ali ? 'Ali' : 'Card') : 'Pay')
      }
    }
    for (const [path, source] of [
      ['ali.go', ali],
      ['cards/pay.go', card],
    ]) {
      const reverse = await f.navigate('implementation', path, source, 'Pay(n')
      expect(reverse).toEqual([
        expect.objectContaining({ path: 'pay.go', from: iface.indexOf('Pay(n') }),
      ])
    }
    const invalid = await f.query('diagnostics', 'ali.go', { text: ali + 'var _ Payment = Ali{}\n' })
    expect(invalid.issues[0].message).toContain('pointer receiver')
    expect(
      (await f.query('diagnostics', 'ali.go', { text: ali + 'var _ Payment = &Ali{}\n' })).issues,
    ).toEqual([])
    for (const token of ['ID', 'Name']) {
      const targets = await f.navigate('definition', 'use.go', use, token)
      expect(targets).toEqual([expect.objectContaining({ path: 'base.go', from: base.indexOf(token) })])
    }
    const refs = await f.navigate('references', 'base.go', base, 'ID')
    expect(refs).toContainEqual(expect.objectContaining({ path: 'use.go', from: use.indexOf('ID') }))
    const shadow = use.replace('Middle }', 'Middle; ID string }')
    expect(await f.navigate('definition', 'use.go', shadow, 'ID,')).toEqual([
      expect.objectContaining({ path: 'use.go', from: shadow.indexOf('ID string') }),
    ])
    const ambiguous = use.replace('Middle }', 'Middle; Second }') + 'type Second struct { *Base }\n'
    const problem = await f.query('diagnostics', 'use.go', { text: ambiguous })
    expect(problem.issues.some((d) => d.message.includes('ambiguous selector'))).toBe(true)
    expect(await f.navigate('definition', 'use.go', ambiguous, 'ID,')).toEqual([])
  } finally {
    await f.close()
  }
})

test('SDK and resolved dependency sources open lazily, preserve navigation and honor workspace, replace and vendor', async () => {
  const main = 'package main\nimport ("example.org/lib"; "fmt")\nfunc main(){fmt.Println(lib.Hello())}\n'
  const lib =
    'package lib\nfunc Hello() string { return Greeting() }\nfunc Greeting() string { return "hello" }\n'
  const f = project({
    'go.mod':
      'module example.org/app\ngo 1.22\nrequire example.org/lib v1.2.3\nreplace example.org/lib => ./lib\n',
    'main.go': main,
    'lib/go.mod': 'module example.org/lib\ngo 1.22\n',
    'lib/say.go': lib,
  })
  try {
    const [app] = await f.sync()
    const roots = (await f.query('children', '')).entries
    expect(roots[0].name).toContain(app.version)
    expect(roots[1].name).toBe('Go Modules')
    const sdk = (await f.query('children', roots[0].path)).entries
    const fmt = sdk.find((e) => e.name === 'fmt')!
    expect(fmt.folder).toBe(true)
    const print = (await f.query('children', fmt.path)).entries.find((e) => e.name === 'print.go')!
    const printSource = (await f.query('open', print.path)).targets[0].text!
    expect(printSource).toContain('func Println(')
    await expect(f.query('open', fmt.path + '/../fmt/print.go')).rejects.toThrow()
    await expect(f.query('open', fmt.path + '/README.md')).rejects.toThrow()
    const packageTargets = await f.navigate('definition', 'main.go', main, 'fmt"')
    expect(packageTargets.some((t) => t.path === print.path)).toBe(true)
    const line = printSource.split('\n').indexOf('package fmt') + 1
    expect(packageTargets.find((t) => t.path === print.path)).toMatchObject({
      label: 'fmt/print.go:' + line + ':1',
      preview: 'package fmt',
      line,
      column: 1,
    })
    const [println] = await f.navigate('definition', 'main.go', main, 'Println')
    expect(println.path).toBe(print.path)
    expect(println.text?.slice(println.from, println.to)).toBe('Println')
    const [inner] = await f.navigate('definition', println.path, println.text!, 'Fprintln(os.Stdout')
    expect(inner.text?.slice(inner.from, inner.to)).toBe('Fprintln')
    const http =
      'package main\nimport "net/http"\nfunc main(){ var c http.Client; c.Do(nil); _ = c.Timeout }\n'
    for (const token of ['Client', 'Do', 'Timeout']) {
      const [decl] = await f.navigate('definition', 'main.go', http, token)
      expect(decl.path).toContain('/net/http/client.go')
      expect(decl.text?.slice(decl.from, decl.to)).toBe(token)
    }
    const local = (await f.query('children', roots[1].path)).entries
    expect(local).toHaveLength(1)
    expect(local[0].name).toContain('example.org/lib@v1.2.3 → ./lib')
    expect(local[0].detail).toContain(join('中文 workspace', 'lib'))
    if (process.platform !== 'win32') {
      symlinkSync(join(f.folder, 'main.go'), join(f.folder, 'lib', 'outside.go'))
      await expect(f.query('open', local[0].path + '/outside.go')).rejects.toThrow()
      rmSync(join(f.folder, 'lib', 'outside.go'))
    }
    const say = (await f.query('children', local[0].path)).entries.find((e) => e.name === 'say.go')!
    expect((await f.query('open', say.path)).targets[0]).toEqual({ path: 'lib/say.go', from: 0, to: 0 })
    const hello = () => f.navigate('definition', 'main.go', main, 'Hello')
    expect((await hello())[0].path).toBe('lib/say.go')
    f.put('go.work', 'go 1.22\nuse (\n.\n./lib\n)\n')
    const workspace = await f.sync()
    expect(workspace.every((m) => m.work.endsWith('go.work'))).toBe(true)
    expect((await hello())[0].path).toBe('lib/say.go')
    execFileSync('go', ['mod', 'vendor'], { cwd: f.folder, env: { ...f.env, GOWORK: 'off' } })
    await f.sync({ env: { GOWORK: 'off' } })
    const vendor = (await f.query('children', roots[1].path)).entries
    expect(vendor[0].name).toContain('(vendor)')
    expect(vendor[0].detail).toContain(join('vendor', 'example.org', 'lib'))
    await expect(f.query('open', say.path)).rejects.toThrow()
    const [vendored] = await hello()
    expect(vendored.path).toBe(vendor[0].path + '/say.go')
    expect(vendored.text).toBe(lib)
    const [greeting] = await f.navigate('definition', vendored.path, vendored.text!, 'Greeting')
    expect(greeting.path).toBe(vendored.path)
    expect(greeting.from).toBe(lib.lastIndexOf('Greeting'))
  } finally {
    await f.close()
  }
})

test('switching between nested and sibling modules with GOWORK=auto keeps their builds independent', async () => {
  const names = ['api', 'web', 'api/jobs']
  const files: Record<string, string> = {}
  for (const name of names) {
    files[name + '/go.mod'] = 'module example.org/' + name + '\ngo 1.22\n'
    files[name + '/main.go'] =
      'package main\nimport "example.org/' +
      name +
      '/platform"\nfunc main(){ println(platform.System) }\n'
    for (const platform of ['windows', 'linux']) {
      files[name + '/platform/os_' + platform + '.go'] =
        'package platform\nconst System = "' + name + '@' + platform + '"\n'
    }
  }
  const f = project(files, false)
  try {
    await f.sync({ env: { GOWORK: 'auto', GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0' } })
    for (const name of [...names, ...names]) {
      const path = name + '/main.go'
      const targets = await f.navigate('definition', path, files[path], 'System')
      expect(targets).toEqual([
        expect.objectContaining({
          path: name + '/platform/os_windows.go',
          preview: 'const System = "' + name + '@windows"',
        }),
      ])
    }
  } finally {
    await f.close()
  }
})

test('navigation follows external packages into the active module cache and stops after the import is removed', async () => {
  const main = 'package app\nimport "example.test/facade"\nvar _ = facade.Welcome()\n'
  const f = project({
    'go.mod':
      'module example.org/app\ngo 1.22\nrequire example.test/remote v1.0.0 // indirect\nrequire example.test/facade v0.0.0\nreplace example.test/facade => ../facade\n',
    'remote.go': main,
    '../facade/go.mod': 'module example.test/facade\ngo 1.22\nrequire example.test/remote v1.0.0\n',
    '../facade/api.go':
      'package facade\nimport "example.test/remote"\nfunc Welcome() string { return remote.Greeting() }\n',
  })
  try {
    const env = {
      GOMODCACHE: join(f.home, 'mod'),
      GOPROXY: goProxy(f.home),
      GONOPROXY: 'none',
      GOSUMDB: 'off',
    }
    if (process.platform !== 'win32') {
      const alias = join(f.home, 'cache-alias')
      mkdirSync(env.GOMODCACHE, { recursive: true })
      symlinkSync(env.GOMODCACHE, alias)
      env.GOMODCACHE = alias
    }
    await f.sync({ autoDownload: true, env })
    const modules = (await f.query('children', 'go:/modules')).entries
    expect(modules).toHaveLength(2)
    const remote = modules.find((e) => e.name === 'example.test/remote@v1.0.0')!
    const library = (await f.query('children', remote.path)).entries
    const [facade] = await f.navigate('definition', 'remote.go', main, 'Welcome')
    expect(facade.path).toMatch(/^go:\/modules\/.+\/api\.go$/)
    expect(facade.text?.slice(facade.from, facade.to)).toBe('Welcome')
    const [decl] = await f.navigate('definition', facade.path, facade.text!, 'Greeting')
    expect(decl.path).toBe(library.find((e) => e.name === 'hello.go')?.path)
    expect(decl.text?.slice(decl.from, decl.to)).toBe('Greeting')
    const [builtin] = await f.navigate('definition', decl.path, decl.text!, 'string')
    expect(builtin.path).toContain('/builtin/builtin.go')
    expect(builtin.text?.slice(builtin.from, builtin.to)).toBe('string')
    const pkg = await f.navigate('definition', facade.path, facade.text!, 'example.test')
    expect(pkg.some((t) => t.path === decl.path)).toBe(true)
    f.put('remote.go', 'package app\n')
    await f.sync({ env })
    expect((await f.query('children', 'go:/modules')).entries).toEqual([])
    await expect(f.query('open', decl.path)).rejects.toThrow()
  } finally {
    execFileSync('go', ['clean', '-modcache'], {
      cwd: f.folder,
      env: { ...f.env, GOMODCACHE: join(f.home, 'mod') },
    })
    await f.close()
  }
})

test('target platform, architecture, CGO and build tags select both the package files and gopls definitions', async () => {
  const use =
    'package app\nimport "example.org/app/platform"\nvar _ = platform.Platform + platform.Arch + platform.Cgo + platform.Feature\n'
  const f = project({
    'use.go': use,
    'platform/os_darwin.go': 'package platform\nconst Platform = "darwin"\n',
    'platform/os_linux.go': 'package platform\nconst Platform = "linux"\n',
    'platform/os_windows.go': 'package platform\nconst Platform = "windows"\n',
    'platform/cpu_amd64.go': 'package platform\nconst Arch = "amd64"\n',
    'platform/cpu_arm64.go': 'package platform\nconst Arch = "arm64"\n',
    'platform/has_cgo.go': '//go:build cgo\n\npackage platform\nconst Cgo = "on"\n',
    'platform/no_cgo.go': '//go:build !cgo\n\npackage platform\nconst Cgo = "off"\n',
    'platform/special.go': '//go:build special\n\npackage platform\nconst Feature = "on"\n',
    'platform/default.go': '//go:build !special\n\npackage platform\nconst Feature = "off"\n',
  })
  try {
    for (const [GOOS, GOARCH, CGO_ENABLED, tags] of [
      ['linux', 'amd64', '0', 'special'],
      ['windows', 'amd64', '0', ''],
      ['darwin', 'arm64', '1', ''],
    ]) {
      const [m] = await f.sync({ env: { GOOS, GOARCH, CGO_ENABLED }, tags })
      const pkg = m.packages.find((p) => p.dir === 'platform')!
      expect(pkg.ignored).toHaveLength(5)
      for (const [token, file] of [
        ['Platform', 'os_' + GOOS + '.go'],
        ['Arch', 'cpu_' + GOARCH + '.go'],
        ['Cgo', CGO_ENABLED === '1' ? 'has_cgo.go' : 'no_cgo.go'],
        ['Feature', tags ? 'special.go' : 'default.go'],
      ]) {
        const path = 'platform/' + file
        expect(pkg.files).toContain(path)
        const targets = await f.navigate('definition', 'use.go', use, token)
        expect(targets, GOOS + ': ' + token).toEqual([expect.objectContaining({ path })])
      }
      expect((await f.query('diagnostics', 'use.go', { text: use })).issues).toEqual([])
    }
  } finally {
    await f.close()
  }
})

test('gopls restarts after an unexpected exit and attributes the next unsaved snapshot', async () => {
  test.skip(process.platform === 'win32')
  const main = 'package app\nfunc Run(){ Read() }\n',
    lib = 'package app\nfunc Read() {}\n'
  const f = project({ 'main.go': main, 'lib.go': lib })
  try {
    const folder = join(f.home, 'settings/tools/go/bin')
    mkdirSync(folder, { recursive: true })
    const real = execFileSync('/usr/bin/which', ['gopls'], { encoding: 'utf8' }).trim()
    const pid = join(f.home, 'server.pid')
    writeFileSync(
      join(folder, 'gopls'),
      '#!/bin/sh\nif [ "$1" = "serve" ]; then echo $$ > "' + pid + '"; fi\nexec "' + real + '" "$@"\n',
      { mode: 0o755 },
    )
    await f.sync()
    const navigate = async (word: string) => {
      const source = lib.replace('Read', word)
      const hits = await f.navigate('definition', 'main.go', main.replace('Read', word), word, {
        buffers: { 'lib.go': source },
      })
      const from = source.indexOf(word)
      expect(hits).toMatchObject([{ path: 'lib.go', from, to: from + word.length }])
      expect(source.slice(hits[0].from, hits[0].to)).toBe(word)
    }
    await navigate('Read')
    const started = Number(readFileSync(pid, 'utf8'))
    expect(started).toBeGreaterThan(1)
    process.kill(started, 'SIGKILL')
    await expect(async () => navigate('ReadAgain')).toPass({ timeout: 15000 })
    expect(Number(readFileSync(pid, 'utf8'))).not.toBe(started)
  } finally {
    await f.close()
  }
})
