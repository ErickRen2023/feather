import { Document, blank } from './document'

// Only collect declarations and uses with syntactic evidence. A server, when
// present, is authoritative for overloads, inference and dynamic dispatch.
function clean(d: Document) {
  const pattern =
    d.lang === 'lua'
      ? /--\[\[[\s\S]*?\]\]|--[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g
      : d.lang === 'sh' || d.lang === 'rb'
        ? /#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g
        : /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g
  return d.text.replace(pattern, blank)
}
function shell(d: Document, text: string) {
  const variables = new Set<number>()
  d.each(
    /(?:^|[;{])\s*(?:(?:export|local|declare|readonly|typeset)\s+(?:-\w+\s+)?)?([a-z_]\w*)\+?=/gim,
    (m, at) => {
      d.add(at(1), m[1], 'variable', 'sh:var:' + m[1], true)
      variables.add(at(1))
    },
    text,
  )
  d.each(
    /(?:^|[;{])\s*(?:function\s+([\w.-]+)|([\w.-]+)\s*\(\s*\))/gm,
    (m, at) => {
      const id = m[1] ? 1 : 2
      variables.add(at(id))
      d.add(at(id), m[id], 'function', 'sh:cmd:' + m[id], true)
    },
    text,
  )
  d.each(
    /(?:^|[;|&{(]|\b(?:then|do|else|if|while|until)\s+)\s*([\w./-]+)/gm,
    (m, at) => {
      if (!variables.has(at(1)) && !['function', 'source', '.'].includes(m[1])) {
        if (m[1].includes('/')) d.link(at(1), m[1])
        else d.add(at(1), m[1], 'function', 'sh:cmd:' + m[1])
      }
    },
    text,
  )
  const source = d.text.replace(/"[^"\n]*"|'[^'\n]*'|#[^\n]*/g, (m) =>
    m.startsWith('#') ? blank(m) : m,
  )
  d.each(
    /(?:^|[;|&])\s*(?:source|\.|bash|sh|zsh)\s+(?:"([^"]+)"|'([^']+)'|([^\s;]+))/gm,
    (m, at) => {
      const i = m[1] ? 1 : m[2] ? 2 : 3
      d.link(at(i), m[i])
    },
    source,
  )
  d.each(
    /(?<!\\)\$\{?([a-z_]\w*)/gi,
    (m, at) => d.add(at(1), m[1], 'variable', 'sh:var:' + m[1]),
    source.replace(/'[^']*'/g, blank),
  )
}

export function readCode(d: Document) {
  const text = clean(d)
  if (d.lang === 'sh') return shell(d, text)
  const prefix = ['java', 'kt'].includes(d.lang) ? 'jvm' : d.lang
  const key = (name: string) => prefix + ':' + name
  d.namespace =
    /(?:^|\n|<\?php)\s*(?:package|namespace)\s+([\w.\\]+)/m.exec(text)?.[1]?.replace(/\\/g, '.') ?? ''
  const dot = (name: string) => name.replace(/^\\/, '').replace(/\\/g, '.')
  d.each(
    /(?:^|[;\n])\s*(?:import|using|use)\s+(?:static\s+)?([\w.\\]+)(?:\s+as\s+(\w+))?/g,
    (m, at) => {
      const path = dot(m[1])
      const name = path.split('.').at(-1)!
      d.imports.set(m[2] || name, path)
      if (prefix === 'php' || prefix === 'jvm')
        d.add(at(1) + m[1].length - name.length, name, 'class', key(name)).qualifier = path
    },
    text,
  )
  if (d.lang === 'php')
    d.each(/\b(?:include|require)(?:_once)?\s*\(?\s*(?:__DIR__\s*\.\s*)?["']([^"']+)["']/g, (m, at) => {
      if (text[at(0)] === ' ') return
      d.link(at(1), m[1], m[0].includes('__DIR__') ? '.' + m[1] : m[1])
    })
  if (d.lang === 'rb' || d.lang === 'lua') {
    d.each(
      /(?:\b(?:local\s+)?(\w+)\s*=\s*)?\b(require(?:_relative)?)\s*\(?\s*["']([\w./-]+)["']/g,
      (m, at) => {
        if (text[at(0)] === ' ') return
        const name = d.lang === 'lua' ? m[3].replace(/\./g, '/') : m[3]
        if (m[1]) d.imports.set(m[1], name)
        d.link(at(3), m[3], name)
      },
    )
  }
  if (d.lang === 'lua') {
    d.each(/\bpackage\.path\s*=\s*["']([^"']+)["']/g, (m) => {
      for (const p of m[1].split(';')) if (p.includes('?')) d.paths.push(p)
    })
    d.each(/^\s*---\s*@(class|alias|type|param|return|field)\s+(?:(?:\w+)\s+)?([\w.]+)/gm, (m, at) => {
      d.add(at(2), m[2], 'type', key(m[2]), ['class', 'alias'].includes(m[1]))
    })
  }
  const definitions = new Set<number>()
  const types: { name: string; from: number; to: number }[] = []
  const braces = new Map<number, number>(),
    stack: number[] = []
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') stack.push(i)
    if (text[i] === '}' && stack.length) braces.set(stack.pop()!, i)
  }
  d.each(
    /\b(class|struct|interface|trait|module|object|enum|record|protocol|extension|typealias)\s+([a-zA-Z_]\w*)\b([^{;\n]*)/g,
    (m, at) => {
      if (m[1] === 'object' && d.lang === 'kt' && m[2] === 'companion') return
      const symbol = d.add(at(2), m[2], m[1], key(m[2]), true, d.namespace || undefined)
      definitions.add(at(2))
      let end = at(0) + m[0].length
      while (/\s/.test(text[end] ?? '')) end++
      const bodyEnd = braces.get(end) ?? (d.lang === 'rb' ? text.length : at(0) + m[0].length)
      symbol.bodyEnd = bodyEnd
      types.push({ name: m[2], from: at(2), to: bodyEnd })
      const inheritance = m[3].match(/(?:\bextends\b|\bimplements\b|:|<\s+)\s*([^\n{]*)/)?.[1]
      if (inheritance)
        symbol.inheritance = inheritance
          .split(/\s*(?:,|\bimplements\b)\s*/)
          .map((s) => s.trim().split(/[<(]/)[0].split(/[.\\]/).at(-1))
          .join('|')
    },
    text,
  )
  const owner = (pos: number) => types.filter((t) => t.from <= pos && pos < t.to).at(-1)?.name
  const declare = (from: number, name: string, kind: string, member?: string) => {
    if (
      definitions.has(from) ||
      [
        'if',
        'for',
        'while',
        'switch',
        'return',
        'new',
        'catch',
        'super',
        'this',
        'using',
        'when',
        'else',
        'throw',
        'case',
      ].includes(name)
    )
      return
    const item = d.add(from, name, kind, key(name), true, member ?? owner(from))
    definitions.add(from)
    const end = text.indexOf('\n', from)
    item.detail = d.text
      .slice(from + name.length, end < 0 ? undefined : end)
      .split(/[;{]/)[0]
      .trim()
      .slice(0, 140)
  }
  d.each(
    /\b(?:fun|func|function|def)\s+[&\s]*(?:<[^>\n]+>\s*)?(?:(\w+)\s*[.:]\s*)?(\w+)\s*(?=[(<\s]|$)/g,
    (m, at) => {
      declare(at(2), m[2], 'function', m[1] === 'self' ? undefined : m[1])
    },
    text,
  )
  if (d.lang === 'java' || d.lang === 'cs') {
    d.each(
      /(?:^|[;{}])\s*(?:(?:public|private|protected|internal|static|final|abstract|async|override|virtual|synchronized|sealed|partial|native|default)\s+)*([\w.]+(?:<[^;\n{}]+>)?(?:\[\])?\??)\s+([A-Za-z_]\w*)\s*(?:<[^>]+>)?\s*(?=\()/gm,
      (m, at) => {
        if (!['new', 'return', 'throw', 'await', 'yield'].includes(m[1]))
          declare(at(2), m[2], 'function')
      },
      text,
    )
  }
  d.each(
    /\b(?:val|var|let|const|local(?!\s+function))\s+(\w+)/g,
    (m, at) => declare(at(1), m[1], 'variable'),
    text,
  )
  if (d.lang === 'php') d.each(/\$(\w+)\s*=(?!=|>)/g, (m, at) => declare(at(1), m[1], 'variable'), text)
  if (d.lang === 'lua')
    d.each(/\b(\w+)[.:](\w+)\s*=\s*function\b/g, (m, at) => declare(at(2), m[2], 'function', m[1]), text)
  const receivers = new Map<string, string>()
  d.each(/\b(\w+)\s*(?::\s*|=\s*(?:new\s+)?)([A-Z]\w*)/g, (m) => receivers.set(m[1], m[2]), text)
  if (d.lang === 'cs' || d.lang === 'java')
    d.each(/\b([A-Z]\w*)\s+([a-z_]\w*)\b/g, (m) => receivers.set(m[2], m[1]), text)
  const locals = new Set(d.symbols.filter((s) => s.kind === 'variable').map((s) => s.name))
  d.each(
    /\b[a-zA-Z_]\w*\b/g,
    (m, at) => {
      const from = at(0),
        name = m[0]
      if (
        definitions.has(from) ||
        ['if', 'return', 'while', 'for', 'switch', 'catch', 'fun', 'func', 'function', 'def'].includes(
          name,
        )
      )
        return
      const before = text.slice(Math.max(0, from - 140), from)
      if (/(?:^|[;\n])\s*(?:import|namespace|using|package)\s+[\w.\\]*$/.test(before)) return
      const receiver = /(\w+)(?:\([^();]*\))?\s*(?:::|->|\?\.|\.|:)\s*$/.exec(before)?.[1]
      const isCall = /^\s*(?:<[^;\n()]{1,120}>\s*)?\(/.test(
        text.slice(from + name.length, from + name.length + 140),
      )
      const type = /^[A-Z]/.test(name)
      const value = locals.has(name) || before.endsWith('$')
      if (
        !isCall &&
        !type &&
        !value &&
        !receiver &&
        !(d.lang === 'rb' && /^\s*$/.test(before.split('\n').at(-1)!))
      )
        return
      const binding = d.imports.get(name)
      const item = d.add(
        from,
        name,
        type ? 'class' : isCall ? 'function' : 'variable',
        key(binding?.split('.').at(-1) ?? name),
      )
      if (binding) item.qualifier = binding
      if (receiver) {
        const target = ['this', 'self'].includes(receiver)
          ? owner(from)
          : (receivers.get(receiver) ?? receiver)
        item.owner = target
        item.qualifier = d.imports.get(target ?? '') ?? target
      } else if (!type) item.owner = owner(from)
    },
    text,
  )
}
