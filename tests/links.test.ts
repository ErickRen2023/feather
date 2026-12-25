import { expect, it } from 'vitest'
import { linked } from './reading-fixtures'
import { ProjectIndex } from '../src/language/indexer'
import { prepareParser } from '../src/language/parsers'
import { family } from '../src/language/model'
import { pluginFor } from '../src/language/plugins'
for (const { language, entry, word, files, path, selected, line } of linked)
  it(language + ' resolves a typed use and reverse reference at exact offsets', async () => {
    const i = new ProjectIndex()
    expect(pluginFor(entry)?.id).toBe(language)
    for (const [name, text] of Object.entries(files)) {
      await prepareParser(family(name))
      i.update(name, text)
    }
    const offset = files[entry].lastIndexOf(word)
    const from = files[path].indexOf(selected)
    expect(files[path].slice(0, from).split('\n')).toHaveLength(line)
    expect(i.definitions(entry, offset + 1)).toMatchObject([{ path, from, to: from + selected.length }])
    const refs = i.references(path, from + 1)
    expect(refs).toHaveLength(1)
    expect(refs[0].path).toBe(entry)
    expect(files[entry].slice(refs[0].from, refs[0].to)).toContain(word)
    expect(refs[0].from).toBeLessThanOrEqual(offset)
    expect(refs[0].to).toBeGreaterThanOrEqual(offset + word.length)
    // Removing a declaration must invalidate cached bindings in its callers.
    i.update(path, '')
    expect(i.definitions(entry, offset + 1).some((s) => s.path === path)).toBe(false)
  })

function lookup(files: Record<string, string>, entry: string, word: string) {
  const idx = new ProjectIndex()
  for (const [path, text] of Object.entries(files)) idx.update(path, text)
  return idx
    .definitions(entry, files[entry].lastIndexOf(word) + 1)
    .map(({ path, from, to }) => [path, from, files[path].slice(from, to)])
}
it('resolves file links to their first position, denies escaped paths and skips dynamic shell paths', () => {
  for (const [name, call, word, target] of [
    ['Dockerfile', 'COPY ["read me.txt", "/app"]', 'read', 'read me.txt'],
    ['Dockerfile', 'ADD src/main.py /code/', 'main', 'src/main.py'],
    ['index.html', '<script src="app.js"></script>', 'app', 'app.js'],
    ['main.sh', '. ./lib.sh', 'lib', 'lib.sh'],
    ['main.rb', "require 'lib/weather'", 'weather', 'lib/weather.rb'],
    ['main.lua', 'return require("lib.api")', 'api', 'lib/api.lua'],
    ['main.json', '{"$schema":"schema.json"}', 'schema.json', 'schema.json'],
    ['main.yaml', 'file: ./local.xml', 'local', 'local.xml'],
    ['main.xml', '<xi:include href="src/a.xml"/>', 'src', 'src/a.xml'],
    ['main.scss', '@use "colors";', 'colors', '_colors.scss'],
    ['main.md', '[guide](./lib/notes.md)', 'notes', 'lib/notes.md'],
  ]) {
    expect(lookup({ [name]: call, [target]: 'test' }, name, word), name).toEqual([[target, 0, '']])
  }
  expect(lookup({ 'main.sh': 'source "$DIR/lib.sh"', 'lib.sh': 'echo x' }, 'main.sh', 'lib')).toEqual([])
  expect(lookup({ 'main.md': '[bad](../lib.md)', 'lib.md': '# lib' }, 'main.md', 'lib')).toEqual([])
})
it('disambiguates SQL joins, added columns, quoted names and views without a database', () => {
  const setup = {
    't.sql': 'CREATE TABLE a.t (v INT);',
    's.sql': 'CREATE TABLE b.t (v INT);',
    'm.sql': 'ALTER TABLE b.t ADD COLUMN uid INT;',
  }
  const sql = 'SELECT x.v, y.uid FROM a.t x JOIN b.t y ON x.v = y.v;'
  expect(lookup({ ...setup, 'q.sql': sql }, 'q.sql', 'uid')).toEqual([['m.sql', 27, 'uid']])
  expect(lookup({ ...setup, 'q.sql': sql }, 'q.sql', 'v')).toEqual([['s.sql', 18, 'v']])
  expect(lookup({ ...setup, 'q.mysql': 'SELECT * FROM \x60t\x60;' }, 'q.mysql', 't')).toEqual([
    ['t.sql', 15, 't'],
    ['s.sql', 15, 't'],
  ])
})
it('resolves qualified SCSS variables, Docker environment, YAML and repeated Markdown headings', () => {
  expect(
    lookup(
      { 'theme.scss': '@use "lib" as t;\n.x { color: t.$red; }', '_lib.scss': '$red: #f00;' },
      'theme.scss',
      'red',
    ),
  ).toEqual([['_lib.scss', 0, '$red']])
  expect(lookup({ Dockerfile: 'ARG PORT=80\nENV HOST=0\nEXPOSE $PORT' }, 'Dockerfile', 'PORT')).toEqual([
    ['Dockerfile', 4, 'PORT'],
  ])
  expect(lookup({ 'a.md': '[x](b.md#a-1)', 'b.md': '# A\n## A\n' }, 'a.md', 'a-1')).toEqual([
    ['b.md', 7, 'A'],
  ])
})
it('returns interface implementations and ignores names in comments, strings and unrelated types', () => {
  for (const [name, decl, impl] of [
    ['kt', 'interface Base { fun run() }', 'class Local : Base { override fun run() {} }'],
    ['swift', 'protocol Base { func run() }', 'struct Local: Base { func run() {} }'],
    ['php', 'interface Base { function run(); }', 'class Local implements Base { function run() {} }'],
    ['cs', 'interface Base { void run(); }', 'class Local : Base { public void run() {} }'],
  ]) {
    const idx = new ProjectIndex()
    idx.update('base.' + name, decl)
    idx.update('local.' + name, impl)
    idx.update('unrelated.' + name, '// class Other : Base\n"Base.run()"')
    expect(idx.links.implementations('base.' + name, decl.indexOf('run'))).toMatchObject([
      { path: 'local.' + name, from: impl.indexOf('run'), name: 'run' },
    ])
  }
})
