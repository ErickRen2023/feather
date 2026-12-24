import { prepareParser } from '../src/language/parsers'
import { beforeAll, describe, it, expect } from 'vitest'
import { ScriptService } from '../src/language/typescript'
import { ProjectIndex } from '../src/language/indexer'

beforeAll(async () => {
  await Promise.all(['py', 'js', 'java', 'go', 'cpp', 'rs'].map(prepareParser))
})

describe('TypeScript worker service', () => {
  const text = "import { load } from './api'\nconst data = load()\ndata.city\n"
  const files = new Map([
    ['src/main.ts', text],
    ['src/api.ts', 'export function load() { return {city: "Seattle", temperature: 30} }'],
  ])
  const service = new ScriptService(files)

  it('resolves an imported call to the source, not the import line', () => {
    const hits = service.locations('src/main.ts', text.indexOf('load()'), false)
    expect(hits).toEqual([{ path: 'src/api.ts', from: 16, to: 20 }])
    expect(service.locations('src/api.ts', 17, true)).toEqual([
      { path: 'src/main.ts', from: text.indexOf('load()'), to: text.indexOf('load()') + 4 },
    ])
    expect(service.issues('src/main.ts')).toEqual([])
  })
  it('keeps both calls on the same line and excludes declarations, re-exports and aliases', () => {
    const calls = "import { greet as hello } from './index'\nhello(); hello()"
    const scripts = new ScriptService(
      new Map([
        ['api.ts', 'export function greet() {}'],
        ['index.ts', "export { greet } from './api'"],
        ['main.ts', calls],
      ]),
    )
    const expected = [calls.indexOf('hello()'), calls.lastIndexOf('hello()')].map((from) => ({
      path: 'main.ts',
      from,
      to: from + 5,
    }))
    expect(scripts.locations('api.ts', 17, true)).toEqual(expected)
    expect(scripts.locations('main.ts', calls.lastIndexOf('hello'), true)).toEqual(expected)
  })
  it('returns only calls to the selected method on a typed receiver', () => {
    const source =
      'class A { run() {} } class B { run() {} }\nconst a = new A(); a.run(); new B().run(); a.run()'
    const scripts = new ScriptService(new Map([['main.ts', source]]))
    expect(scripts.locations('main.ts', source.indexOf('run'), true).map((h) => h.from)).toEqual([
      source.indexOf('a.run') + 2,
      source.lastIndexOf('a.run') + 2,
    ])
  })
  it('infers members across files and uses local standard library types', () => {
    const items = service.complete('src/main.ts', text.indexOf('.city') + 1)
    expect(items.map((i) => i.label)).toEqual(['city', 'temperature'])
    service.update('app.js', 'let x = "hello"; x.')
    expect(service.complete('app.js', 19).some((s) => s.label === 'toUpperCase')).toBe(true)
  })
  it('updates unsaved edits and reports syntax errors', () => {
    service.update('src/api.ts', 'export function load() { return {wind: true} }')
    expect(service.complete('src/main.ts', text.indexOf('.city') + 1).map((i) => i.label)).toEqual([
      'wind',
    ])
    service.update('src/main.ts', 'const a = ;')
    expect(service.issues('src/main.ts').length).toBeGreaterThan(0)
  })
})

