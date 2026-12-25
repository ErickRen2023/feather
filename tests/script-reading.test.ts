import { expect, it } from 'vitest'
import { ScriptService } from '../src/language/typescript'
import { ScriptTypes } from '../src/workspace/scriptTypes'
import { ProjectRegistry } from '../src/workspace/projects'
import type { Storage } from '../src/workspace/storage'
import type { LanguageClient } from '../src/language/client'
import { readFileSync, existsSync } from 'node:fs'

function project(files: Record<string, string>, entry = 'main.ts', real = false) {
  const documents = new Map(
    Object.entries(files).filter(([p]) => !p.includes('node_modules') && files[p].length < 350000),
  )
  const service = new ScriptService(documents)
  const entries = Object.keys(files)
    .filter((p) => !p.includes('node_modules'))
    .map((path) => ({ path, size: files[path].length, folder: false }))
  const registry = new ProjectRegistry(entries)
  const loaded: string[] = []
  const host = {
    name: 'samples',
    entries,
    read: async (p: string) => files[p],
    typeFiles: async (paths: string[]) => {
      const out: Record<string, string> = {}
      for (const p of paths) {
        if (p in files) out[p] = files[p]
        else if (real && p.startsWith('node_modules/') && existsSync(p)) out[p] = readFileSync(p, 'utf8')
      }
      loaded.push(...Object.keys(out))
      return out
    },
  } as Storage
  const update = (key: string, value: string) => {
    documents.set(key, value)
    service.update(key, value)
  }
  const client = {
    update,
    ask: (op: string, path: string, pos: number, focus?: string) => {
      expect(op).toBe('dependencies')
      return service.plan(path, focus, !!pos)
    },
  } as unknown as LanguageClient
  const loader = new ScriptTypes(host, client, registry, update, () => true)
  async function jump(path: string, word: string, target: string, decl: string) {
    await loader.load(path, word)
    const hits = service.locations(path, service.source(path)!.lastIndexOf(word) + 1, false)
    expect(hits.map((h) => h.path)).toContain(target)
    const text = service.source(target)!
    const at = text.indexOf(decl)
    expect(at).toBeGreaterThanOrEqual(0)
    expect(
      hits.some(
        (h) =>
          h.path === target && h.from === at + decl.indexOf(word) && text.slice(h.from, h.to) === word,
      ),
    ).toBe(true)
  }
  return { service, registry, loader, jump, entry, loaded }
}
it('resolves package exports and nested declarations, then follows a transitive import without flattening versions', async () => {
  const base = 'apps/weather/node_modules/cloud',
    main = 'apps/weather/main.ts'
  const lib = base + '/dist/index.d.ts',
    model = base + '/dist/model.d.ts',
    net = base + '/node_modules/remote/index.d.ts'
  const { jump, service, registry } = project(
    {
      [main]: "import {weather} from 'cloud'\nweather().temp()",
      [base + '/package.json']: '{"exports":{".":{"types":"./dist/index.d.ts"}},"version":"2.0.0"}',
      [lib]: 'import {Model} from "./model"; export function weather(): Model',
      [model]: 'import {Source} from "remote"; export interface Model extends Source {}',
      [base + '/node_modules/remote/package.json']: '{"version":"1.0.0","types":"index.d.ts"}',
      [net]: 'export interface Source { temp(): number }',
      'node_modules/remote/index.d.ts': 'export interface Source { temp(): string }',
    },
    main,
  )
  await jump(main, 'weather', lib, 'function weather')
  await jump(lib, 'Model', model, 'interface Model')
  await jump(main, 'temp', net, 'temp()')
  expect(service.locations(lib, service.source(lib)!.indexOf('weather'), true)).toEqual([
    {
      path: main,
      from: service.source(main)!.lastIndexOf('weather'),
      to: service.source(main)!.lastIndexOf('weather') + 7,
    },
  ])
  expect([...registry.dependencies.values()]).toContainEqual(
    expect.objectContaining({ name: 'remote', version: '1.0.0', direct: false }),
  )
})
it('uses real JS source, typesVersions, an unopened large target and TypeScript standard libraries', async () => {
  const { jump } = project({
    'main.ts':
      "import {report} from 'naked'\nimport {next} from 'versioned'\nimport {big} from './big'\nreport(); next(); big(); 'Hi'.toUpperCase()",
    'node_modules/naked/package.json': '{"main":"out.js"}',
    'node_modules/naked/out.js': 'export function report(){}',
    'node_modules/versioned/package.json': '{"types":"index.d.ts","typesVersions":{"*":{"*":["v5/*"]}}}',
    'node_modules/versioned/v5/index.d.ts': 'export function next():number',
    'big.ts': 'export function big(){}\n//' + 'a'.repeat(500001),
  })
  await jump('main.ts', 'report', 'node_modules/naked/out.js', 'function report')
  await jump('main.ts', 'next', 'node_modules/versioned/v5/index.d.ts', 'function next')
  await jump('main.ts', 'big', 'big.ts', 'function big')
  await jump('main.ts', 'toUpperCase', 'tslib:/lib.es5.d.ts', 'toUpperCase(): string')
})
it.each([true, false])('follows the real CodeMirror export with lucide first = %s', async (first) => {
  const imports = [
    "import { Menu } from 'lucide-react'",
    "import { acceptCompletion } from '@codemirror/autocomplete'",
  ]
  const { jump, loaded } = project(
    { 'main.ts': (first ? imports : imports.reverse()).join('\n') + '\nacceptCompletion(null!)' },
    'main.ts',
    true,
  )
  await jump(
    'main.ts',
    'acceptCompletion',
    'node_modules/@codemirror/autocomplete/dist/index.d.ts',
    'const acceptCompletion',
  )
  expect(loaded).toContain('node_modules/lucide-react/dist/lucide-react.d.ts')
  expect(loaded.length).toBeLessThan(250)
})
it('includes the 61st package and reports a missing package instead of returning its import alias', async () => {
  const files: Record<string, string> = { 'main.ts': '' }
  for (let i = 0; i <= 60; i++) {
    files['main.ts'] += 'import {f' + i + '} from "pkg' + i + '"\n'
    files['node_modules/pkg' + i + '/index.d.ts'] = 'export function f' + i + '(): void'
  }
  files['main.ts'] += 'import {absent} from "missing"\nabsent(); f60()'
  const { jump, service, registry } = project(files)
  await jump('main.ts', 'f60', 'node_modules/pkg60/index.d.ts', 'function f60')
  expect(service.locations('main.ts', files['main.ts'].lastIndexOf('absent'), false)).toEqual([])
  expect(service.issues('main.ts').some((i) => i.message.includes('missing'))).toBe(true)
  expect(
    [...registry.dependencies.values()].some((d) => d.name === 'missing' && d.status === 'missing'),
  ).toBe(true)
})
it('loads Node builtins offline', async () => {
  const { jump } = project({ 'main.ts': "import { readFileSync } from 'node:fs'\nreadFileSync('a')" })
  await jump('main.ts', 'readFileSync', 'node_modules/@types/node/fs.d.ts', 'function readFileSync(')
})
it('follows workspace project references with separate configurations', async () => {
  const { jump } = project({
    'tsconfig.json': '{"files":[],"references":[{"path":"./app"},{"path":"./lib"}]}',
    'app/tsconfig.json': '{"references":[{"path":"../lib"}]}',
    'app/main.ts': "import { wind } from '@station/lib'\nwind()",
    'lib/tsconfig.json': '{"compilerOptions":{"composite":true,"outDir":"dist"}}',
    'lib/package.json': '{"name":"@station/lib","types":"dist/index.d.ts"}',
    'lib/src/index.ts': 'export function wind(){return 4}',
  })
  await jump('app/main.ts', 'wind', 'lib/src/index.ts', 'function wind')
})
it('prefers the exported source implementation and can still find the caller from it', async () => {
  const source = 'node_modules/clock/src/index.ts'
  const text = "import { now } from 'clock'\nnow()"
  const { jump, service } = project({
    'main.ts': text,
    'node_modules/clock/package.json': '{"types":"dist/index.d.ts","source":"src/index.ts"}',
    'node_modules/clock/dist/index.d.ts': 'export function now(): number',
    [source]: 'export function now(){return 42}',
  })
  await jump('main.ts', 'now', source, 'function now')
  expect(service.locations(source, service.source(source)!.indexOf('now'), true)).toEqual([
    { path: 'main.ts', from: text.lastIndexOf('now'), to: text.lastIndexOf('now') + 3 },
  ])
})

