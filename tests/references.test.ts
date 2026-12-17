import { beforeAll, describe, it, expect } from 'vitest'
import { prepareParser } from '../src/language/parsers'
import { ScriptService } from '../src/language/typescript'
import { indexText, ProjectIndex } from '../src/language/indexer'
import { pluginFor } from '../src/language/plugins'
import { declaredSymbol } from '../src/language/references'
import { absolutePath } from '../src/workspace/copy'
import { relatedLocations } from '../src/language/related'

beforeAll(async () => {
  await Promise.all(['py', 'js', 'java', 'go', 'rs', 'cpp'].map(prepareParser))
})

describe('copy reference via the registered language plugin', () => {
  it.each([
    ['src/file.ts', 'export class Service { start(){} }', 'src/file.ts#Service.start'],
    [
      'pkg/service.py',
      'class Service:\n    def start(self):\n        pass',
      'pkg.service.Service.start',
    ],
    ['pkg/__init__.py', 'def start():\n    pass', 'pkg.start'],
    [
      'src/Service.java',
      'package org.app;\nclass Service { public void start(final String id, int delay) {} }',
      'org.app.Service#start',
    ],
    [
      'src/Server.java',
      'package org.app;\nclass Server { class Task { void start(@Size(2) String id,\n Map<String, Integer> options) {} }}',
      'org.app.Server.Task#start',
    ],
    ['server.go', 'package api\n type Server struct{}\nfunc (s *Server) start(){}', 'api.Server.start'],
    ['src/api/mod.rs', 'impl Server { fn start(&self){} }', 'crate::api::Server::start'],
    ['src/lib.rs', 'mod net { impl<T> Server<T> { fn start(&self){} } }', 'crate::net::Server::start'],
    ['api/server.cpp', 'namespace api { struct Server { void start() {} }; }', 'api::Server::start'],
    ['server.cpp', 'void api::Server::start(int port) {}', 'api::Server::start'],
    ['server.c', 'void start(void) {}', 'start'],
    ['App.kt', 'package dev.app\nclass App {\n fun start() {}\n}', 'dev.app.App.start'],
    [
      'App.php',
      '<?php\nnamespace App\\Net;\nclass Server {\n public function start() {}\n}',
      String.raw`App\Net\Server::start`,
    ],
  ])('%s', (path, text, expected) => {
    const pos = text.indexOf('start') + 2
    const symbol =
      indexText(path, text).symbols.find((s) => s.from <= pos && pos < s.to) ??
      declaredSymbol(path, text, pos)
    expect(symbol).toBeDefined()
    const provider = pluginFor(path)!.references
    expect(provider.reference({ symbol: symbol!, text })).toBe(expected)
    expect(provider.lineLocation({ path, line: 7, endLine: 9 })).toBe(path + ':7-9')
  })
  it('keeps the full Java signature as a separate copy option', () => {
    const text =
      'package org.app;\nclass Server { class Task { void start(@Size(2) String id,\n Map<String, Integer> options) {} }}'
    const path = 'Server.java'
    const symbol = indexText(path, text).symbols.find((s) => s.name === 'start')!
    expect(pluginFor(path)!.references.reference({ symbol, text, withSignature: true })).toEqual(
      'org.app.Server.Task#start(String, Map<String,Integer>)',
    )
  })
  it('does not invent an identifier at a random position', () => {
    expect(declaredSymbol('App.kt', ' // here', 4)).toBeUndefined()
    expect(declaredSymbol('App.kt', 'fun test() { return }', 16)).toBeUndefined()
  })
})
it('pairs a header with its implementation and a Python source with its test', () => {
  const index = new ProjectIndex()
  for (const path of ['math.cpp', 'math.hpp', 'tests/test_math.py', 'math.py', 'math.test.ts'])
    index.update(path, '')
  expect(relatedLocations(index, 'math.cpp', 0, 'files').map((h) => h.path)).toEqual(['math.hpp'])
  expect(relatedLocations(index, 'math.py', 0, 'files').map((h) => h.path)).toEqual([
    'tests/test_math.py',
  ])
  expect(relatedLocations(index, 'tests/test_math.py', 0, 'symbols')).toEqual([])
})
it('pairs an interface method with its TypeScript implementation without listing it again as a reference', () => {
  const index = new ProjectIndex()
  const spec = 'export interface Runner { run(): void }'
  const impl = "import type { Runner } from './api'\nexport class Job implements Runner { run(){} }"
  index.update('api.ts', spec)
  index.update('job.ts', impl)
  const hits = relatedLocations(
    index,
    'api.ts',
    spec.indexOf('run'),
    'symbols',
    new ScriptService(index.contents),
  )
  const matches = hits.filter((h) => h.path === 'job.ts' && h.from === impl.indexOf('run()'))
  expect(matches).toHaveLength(1)
  expect(matches[0].relation).toBe('related.implementation')
})

describe('absolute paths from canonical desktop roots', () => {
  it.each([
    ['/Users/test/feather', 'tools/main.go', '/Users/test/feather/tools/main.go'],
    ['/', 'main.ts', '/main.ts'],
    ['C:\\repo', 'src/a.java', 'C:\\repo\\src\\a.java'],
    ['\\\\?\\C:\\repo', 'src/a.java', 'C:\\repo\\src\\a.java'],
    ['\\\\?\\UNC\\server\\app', 'src/file', '\\\\server\\app\\src\\file'],
  ])('%s', (root, path, expected) => expect(absolutePath(root, path)).toBe(expected))
})
