import { ext, fileName, type Issue } from './model'
import { Lines } from './protocol'

function error(text: string, message: string, offset: number, end = offset + 1): Issue {
  const from = Math.max(0, Math.min(offset, text.length - 1))
  return { from, to: Math.min(text.length, Math.max(from + 1, end)), message, severity: 'error' }
}

export function jsonComments(path: string) {
  return ext(path) === 'jsonc' || /^(tsconfig|jsconfig)(\..+)?\.json$/i.test(fileName(path))
}

// Never evaluate SQL, resolve external XML entities or materialize YAML aliases.
export async function validate(path: string, text: string): Promise<Issue[] | undefined> {
  switch (ext(path)) {
    case 'json':
    case 'jsonc':
    case 'map': {
      const { visit, printParseErrorCode } = await import('jsonc-parser')
      const comments = jsonComments(path)
      const issues: Issue[] = []
      visit(
        text,
        {
          onError(code, offset, length) {
            if (issues.length < 100)
              issues.push(
                error(
                  text,
                  printParseErrorCode(code).replace(/([a-z])([A-Z])/g, '$1 $2'),
                  offset,
                  offset + length,
                ),
              )
          },
        },
        { disallowComments: !comments, allowTrailingComma: comments },
      )
      return issues
    }
    case 'yaml':
    case 'yml': {
      const { parseAllDocuments } = await import('yaml')
      const docs = parseAllDocuments(text, { prettyErrors: false })
      return docs
        .flatMap((doc) =>
          [...doc.errors, ...doc.warnings].map((e) => {
            const issue = error(text, e.message, e.pos[0], e.pos[1])
            if (e.name === 'YAMLWarning') issue.severity = 'warning'
            return issue
          }),
        )
        .slice(0, 100)
    }
    case 'svg':
    case 'xsl':
    case 'xsd':
    case 'xml': {
      const { XMLValidator } = await import('fast-xml-parser')
      const result = XMLValidator.validate(text)
      if (result === true) return []
      const { msg, line, col } = result.err
      return [error(text, msg, new Lines(text).offset({ line: line - 1, character: col - 1 }))]
    }
    case 'sql':
    case 'mysql': {
      if (!text.trim()) return []
      const { Parser } =
        ext(path) === 'mysql'
          ? await import('node-sql-parser/build/mysql')
          : await import('node-sql-parser/build/postgresql')
      let start = 0
      try {
        const parser = new Parser()
        // node-sql-parser retains substantial state per parse. Bound its working
        // set on large scripts using dialect-aware top-level statement boundaries.
        // Never split on semicolons inside literals or comments.
        const batch = 64 * 1024
        if (text.length > batch) {
          const { MySQL, PostgreSQL } = await import('@codemirror/lang-sql')
          const dialect = ext(path) === 'mysql' ? MySQL : PostgreSQL
          const tree = dialect.language.parser.parse(text)
          for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
            if (node.name !== 'Statement' || node.from - start < batch) continue
            parser.astify(text.slice(start, node.from))
            start = node.from
          }
        }
        parser.astify(text.slice(start))
        return []
      } catch (e) {
        const { location, message } = e as {
          location?: { start: { offset: number }; end: { offset: number } }
          message: string
        }
        if (!location) throw e
        return [
          error(
            text,
            message.length > 240 ? 'SQL syntax error ' + message.slice(-80) : message,
            start + location.start.offset,
            start + location.end.offset,
          ),
        ]
      }
    }
  }
}