it('maps Vue 2 and 3 template links, typed props and events through aliases to the exact SFC offsets', async () => {
  const app = 'src/App.vue',
    child = 'ui/ProfileCard.vue',
    main = 'main.ts'
  const files = {
    [main]: "import ProfileCard from '~/ProfileCard.vue'\nconsole.log(ProfileCard)",
    'vite.config.ts': "export default {resolve: {alias: {'~': new URL('./ui',import.meta.url)}}}",
    [app]:
      '<template><profile-card :user-id="user" @save="submit">{{ user }}</profile-card></template>\n<script setup lang="ts">\nimport ProfileCard from "~/ProfileCard.vue"\nimport {submit} from "./api"\nconst user = 42\n</script>',
    [child]:
      '<template>{{userId}}</template>\n<script setup lang="ts">\ndefineProps<{userId: number}>()\nconst emit = defineEmits<{save: [id:number]}>()\n</script>',
    'src/api.ts': 'export function submit() {}',
    'src/Other.vue': '<script>export default { methods: {submit(){}} }</script>',
    'src/Legacy.vue':
      '<template><button @click="submit">{{ title }}</button></template>\n<script>export default {data(){return {title: "x"}}, methods:{submit(){}}}</script>',
  }
  const { service, loader } = project(files, app)
  await loader.load(app)
  function check(
    path: keyof typeof files,
    word: string,
    target: keyof typeof files,
    decl: string,
    token: string,
    last = false,
  ) {
    const from = files[target].indexOf(decl) + decl.indexOf(token)
    const pos = (last ? files[path].lastIndexOf(word) : files[path].indexOf(word)) + 1
    expect(service.locations(path, pos, false), word).toEqual([
      expect.objectContaining({ path: target, from, to: from + token.length }),
    ])
  }
  check(app, 'profile-card', child, '<script', 'script')
  check(app, 'user-id', child, 'userId: number', 'userId')
  check(app, 'save', child, 'save: [id', 'save')
  check(app, 'user"', app, 'const user', 'user')
  check(app, 'submit', 'src/api.ts', 'function submit', 'submit')
  check(main, 'ProfileCard', child, '<script', 'script', true)
  check('src/Legacy.vue', 'title', 'src/Legacy.vue', 'title:', 'title')
  check('src/Legacy.vue', 'submit', 'src/Legacy.vue', 'submit()', 'submit')
  const from = files[app].indexOf('profile-card')
  expect(service.locations(child, files[child].indexOf('<script') + 2, true)).toContainEqual({
    path: app,
    from,
    to: from + 12,
  })
  expect(service.locations('src/api.ts', files['src/api.ts'].indexOf('submit'), true)).toEqual([
    { path: app, from: files[app].indexOf('submit'), to: files[app].indexOf('submit') + 6 },
  ])
})
