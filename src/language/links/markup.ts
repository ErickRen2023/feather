import { parseTree, type Node } from 'jsonc-parser'
import { blank, Document } from './document'

export const slug = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\s-]/gu, '')
    .replace(/\s/g, '-')
const escape = (s: string) => s.replace(/~/g, '~0').replace(/\//g, '~1')
function config(d: Document) {
  const { lang, text } = d
  if (lang === 'json') {
    const root = parseTree(text, [], { allowTrailingComma: true })
    const visit = (n: Node, path: string, depth: number) => {
      if (depth > 96 || d.symbols.length > 10000) return
      if (n.type === 'property' && n.children) {
        const [key, value] = n.children
        if (!key || !value) return
        const id = String(key.value)
        const pointer = path + '/' + escape(id)
        const field = d.add(key.offset + 1, id, 'property', 'json:' + pointer, true)
        field.bodyEnd = n.offset + n.length
        if (/^\/(?:dependencies|devDependencies|peerDependencies|optionalDependencies)$/.test(path))
          d.add(key.offset + 1, id, 'module', 'pkg:' + id)
        if (value.type === 'string') {
          const content = String(value.value)
          if (
            id === '$ref' ||
            id === '$schema' ||
            /^(?:\.\.?\/|\/)|\.[a-z\d]{1,10}(?:#.*)?$/i.test(content)
          )
            d.link(
              value.offset + 1,
              text.slice(value.offset + 1, value.offset + value.length - 1),
              content,
            )
          if (id === 'name' && !path && d.path.endsWith('package.json'))
            d.add(value.offset + 1, content, 'module', 'pkg:' + content, true)
          if (id === '$anchor') d.add(value.offset + 1, content, 'property', 'anchor:' + content, true)
        }
        visit(value, pointer, depth + 1)
      } else
        n.children?.forEach((child, i) =>
          visit(child, n.type === 'array' ? path + '/' + i : path, depth + 1),
        )
    }
    if (root) visit(root, '', 0)
  } else if (lang === 'yaml' || lang === 'toml') {
    const yaml = lang === 'yaml'
    let section = ''
    d.each(/^(\s*)(?:-\s*)?(?:\[{1,2}([\w.-]+)\]{1,2}|["']?([\w.-]+)["']?\s*([:=]))/gm, (m, at) => {
      if (m[2]) {
        section = m[2]
        d.add(at(2), section, 'namespace', 'section:' + section, true)
      }
      if (m[3] && m[4] === (yaml ? ':' : '=')) {
        d.add(at(3), m[3], 'property', 'field:' + m[3], true)
        if (/(?:dependencies|packages)$/.test(section)) d.add(at(3), m[3], 'module', 'pkg:' + m[3])
      }
    })
    if (yaml)
      d.each(
        /(?:^|[\s:[{,])([&*])([\w.-]+)/gm,
        (m, at) => d.add(at(2), m[2], 'variable', 'yaml:' + m[2], m[1] === '&'),
        text.replace(/#[^\n]*|"[^"\n]*"|'[^'\n]*'/g, blank),
      )
    if (d.path.endsWith('Cargo.toml') || d.path.endsWith('pyproject.toml'))
      d.each(/^name\s*=\s*['"]([^'"]+)['"]/gm, (m, at) =>
        d.add(at(1), m[1], 'module', 'pkg:' + m[1], true),
      )
    d.each(
      /(?:^|[:=,\[-])\s*["']?((?:\.{1,2}\/|\/)?[\w\p{L}./@-]+\.[a-z\d]{1,10}(?:#[\w/-]+)?)(?=["'\s,\]]|$)/gimu,
      (m, at) => d.link(at(1), m[1]),
    )
    d.each(/(?:path|file|include|entry|source|config)\s*[:=]\s*['"]([^'"\n]+)['"]/gi, (m, at) =>
      d.link(at(1), m[1]),
    )
  } else if (lang === 'xml') {
    const body = text.replace(/<!--[\s\S]*?-->/g, blank)
    d.each(
      /<([\w:.-]+)\b([^>]*?)\/?>/g,
      (m, at) => {
        d.add(at(1), m[1], 'property', 'xml:' + m[1], true)
        d.each(
          /([\w:.-]+)\s*=\s*["']([^"']+)["']/g,
          (a, start) => {
            const attr = a[1].split(':').at(-1)!
            if (
              /^(?:schemaLocation|noNamespaceSchemaLocation|href|src|file|path|resource|include)$/.test(
                attr,
              )
            ) {
              const name = a[2].trim().split(/\s+/).at(-1)!
              d.link(start(2) + a[2].lastIndexOf(name), name)
            }
            if (attr === 'name' || attr === 'id') d.add(start(2), a[2], 'property', 'xsd:' + a[2], true)
            if (['ref', 'type', 'base'].includes(attr)) {
              const id = a[2].split(':').at(-1)!
              d.add(start(2) + a[2].length - id.length, id, 'property', 'xsd:' + id)
            }
          },
          m[2],
          at(2),
        )
        if (!/^(?:xs|xsd):/.test(m[1])) d.add(at(1), m[1], 'property', 'xsd:' + m[1].split(':').at(-1))
      },
      body,
    )
    d.each(/<(?:module|include|file|path)>\s*([^<]+?)\s*<\//g, (m, at) => d.link(at(1), m[1]), body)
  }
}

function styles(d: Document) {
  const html = d.lang === 'html'
  const text = d.text.replace(html ? /<!--[\s\S]*?-->/g : /\/\*[\s\S]*?\*\//g, blank)
  if (html) {
    d.each(
      /\b(href|src|class|id)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
      (m, at) => {
        const i = m[2] !== undefined ? 2 : m[3] !== undefined ? 3 : 4
        const attr = m[1].toLowerCase(),
          name = m[i]
        if (attr === 'src' || attr === 'href') d.link(at(i), name)
        else
          d.each(
            /[^\s]+/g,
            (s, start) => {
              d.add(start(0), s[0], 'property', (attr === 'class' ? 'css:.' : 'css:#') + s[0])
              if (attr === 'id') d.add(start(0), s[0], 'property', 'anchor:' + s[0], true)
            },
            name,
            at(i),
          )
      },
      text,
    )
  }
  d.each(
    /@(?:use|import|forward)\s+(?:url\(\s*)?['"]([^'"]+)['"](?:\s+as\s+([\w*]+))?/g,
    (m, at) => {
      d.link(at(1), m[1])
      d.imports.set(
        m[2] ??
          m[1]
            .split('/')
            .at(-1)!
            .replace(/^_/, '')
            .replace(/\.s?css$/, ''),
        m[1],
      )
    },
    text,
  )
  const clean = text.replace(/"[^"\n]*"|'[^'\n]*'/g, blank)
  if (!html)
    d.each(
      /([^{};]+)\s*\{/g,
      (m, at) => {
        d.each(
          /([.#])([_a-zA-Z][\w-]*)/g,
          (s, start) => d.add(start(2), s[2], 'property', 'css:' + s[0], true),
          m[1],
          at(1),
        )
      },
      clean,
    )
  d.each(
    /(?:([\w-]+)\.)?((?:--|\$)[\w-]+)\s*(:)?/g,
    (m, at) => {
      const item = d.add(at(2), m[2], 'variable', 'css:' + m[2], !!m[3])
      if (m[1]) item.qualifier = m[1]
    },
    clean,
  )
  d.each(
    /@(mixin|include|function)\s+(?:([\w-]+)\.)?([\w-]+)/g,
    (m, at) => {
      const item = d.add(at(3), m[3], 'function', 'mixin:' + m[3], m[1] !== 'include')
      item.qualifier = m[2]
    },
    clean,
  )
}

function sql(d: Document) {
  const body = d.text
    .replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'/g, blank)
    .replace(/["\x60\[\]]/g, ' ')
  const declarations = new Set<number>()
  const key = (s: string) => s.replace(/\s/g, '').toLowerCase()
  const relation = (name: string) => 'sql:' + key(name).split('.').at(-1)
  d.each(
    /\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMPORARY\s+)?(TABLE|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:\w+\s*\.\s*)?(\w+))/gi,
    (m, at) => {
      const view = /view/i.test(m[1])
      const table = key(m[2])
      d.add(at(3), m[3], view ? 'view' : 'table', relation(m[2]), true, table)
      declarations.add(at(3))
      if (view) return
      const open = body.indexOf('(', at(0) + m[0].length)
      if (open < 0 || body.slice(at(0) + m[0].length, open).trim()) return
      let level = 0,
        start = open + 1
      for (let i = start; i < body.length; i++) {
        if ((body[i] === ',' || body[i] === ')') && !level) {
          const column = /^\s*(\w+)\s+\w+/.exec(body.slice(start, i))
          if (
            column &&
            !/^(primary|foreign|key|constraint|unique|index|check|fulltext)$/i.test(column[1])
          ) {
            const from = start + column[0].indexOf(column[1])
            d.add(from, column[1], 'property', 'column:' + key(column[1]), true, table)
            declarations.add(from)
          }
          if (body[i] === ')') break
          start = i + 1
        } else if (body[i] === '(') level++
        else if (body[i] === ')') level--
      }
    },
    body,
  )
  d.each(
    /\bALTER\s+TABLE\s+((?:\w+\s*\.\s*)?\w+)\s+ADD\s+(?:COLUMN\s+)?(\w+)/gi,
    (m, at) => {
      d.add(at(2), m[2], 'property', 'column:' + key(m[2]), true, key(m[1]))
      declarations.add(at(2))
    },
    body,
  )
  d.each(
    /[^;]+/g,
    (stmt, start) => {
      const tables: string[] = []
      const aliases = new Map<string, string>()
      const text = stmt[0],
        base = start(0)
      d.each(
        /\b(?:FROM|JOIN|INTO|UPDATE|REFERENCES|ALTER\s+TABLE)\s+((?:\w+\s*\.\s*)?(\w+))(?:\s+(?:AS\s+)?((?!(?:on|set|where|left|join|inner|right|order|group|having|limit|values)\b)\w+))?/gi,
        (m, at) => {
          const table = key(m[1])
          if (!tables.includes(table)) tables.push(table)
          aliases.set(key(m[2]), table)
          if (m[3]) aliases.set(key(m[3]), table)
          d.add(at(2), m[2], 'table', relation(m[2]), false, table)
          declarations.add(at(2))
        },
        text,
        base,
      )
      if (!tables.length) return
      d.each(
        /(?:\b((?:\w+\s*\.\s*)?\w+)\s*\.\s*)?\b([_a-zA-Z]\w*)\b/g,
        (m, at) => {
          if (
            declarations.has(at(2)) ||
            /^(?:as|on|from|join|update|into|references|alter|create|view|table|where|select|set|and|or|group|order|by|limit|values|insert|left|right|inner|outer|desc|asc|delete|null|is|not|having)$/i.test(
              m[2],
            )
          )
            return
          const names = m[1] ? [aliases.get(key(m[1])) ?? key(m[1])] : tables
          d.add(at(2), m[2], 'property', 'column:' + key(m[2]), false, names.join('|'))
        },
        text,
        base,
      )
    },
    body,
  )
}
function docker(d: Document) {
  const body = d.text.replace(/^\s*#.*$/gm, blank)
  d.each(
    /^\s*FROM\s+\S+.*?\s+AS\s+([\w.-]+)/gim,
    (m, at) => d.add(at(1), m[1], 'module', 'stage:' + m[1], true),
    body,
  )
  d.each(/^\s*FROM\s+([\w.-]+)/gim, (m, at) => d.add(at(1), m[1], 'module', 'stage:' + m[1]), body)
  d.each(
    /^\s*(?:ARG|ENV)\s+([\w]+)([^\n]*)/gim,
    (m, at) => {
      d.add(at(1), m[1], 'variable', 'env:' + m[1], true)
      d.each(
        /\s+(\w+)=/g,
        (s, start) => d.add(start(1), s[1], 'variable', 'env:' + s[1], true),
        m[2],
        at(2),
      )
    },
    body,
  )
  d.each(/\$\{?(\w+)/g, (m, at) => d.add(at(1), m[1], 'variable', 'env:' + m[1]), body)
  d.each(
    /^\s*(?:COPY|ADD)\s+(.+)/gim,
    (m, at) => {
      const stage = /--from=([\w.-]+)/.exec(m[1])
      if (stage) {
        d.add(at(1) + stage.index + 7, stage[1], 'module', 'stage:' + stage[1])
        return
      }
      const files = [...m[1].matchAll(/"([^"]+)"|'([^']+)'|([^\s,\[\]]+)/g)]
      for (const match of files.slice(0, -1)) {
        const file = match[1] ?? match[2] ?? match[3]
        if (!file.startsWith('--') && !/[$*?]/.test(file))
          d.link(at(1) + match.index! + match[0].indexOf(file), file)
      }
    },
    body,
  )
}
export function readMarkup(d: Document) {
  switch (d.lang) {
    case 'md': {
      // Inline code contributes to a heading's visible text. Hide it only
      // when looking for links, preserving the original editor offsets.
      const text = d.text.replace(/(?:\x60{3}[\s\S]*?\x60{3}|~{3}[\s\S]*?~{3})/g, blank)
      const counts = new Map<string, number>()
      d.each(
        /^(?:#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$|([^\n]+)\n(?:=+|-+)[ \t]*$)/gm,
        (m, at) => {
          const i = m[1] ? 1 : 2
          const id = slug(m[i])
          let n = counts.get(id) ?? 0
          while (n && counts.has(id + '-' + n)) n++
          const key = n ? id + '-' + n : id
          counts.set(id, n + 1)
          if (n) counts.set(key, 1)
          d.add(at(i), m[i], 'heading', 'anchor:' + key, true)
        },
        text,
      )
      d.each(
        /(?:\]\(\s*|^\s*\[[^\]\n]+\]:\s*)<?([^>\n)]+?)>?(?:\s+["'][^"']*["'])?(?:\)|$)/gm,
        (m, at) => d.link(at(1), m[1]),
        text.replace(/\x60[^\n\x60]*\x60/g, blank),
      )
      break
    }
    case 'docker':
      docker(d)
      break
    case 'css':
    case 'scss':
    case 'html':
      styles(d)
      break
    case 'sql':
      sql(d)
      break
    default:
      config(d)
  }
}
