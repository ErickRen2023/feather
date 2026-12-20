import { test, expect } from '@playwright/test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildBridge, nativeSession } from './desktop'
import { put } from './mavenFixture'
import type { Config, Model, Problem } from '../src/workspace/go'

test.skip(process.env.FEATHER_GO_IT !== '1', 'Set FEATHER_GO_IT=1 with Go tools on PATH')
test.skip(({ browserName }) => browserName !== 'chromium', 'Native bridge only')
test.beforeAll(buildBridge)
test.beforeEach(() => test.setTimeout(120000))

type Run = {
  status: string
  code: number
  log: string[]
  problems: Problem[]
  edits: { path: string; text: string; original: string }[]
}

function project(files: Record<string, string>) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'feather-go-tools-')))
  const root = join(home, 'project space')
  const write = (name: string, text: string) => put(join(root, name), text)
  const read = (path: string) => readFileSync(join(root, path), 'utf8')
  write('go.mod', 'module example.org/site\n\ngo 1.22\n')
  for (const [name, text] of Object.entries(files)) write(name, text)
  const api = nativeSession(root, join(home, 'settings'), {
    ...process.env,
    GOENV: 'off',
    GOPROXY: 'off',
    GOSUMDB: 'off',
    GOTOOLCHAIN: 'local',
  })
  const request = <T>(kind: string, data: object = {}) =>
    api.request<T>('go_action', { request: { kind, ...data } })
  const run = (action: string, path = '', args = '') => request<Run>('run', { action, path, args })
  const sync = async () => {
    await request('trust')
    return (await request<{ model: Model }>('sync')).model
  }
  return {
    root,
    read,
    write,
    request,
    run,
    sync,
    close: () => {
      api.close()
      rmSync(home, { recursive: true, force: true })
    },
  }
}

test('trusted scopes, official formatters, immutable originals and syntax error fallback', async () => {
  const source = 'package app\nfunc   F(  ) int{return 1}\n'
  const p = project({
    'a.go': source,
    'b.go': 'package app\nfunc  G(){}',
    'read_only.go': 'package app\nfunc R( ){}',
    'lib/a.go': source.replace('package app', 'package lib'),
    'lib/a_test.go': 'package lib_test\nfunc  helper(){}',
    'other/go.mod': 'module example.org/other\n\ngo 1.22\n',
    'other/a.go': source,
  })
  try {
    chmodSync(join(p.root, 'read_only.go'), 0o444)
    await expect(p.run('generateModule')).rejects.toThrow()
    await expect(p.request('sync')).rejects.toThrow()
    const format = (path: string, text: string, imports = false) =>
      p.request<{ formatted: string; tool: string }>('format', { path, text, imports })
    expect((await format('a.go', source, true)).tool).toBe('gofmt')
    await p.sync()
    const result = await format(
      'a.go',
      'package app\nimport "log"\nfunc  F(){ fmt.Println(os.Args) }',
      true,
    )
    expect(result.tool).toBe('goimports')
    expect(result.formatted).toContain('"fmt"\n\t"os"')
    expect(result.formatted).not.toContain('"log"')
    await expect(format('a.go', 'package app\nfunc {')).rejects.toThrow()
    await expect(format('read_only.go', source)).rejects.toThrow()
    const pkg = await p.run('fmtPackage')
    expect(pkg.edits.map((e) => e.path).sort()).toEqual(['a.go', 'b.go'])
    const mod = await p.run('fmtModule')
    expect(mod.edits.map((e) => e.path).sort()).toEqual(['a.go', 'b.go', 'lib/a.go', 'lib/a_test.go'])
    expect(mod.edits.find((e) => e.path === 'a.go')).toEqual({
      path: 'a.go',
      text: 'package app\n\nfunc F() int { return 1 }\n',
      original: source,
    })
    expect(p.read('a.go')).toBe(source)
    expect(p.read('other/a.go')).toBe(source)
    await p.request('revoke')
    await expect(p.run('run')).rejects.toThrow()
  } finally {
    p.close()
  }
})

