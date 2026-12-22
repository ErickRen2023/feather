import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// A real file:// GOPROXY. The Go command verifies and unpacks this version
// into its own cache, even with all public network access disabled.
export function goProxy(dir: string) {
  const path = 'example.test/remote'
  const version = 'v1.0.0'
  const source = path + '@' + version
  const root = join(dir, 'proxy')
  const prefix = join(root, path, '@v', version)
  const mod = 'module example.test/remote\n\ngo 1.22\n'
  mkdirSync(join(dir, source), { recursive: true })
  mkdirSync(join(root, path, '@v'), { recursive: true })
  writeFileSync(join(dir, source, 'go.mod'), mod)
  writeFileSync(
    join(dir, source, 'hello.go'),
    'package remote\n\nfunc Greeting() string { return "Hello" }\n',
  )
  writeFileSync(prefix + '.mod', mod)
  writeFileSync(prefix + '.info', JSON.stringify({ Version: version, Time: '2024-01-01T00:00:00Z' }))
  writeFileSync(join(root, path, '@v/list'), version + '\n')
  const files = [source + '/go.mod', source + '/hello.go']
  if (process.platform === 'win32')
    execFileSync('tar', ['-a', '-cf', prefix + '.zip', ...files], { cwd: dir })
  else execFileSync('zip', ['-q', '-X', prefix + '.zip', ...files], { cwd: dir })
  return pathToFileURL(root).href
}