describe('project index', () => {
  for (const [suffix, source] of [
    ['py', 'def greet(name):\n    return name\n\ngreet("a")'],
    ['java', 'class Main { void greet() {} void go() { greet(); } }'],
    ['go', 'package main\nfunc greet() {}\nfunc main() { greet() }'],
    ['rs', 'fn greet() {}\nfn main() { greet(); }'],
    ['cpp', 'void greet() {}\nint main() { greet(); }'],
  ])
    it('finds declarations, references and completions in ' + suffix, () => {
      const index = new ProjectIndex(),
        file = 'main.' + suffix
      index.update(file, source)
      expect(index.definitions(file, source.lastIndexOf('greet') + 2)[0]?.from).toBe(
        source.indexOf('greet'),
      )
      expect(index.references(file, source.indexOf('greet'))).toHaveLength(1)
      expect(index.complete(file, source.lastIndexOf('greet') + 3)[0]?.label).toBe('greet')
    })
  it('finds Python declarations in other modules, respects parameter scope', () => {
    const index = new ProjectIndex()
    index.update('one.py', 'from two import double\ndouble(10)')
    index.update('two.py', 'def double(x):\n    return x + x\n\ndef other(x):\n    return x')
    expect(index.definitions('one.py', 24)[0].path).toBe('two.py')
    expect(index.definitions('two.py', 26)[0].from).toBe(11)
    expect(index.references('two.py', 5)).toEqual([{ path: 'one.py', from: 23, to: 29 }])
  })
  for (const [suffix, source] of [
    ['py', 'class A:\n  def ping(self): pass\n  def run(self):\n    self.ping()\n    self.ping()'],
    ['java', 'class A { void ping() {} void run() { ping(); ping(); } }'],
    [
      'go',
      'package main\ntype A struct {}\nfunc (a A) ping() {}\nfunc main() { a := A{}; a.ping(); a.ping() }',
    ],
    ['rs', 'impl A { fn ping(&self) {} fn run(&self) {self.ping(); self.ping();}}'],
    ['cpp', 'class A {public: void ping() {} void run() {this->ping(); this->ping();}};'],
  ])
    it('offers both method calls, including the current one, in ' + suffix, () => {
      const index = new ProjectIndex()
      const file = 'example.' + suffix
      index.update(file, source)
      const calls = Array.from(source.matchAll(/ping/g), (m) => m.index).slice(1)
      for (const pos of [source.indexOf('ping'), source.lastIndexOf('ping')])
        expect(index.references(file, pos).map((h) => h.from)).toEqual(calls)
    })
})

describe('receiver context', () => {
  it('completes Python list methods and Java standard output', () => {
    const index = new ProjectIndex()
    const source = 'items = [1,2,3]\nitems.ap'
    index.update('demo.py', source)
    expect(index.complete('demo.py', source.length).map((c) => c.label)).toEqual(['append'])
    index.update('Demo.java', 'System.out.pr')
    expect(index.complete('Demo.java', 13).map((c) => c.label)).toContain('println')
  })
  it('distinguishes methods of the same name on different classes', () => {
    const index = new ProjectIndex()
    index.update('A.java', 'class A { void get() {} void add() {} }')
    index.update('B.java', 'class B { void get() {} void remove() {} }')
    const call = 'class App { void run(){ A instance = new A(); instance.get(); } }'
    index.update('App.java', call)
    const pos = call.indexOf('get')
    expect(index.definitions('App.java', pos).map((s) => s.path)).toEqual(['A.java'])
    expect(index.complete('App.java', pos).map((s) => s.label)).toEqual(['get', 'add'])
  })
})

describe('Java diagnostics without a local compiler', () => {
  const index = new ProjectIndex()
  const check = (text: string) => {
    index.update('Station.java', text)
    return index.get('Station.java').issues!
  }
  it('marks the incompatible field initializer from #3 at the UTF-16 offset and clears it after fixing', () => {
    const bad = 'class Station { /* 上海 🌏 */ String a = 1; }'
    const from = bad.indexOf('1')
    expect(check(bad)).toEqual([
      {
        from,
        to: from + 1,
        code: 'java.incompatible',
        actual: 'int',
        expected: 'String',
        severity: 'error',
      },
    ])
    expect(check(bad.replace('1', '"1"'))).toEqual([])
  })
  it('reports syntax errors and skips comments, arrays and non-literal expressions', () => {
    expect(check('class Station { int x = ; }')[0]).toHaveProperty('code', 'java.syntax')
    expect(check('class Station { int x = 1 }').length).toBeGreaterThan(0)
    expect(
      check(
        'class Station { /* String a = 1; */ String[] names = {}; String a = 1 + "A", b = null; int n = 1; }',
      ),
    ).toEqual([])
    expect(check('class Station { void run() { boolean x = "no"; } }')).toHaveLength(1)
  })
})