test('vet and compiler locations, multi-main execution, quoted argv, cwd, build output and stop', async () => {
  const p = project({
    'cmd/one/main.go':
      'package main\nimport ("fmt";"os")\nfunc main(){ d,_:=os.Getwd();fmt.Println(d,os.Args[1],os.Getenv("FLAG"),value) }\n',
    'cmd/one/helper.go': 'package main\nconst value = 42\n',
    'cmd/two/main.go':
      'package main\nimport("fmt";"time")\nfunc main(){fmt.Println("running");time.Sleep(time.Minute)}\n',
    'internal/a.go': 'package internal\nimport "fmt"\nfunc Bug(){fmt.Printf("%d","err")}\n',
  })
  try {
    const model = await p.sync()
    expect(model.modules[0].packages.filter((e) => e.main).map((e) => e.dir)).toEqual([
      'cmd/one',
      'cmd/two',
    ])
    expect((await p.run('vetPackage', 'cmd/one/main.go')).code).toBe(0)
    const bad = await p.run('vetModule')
    expect(bad.problems[0]).toMatchObject({ path: 'internal/a.go', line: 3, column: 24 })
    p.write('internal/a.go', 'package internal\nfunc Bug(){}\n')
    expect((await p.run('vetModule')).problems).toEqual([])
    const config = await p.request<Config>('settings')
    config.run = {
      cwd: '.',
      output: 'my app',
      args: '"hello world"',
      env: 'FLAG=green\nAPI_TOKEN=never-show-this',
      toolArgs: '-trimpath',
    }
    await p.request('configure', { config })
    const run = await p.run('run', 'cmd/one')
    expect(run.log.join('\n')).toContain(p.root + ' hello world green 42')
    expect(run.log.join('\n')).not.toContain('never-show-this')
    expect((await p.run('build', 'cmd/one')).code).toBe(0)
    expect(existsSync(join(p.root, 'my app'))).toBe(true)
    p.write('cmd/one/helper.go', 'package main\nconst value = missing\n')
    expect((await p.run('build', 'cmd/one')).problems[0]).toMatchObject({
      path: 'cmd/one/helper.go',
      line: 2,
      column: 15,
    })
    config.run.cwd = ''
    await p.request('configure', { config })
    const running = p.run('run', 'cmd/two')
    await expect.poll(async () => p.request<string[]>('logs'), { timeout: 30000 }).toContain('running')
    await expect(p.run('version')).rejects.toThrow()
    await p.request('stop')
    expect((await running).status).toBe('cancelled')
    expect((await p.run('version')).log.join('\n')).toContain('go version go')
    expect((await p.run('custom', '', 'go list ./cmd/...')).log).toContain('example.org/site/cmd/two')
    await expect(p.run('custom', '', 'go env -w GOPROXY=off')).rejects.toThrow()
  } finally {
    p.close()
  }
})

test('manual module operations, generate file/package/module, missing tools and model refresh', async () => {
  const gen = (file: string) => 'package lib\n//go:generate sh -c "echo package lib > ' + file + '.go"\n'
  const p = project({
    'go.mod':
      'module example.org/site\n\ngo 1.22\n\nrequire example.org/unused v0.0.0\nreplace example.org/unused => ./unused\n',
    'unused/go.mod': 'module example.org/unused\n\ngo 1.22\n',
    'lib/a.go': gen('first'),
    'lib/b.go': gen('second'),
    'other/c.go': gen('third'),
  })
  try {
    await p.sync()
    expect((await p.request<Run>('sync')).log.join(' ')).not.toContain('go mod download')
    expect(p.read('go.mod')).toContain('require')
    expect(existsSync(join(p.root, 'lib/first.go'))).toBe(false)
    for (const action of ['download', 'verify', 'tidy', 'vendor']) {
      const r = await p.run(action)
      expect(r.status, r.log.join('\n')).toBe('success')
    }
    expect(p.read('go.mod')).not.toContain('require')
    expect((await p.run('generateFile', 'lib/a.go')).code).toBe(0)
    expect(p.read('lib/first.go')).toContain('package lib')
    expect(existsSync(join(p.root, 'lib/second.go'))).toBe(false)
    expect((await p.run('generatePackage', 'lib')).code).toBe(0)
    expect(p.read('lib/second.go')).toContain('package lib')
    expect(existsSync(join(p.root, 'other/third.go'))).toBe(false)
    expect((await p.run('generateModule')).code).toBe(0)
    expect((await p.sync()).modules[0].packages.flatMap((pkg) => pkg.files)).toContain('other/third.go')
    p.write('lib/a.go', 'package lib\n//go:generate missing-feather-generator-xyz\n')
    const missing = await p.run('generateFile', 'lib/a.go')
    expect(missing.status).toBe('failed')
    expect(missing.log.join('\n')).toContain('missing-feather-generator-xyz')
    p.write('go.work', 'go 1.22\nuse (\n .\n ./unused\n)\n')
    await p.sync()
    expect((await p.run('syncWork')).status).toBe('success')
  } finally {
    p.close()
  }
})
