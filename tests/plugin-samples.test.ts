import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { EditorState, type Transaction } from '@codemirror/state'
import { foldable, getIndentation, indentUnit, syntaxTree } from '@codemirror/language'
import { classHighlighter, highlightTree } from '@lezer/highlight'
import { CompletionContext, insertBracket, type CompletionSource } from '@codemirror/autocomplete'
import { insertNewlineAndIndent, toggleComment } from '@codemirror/commands'
import { enabledPlugin, pluginFor, plugins } from '../src/language/plugins'

const samples: Record<string, string> = {
  JavaScript: 'function hello(name) {\n  return name.toUpperCase()\n}\nhello("你好")',
  JSX: 'function Card() {\n  return <div>Welcome</div>\n}',
  TypeScript: 'function hello(name: string) {\n  return name.toUpperCase()\n}\nhello("你好")',
  TSX: 'function Card({title}: {title: string}) {\n  return <p>{title}</p>\n}',
  C: 'int main(void) {\n  return 0;\n}',
  'C++': 'class City {\n  public: int value = 1;\n};',
  Go: 'package main\nfunc main() {\n  println("你好")\n}',
  Java: 'class City {\n  int value = 7;\n}',
  Python: 'def hello(name: str):\n    return name.upper()\nhello("你好")',
  Rust: 'fn main() {\n  println!("你好");\n}',
  'C#': 'class City {\n  public int Value { get; set; }\n}',
  CSS: '.city {\n  color: #fff;\n}',
  Dockerfile: 'FROM alpine:latest\nRUN echo "你好"\nCMD ["echo", "OK"]',
  HTML: '<section>\n  <b>你好</b>\n</section>',
  JSON: '{\n  "city": ["上海", 123]\n}',
  Kotlin: 'fun main() {\n  println("你好")\n}',
  Lua: 'function hello(name)\n  return name\nend',
  Markdown: '# 城市\n\n- **上海**\n- [杭州](杭州.md)',
  MySQL: 'SELECT city, COUNT(*)\nFROM `location`\nGROUP BY city;',
  PHP: '<?php\nfunction hello($name) {\n  return $name;\n}',
  Ruby: 'def hello(name)\n  puts name\nend',
  SCSS: '.city {\n  &:hover { color: red; }\n}',
  Shell: 'if true; then\n  echo "你好"\nfi',
  SQL: 'SELECT city, COUNT(*)\nFROM location\nGROUP BY city;',
  Swift: 'func hello(name: String) {\n  print(name)\n}',
  TOML: '[city]\nname = "上海"\ncount = 9',
  Vue: '<template>\n  <p>{{ name }}</p>\n</template>',
  XML: '<city>\n  <name>上海</name>\n</city>',
  YAML: 'city:\n  name: 上海\n  count: 2',
}
const dir = mkdtempSync(join(tmpdir(), 'feather-plugins-'))
const results: unknown[] = []
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
  if (process.env.FEATHER_PLUGIN_REPORT)
    writeFileSync(process.env.FEATHER_PLUGIN_REPORT, JSON.stringify(results, null, 2))
})

for (const plugin of plugins)
  it('parses, highlights and toggles a real ' + plugin.id + ' document', async () => {
    const name = plugin.extensions.length ? 'sample.' + plugin.extensions[0] : 'Dockerfile'
    const file = join(dir, name)
    expect(samples[plugin.id]).toBeDefined()
    writeFileSync(file, samples[plugin.id])
    const doc = readFileSync(file, 'utf8')
    for (const extension of plugin.extensions)
      expect(pluginFor('src/EXAMPLE.' + extension.toUpperCase())?.id).toBe(plugin.id)
    expect(pluginFor(name)).toBe(plugin)
    expect(enabledPlugin(name, [plugin.id])).toBeUndefined()
    const support = await enabledPlugin(name, [])!.load()
    const extensions = [support, indentUnit.of(plugin.id === 'Python' ? '    ' : '  ')]
    const state = EditorState.create({ doc, extensions })
    let tokens = 0
    highlightTree(syntaxTree(state), classHighlighter, (from, to) => {
      if (to > from) tokens++
    })
    expect(tokens).toBeGreaterThan(0)
    const line = state.doc.line(['PHP', 'Go'].includes(plugin.id) ? 2 : 1)
    const range = foldable(state, line.from, line.to)
    const indent = getIndentation(state, line.to + 1)
    const target = {
      state: state.update({ selection: { anchor: line.from } }).state,
      dispatch(t: Transaction) {
        target.state = t.state
      },
    }
    const comment = toggleComment(target)
    if (comment) {
      expect(target.state.doc.toString()).not.toBe(doc)
      expect(toggleComment(target)).toBe(true)
      expect(target.state.doc.toString()).toBe(doc)
    }
    const prefix = doc.slice(0, line.to)
    target.state = EditorState.create({ doc: prefix, selection: { anchor: prefix.length }, extensions })
    expect(insertNewlineAndIndent(target)).toBe(true)
    const newline = target.state.doc.line(target.state.doc.lines).text
    expect(newline.trim()).toBe('')
    const blank = EditorState.create({ extensions })
    const pair = insertBracket(blank, '(')?.newDoc.toString()
    const sources = blank.languageDataAt<CompletionSource>('autocomplete', 0)
    const options = []
    for (const source of sources) {
      if (typeof source !== 'function') continue
      const result = await source(new CompletionContext(blank, 0, true))
      if (result) options.push(...result.options)
    }
    results.push({
      id: plugin.id,
      name,
      engine: plugin.engine,
      doc,
      tokens,
      comment,
      fold: !!range,
      indent,
      enter: newline.length,
      pair: pair === '()',
      keyword: options.find((o) => o.type === 'keyword')?.label,
      snippet: options.find((o) => typeof o.apply === 'function')?.label,
    })
  })