describe('named types in the file structure', () => {
  it('does not mistake a type argument for a self reference', () => {
    const index = new ProjectIndex()
    index.update('Node.java', 'class Holder<T> {} class Node { Holder<Node> value; }')
    const value = index.get('Node.java').symbols.find((s) => s.name === 'value')
    expect(value?.typeRef?.name).toBe('Holder')
  })
  it.each([
    ['Node.java', 'class Node { java.util.List<Node> children; }', 'children'],
    ['Forest.java', 'class Node { Node next; }', 'next'],
    ['tree.go', 'package demo\ntype Node struct { Children []*Node }', 'Children'],
    ['tree.rs', 'struct Node { next: Option<Box<Node>> }', 'next'],
    ['tree.cpp', 'struct Node { Node* next; };', 'next'],
    ['tree.py', 'class Node:\n    next: Node\n', 'next'],
  ])('resolves explicit field types in %s', (path, text, name) => {
    const index = new ProjectIndex()
    index.update(path, text)
    const { symbols } = index.get(path)
    const node = symbols.find((s) => s.name === 'Node' && s.kind === 'class')!
    const prop = symbols.find((s) => s.name === name)
    expect(node).toBeDefined()
    expect(prop?.typeRef).toEqual({ path, from: node.from, to: node.to, name: node.name })
  })
})

describe('TypeScript project snapshots', () => {
  it('resolves real paths, extends, nested projects and changed aliases without a restart', () => {
    const body = 'import { current } from "weather/client"\ncurrent().'
    const config = (target: string) =>
      JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { 'weather/*': [target + '/*'] } } })
    const service = new ScriptService(
      new Map([
        ['tsconfig.json', '{ // JSONC\n "extends":"./base.json", }'],
        ['base.json', config('lib')],
        ['src/main.ts', body],
        ['lib/client.ts', 'export const current=()=>({sunny:1})'],
        ['test/client.ts', 'export const current=()=>({rain:1})'],
        ['app/tsconfig.json', config('../test')],
        ['app/index.ts', body],
      ]),
    )
    const labels = (path: string) => service.complete(path, body.length).map((o) => o.label)
    expect(labels('src/main.ts')).toEqual(['sunny'])
    expect(labels('app/index.ts')).toEqual(['rain'])
    service.update('base.json', config('test'))
    expect(labels('src/main.ts')).toEqual(['rain'])
  })
  it('reads declarations from dependency manifests and provides signature documentation', () => {
    const body = 'import { parse } from "station"\nparse("abc", 2).'
    const service = new ScriptService(
      new Map([
        ['node_modules/station/package.json', '{"types":"types/main.d.ts"}'],
        [
          'node_modules/station/types/main.d.ts',
          '/** Load a reading */\nexport function parse(city:string,n:number): {temp:number}',
        ],
        ['main.ts', body],
      ]),
    )
    expect(service.complete('main.ts', body.length).map((o) => o.label)).toContain('temp')
    expect(service.hover('main.ts', body.lastIndexOf('parse'))).toContain('Load a reading')
    const info = service.signature('main.ts', body.indexOf('2)'))!
    expect(info.label.slice(...info.active!)).toContain('n: number')
  })
})

describe('offline receiver resolution and basic diagnostics', () => {
  it.each([
    [
      'model.cpp',
      'struct User { void save(){} }; struct Report { void save(){} }; void main(){User u; Report r; u.save(); r.save();}',
    ],
    [
      'model.rs',
      'struct User; struct Report; impl User { fn save(&self){} } impl Report { fn save(&self){} } fn main(){let u=User; let r=Report; u.save(); r.save();}',
    ],
  ])('separates methods on distinct owners in %s', (path, text) => {
    const index = new ProjectIndex()
    index.update(path, text)
    expect(index.get(path).issues).toEqual([])
    expect(index.references(path, text.indexOf('save')).map((r) => r.from)).toEqual([
      text.indexOf('u.save') + 2,
    ])
    expect(index.references(path, text.lastIndexOf('save')).map((r) => r.from)).toEqual([
      text.lastIndexOf('save'),
    ])
  })
  it('reports incomplete syntax and primitive Rust type mismatches', () => {
    const index = new ProjectIndex()
    for (const path of ['main.c', 'main.cpp']) {
      index.update(path, 'int main() { int x = ; }')
      expect(index.get(path).issues?.[0].code).toBe('syntax.invalid')
    }
    index.update('main.rs', 'fn main(){let x:i32="hello"; let y:bool=true; let z:u32=42;}')
    expect(index.get('main.rs').issues).toMatchObject([{ expected: 'i32', actual: '&str' }])
  })
})
