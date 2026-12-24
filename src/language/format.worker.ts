import { validate } from './validation'
import type { FormatRequest } from './format'

// Keep parser initialization and large format operations off the editor thread.
async function format({ language, text, path, tabWidth }: FormatRequest) {
  if (language === 'C' || language === 'C++') {
    const clang = await import('@wasm-fmt/clang-format/web')
    await clang.default()
    return clang.format(
      text,
      path,
      '{BasedOnStyle: LLVM, SortIncludes: Never, IndentWidth: ' + tabWidth + '}',
    )
  }
  if (language === 'Rust') {
    const [{ createContext }, { default: url }] = await Promise.all([
      import('@dprint/formatter'),
      import('@dprint/rustfmt/plugin.wasm?url'),
    ])
    const context = createContext()
    context.addPlugin(new Uint8Array(await (await fetch(url)).arrayBuffer()))
    return context.formatText({ filePath: path, fileText: text })
  }
  // SQL's formatter also accepts incomplete statements. Check the selected
  // dialect before it can turn a known syntax error into an autosaved edit.
  if (language === 'JSON' || language === 'SQL' || language === 'MySQL') {
    const issues = await validate(path, text)
    if (issues?.length) throw Error(issues[0].message)
  }
  if (language === 'JSON') {
    const json = await import('jsonc-parser')
    const edits = json.format(text, undefined, { insertSpaces: true, tabSize: tabWidth, eol: '\n' })
    // applyEdits copies the whole document for every edit. Join the formatter's
    // ordered, non-overlapping edits once, retaining its fallback for other orders.
    const parts: string[] = []
    let pos = 0
    for (const edit of edits) {
      if (edit.offset < pos) return json.applyEdits(text, edits)
      parts.push(text.slice(pos, edit.offset), edit.content)
      pos = edit.offset + edit.length
    }
    parts.push(text.slice(pos))
    return parts.join('')
  }
  if (language === 'SQL' || language === 'MySQL') {
    const sql = await import('sql-formatter')
    return sql.format(text, { language: language === 'MySQL' ? 'mysql' : 'postgresql', tabWidth })
  }
  if (language === 'Go') {
    const go = await import('@wasm-fmt/gofmt/web')
    await go.default()
    return go.format(text)
  }
  const prettier = await import('prettier/standalone')
  if (language === 'XML')
    return prettier.format(text, {
      parser: 'xml',
      plugins: [(await import('@prettier/plugin-xml')).default],
      tabWidth,
    })
  if (language === 'YAML')
    return prettier.format(text, {
      parser: 'yaml',
      plugins: [(await import('prettier/plugins/yaml')).default],
      tabWidth,
    })
  if (language !== 'Java') {
    const ts = language === 'TSX' || language === 'TypeScript'
    const syntax = ts
      ? await import('prettier/plugins/typescript')
      : await import('prettier/plugins/babel')
    return prettier.format(text, {
      parser: ts ? 'typescript' : 'babel',
      filepath: path,
      plugins: [syntax.default, (await import('prettier/plugins/estree')).default],
      tabWidth,
    })
  }
  const java = await import('prettier-plugin-java')
  return prettier.format(text, {
    parser: 'java',
    plugins: [java.default],
    tabWidth: 4,
    printWidth: 100,
    endOfLine: 'lf',
  })
}

self.onmessage = async ({ data }: MessageEvent<FormatRequest>) => {
  try {
    self.postMessage({ formatted: await format(data) })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
self.postMessage({ ready: true })
