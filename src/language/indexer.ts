import { LinkIndex } from './links'
import { languages, markup, typeOf } from './links/document'
import type { SyntaxNode } from '@lezer/common'
import { javaIssue } from './javaIssues'
import {
  family,
  fileName,
  localCandidate,
  parent,
  type LocalProblem,
  type Location,
  type Suggestion,
  type SymbolInfo,
} from './model'
import { parserFor } from './parsers'

const scopeKinds =
  /^(Block|Body|ClassBody|InterfaceBody|CompoundStatement|DeclarationList|FieldDeclarationList|FunctionDefinition|FunctionItem|MethodDeclaration|FunctionDeclaration|MethodDecl|FuncDecl|MethodDefinition|LambdaExpression|ArrowFunction|StructBody|ObjectType)$/
const classKinds =
  /^(ClassDeclaration|ClassDefinition|ClassSpecifier|StructItem|StructSpecifier|ImplItem|TraitItem|EnumDeclaration|RecordDeclaration|InterfaceDeclaration|TypeSpec)$/
const idKinds =
  /^(VariableName|VariableDefinition|PropertyName|PropertyDefinition|Identifier|FieldIdentifier|TypeIdentifier|Definition|TypeName|TypeDefinition|FieldName|DefName|BoundIdentifier|ScopeIdentifier)$/
type Token = { name: string; from: number; to: number; declaration?: boolean; getterReceiver?: string }
export type Indexed = {
  symbols: SymbolInfo[]
  tokens: Token[]
  issues?: LocalProblem[]
  getters?: Map<string, Set<string>>
}
const keywords: Record<string, string> = {
  py: 'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None not or pass raise return True try while with yield print len range enumerate int float list dict set tuple str zip sum min max sorted isinstance open input',
  java: 'abstract boolean break case catch char class public private protected static final void int float long double String new return throws extends super implements null if else for while switch this try true false System Override interface import package',
  rs: 'fn let mut match if else while impl trait enum struct self Self pub super use mod return for in async await Result Option Some None String Vec println',
  go: 'package import func var const return for range if else go defer struct type interface switch case make map chan nil err string int error append len fmt',
  cpp: 'int double float bool char void auto nullptr class public private return if else for while const static namespace using std string vector include template typename struct',
}
const builtinMembers: Record<string, Record<string, string>> = {
  py: {
    list: 'append extend pop clear copy remove reverse sort insert index count',
    str: 'split strip join lower upper replace startswith endswith format find',
    dict: 'get items keys values update pop clear',
    math: 'sqrt floor ceil sin cos pi log exp pow',
    os: 'path getcwd getenv listdir',
  },
  java: {
    ArrayList:
      'add addAll clear contains get indexOf isEmpty iterator remove set size sort stream toArray',
    List: 'add addAll clear contains get indexOf isEmpty iterator remove set size sort stream toArray',
    System: 'out err in exit currentTimeMillis nanoTime',
    out: 'print println printf flush',
    String:
      'charAt contains isEmpty length replace split substring toLowerCase toUpperCase trim valueOf equals',
  },
  go: {
    strings:
      'Contains Cut EqualFold HasPrefix HasSuffix Index Join NewReader ReplaceAll Split ToLower ToUpper TrimSpace',
    fmt: 'Print Println Printf Errorf Sprintf Scan',
  },
  rs: { String: 'new from len push_str', Vec: 'new with_capacity push pop len' },
  cpp: { std: 'cout cin endl string vector map sort move unique_ptr' },
}

function symbolKind(lang: string, node: SyntaxNode) {
  const p = node.parent?.name ?? '',
    n = node.name
  if (lang === 'py') {
    if (n !== 'VariableName') return
    if (p === 'AssignStatement' && node.prevSibling === null) return 'variable'
    if (p === 'ParamList') return 'parameter'
    if (p === 'FunctionDefinition') return 'function'
    if (p === 'ClassDefinition') return 'class'
    return
  }
  if (lang === 'java' && n !== 'Definition') return
  if (
    lang === 'go' &&
    (!['DefName', 'FieldName'].includes(n) ||
      p === 'PackageClause' ||
      p === 'ImportSpec' ||
      p === 'SelectorExpr')
  )
    return
  if (
    lang === 'rs' &&
    !(
      n === 'BoundIdentifier' ||
      (n === 'TypeIdentifier' && /^(Struct|Enum|Trait|Type)Item$/.test(p)) ||
      (n === 'FieldIdentifier' && p === 'FieldDeclaration')
    )
  )
    return
  if (lang === 'cpp') {
    if (n === 'TypeIdentifier' && classKinds.test(p)) return 'class'
    if (n !== 'Identifier' && n !== 'FieldIdentifier') return
    if (p === 'ScopedIdentifier' && node.parent?.parent?.name === 'FunctionDeclarator') return 'function'
    if (
      !/^(FunctionDeclarator|FieldDeclaration|ParameterDeclaration|Declaration|InitDeclarator|PointerDeclarator|ReferenceDeclarator)$/.test(
        p,
      )
    )
      return
    if (p === 'InitDeclarator' && node.prevSibling) return
  }
  if (lang === 'js' && (!n.endsWith('Definition') || p.startsWith('Import'))) return
  if (/Method|Function|FuncDecl|Constructor/.test(p)) return 'function'
  if (/Class|Interface|Struct|TypeSpec|Enum|TypeAlias|Trait/.test(p) || n === 'TypeDefinition')
    return 'class'
  if (/Param/.test(p)) return 'parameter'
  if (/Field|Property/.test(p) || node.parent?.parent?.name === 'FieldDeclaration') return 'property'
  if (lang === 'js' && node.parent?.getChild('ArrowFunction')) return 'function'
  return 'variable'
}

// Only link an unambiguous named type in the same file. Script types are
// resolved by the TypeScript service, including aliases and imports.
function fieldType(lang: string, node: SyntaxNode, text: string) {
  const parent = node.parent
  if (!parent) return
  let type: SyntaxNode | null = null
  if (lang === 'java' && parent.parent?.name === 'FieldDeclaration')
    type =
      parent.parent.getChild('TypeName') ??
      parent.parent.getChild('ArrayType') ??
      parent.parent.getChild('GenericType')
  else if (lang === 'go' && parent.name === 'FieldDecl') type = node.nextSibling
  else if (lang === 'rs' && parent.name === 'FieldDeclaration') type = parent.lastChild
  else if (lang === 'py' && parent.name === 'AssignStatement')
    type = parent.getChild('TypeDef')?.lastChild ?? null
  else if (lang === 'cpp') {
    const field = parent.name === 'PointerDeclarator' ? parent.parent : parent
    if (field?.name === 'FieldDeclaration') type = field.getChild('TypeIdentifier')
  }
  while (type) {
    if (/^(TypeName|TypeIdentifier|VariableName)$/.test(type.name)) return type
    if (/^(PointerType|SliceType|ReferenceType)$/.test(type.name)) type = type.lastChild
    else if (type.name === 'ArrayType') type = lang === 'go' ? type.lastChild : type.firstChild
    else if (type.name === 'GenericType') {
      // Only look through known collections and smart pointers. A generic field
      // such as Holder<Node> otherwise points to Holder, not necessarily Node.
      const outer: SyntaxNode | null = type.firstChild
      if (!outer) return
      const name = text.slice(outer.from, outer.to)
      const wrapper =
        lang === 'java'
          ? /^(?:java\.util\.)?(?:List|ArrayList|LinkedList|Collection|Iterable|Set|HashSet|Queue|Deque|Optional)$/
          : /^(?:Box|Vec|Option|Rc|Arc|Weak)$/
      if (!wrapper.test(name)) return outer.name === 'ScopedTypeName' ? undefined : outer
      const args: SyntaxNode | null = type.getChild('TypeArguments') ?? type.getChild('TypeArgList')
      const first: SyntaxNode | null = args?.firstChild ?? null
      const arg: SyntaxNode | null = first?.name === '<' ? first.nextSibling : first
      if (!arg || (arg.nextSibling && arg.nextSibling.name !== '>')) return
      type = arg
    } else return
  }
}

export function indexText(path: string, text: string): Indexed {
  const lang = family(path) === 'vue' ? 'js' : family(path)
  const parser = parserFor(path)
  const symbols: SymbolInfo[] = [],
    tokens: Token[] = []
  if (!parser) {
    for (const match of text.matchAll(/\b[A-Za-z_]\w*\b/g)) {
      const from = match.index!
      tokens.push({ name: match[0], from, to: from + match[0].length })
      if (tokens.length > 25000) break
    }
    return { symbols, tokens }
  }
  if (lang === 'md') {
    const headings: { level: number; symbol: SymbolInfo }[] = []
    parser.parse(text).iterate({
      enter({ name, from, to }) {
        const match = /^(?:ATX|Setext)Heading([1-6])$/.exec(name)
        if (!match) return
        const level = Number(match[1])
        const title = text
          .slice(from, to)
          .replace(/^#+\s*/, '')
          .replace(/(?:\s+#+|\n[=-]+)\s*$/, '')
          .trim()
        if (!title) return
        while (headings.length && headings.at(-1)!.level >= level) headings.pop()!.symbol.bodyEnd = from
        const symbol = { path, from, to, kind: 'heading', name: title, bodyEnd: text.length }
        headings.push({ level, symbol })
        symbols.push(symbol)
      },
    })
    return { symbols, tokens }
  }
  const issues: LocalProblem[] = []
  const fields = new Map<SymbolInfo, string>()
  let getters: Map<string, Set<string>> | undefined
  let importsGetter = false
  let importEnd = 0
  parser.parse(text).iterate({
    enter(ref) {
      if ((lang === 'cpp' || lang === 'rs') && issues.length < 100) {
        if (ref.type.isError) {
          const from = Math.min(ref.from, Math.max(0, text.length - 1))
          issues.push({
            from,
            to: Math.min(text.length, Math.max(from + 1, ref.to)),
            code: 'syntax.invalid',
            severity: 'error',
          })
        } else if (lang === 'rs' && ref.name === 'LetDeclaration') {
          const issue = rustLiteral(ref.node, text)
          if (issue) issues.push(issue)
        }
      }
      if (lang === 'java' && issues.length < 100) {
        const issue = javaIssue(ref, text)
        if (issue) issues.push(issue)
      }
      if (/^(ImportStatement|ImportDeclaration|ImportDecl|UseDeclaration)$/.test(ref.name)) {
        importEnd = ref.to
        if (lang === 'java' && /^import\s+lombok\.(Getter|\*)\s*;/.test(text.slice(ref.from, ref.to)))
          importsGetter = true
      }
      if (!idKinds.test(ref.name)) return
      const { from, to } = ref
      const name = text.slice(from, to)
      const node = ref.node
      const kind = from < importEnd ? undefined : symbolKind(lang, node)
      const token: Token = { name, from, to, declaration: from < importEnd || !!kind }
      tokens.push(token)
      if (lang === 'java' && node.parent?.name === 'MethodName' && /^get[A-Z]/.test(name)) {
        const receiver = node.parent.parent?.firstChild
        const args = node.parent.nextSibling
        if (
          receiver?.name === 'Identifier' &&
          args?.name === 'ArgumentList' &&
          /^\(\s*\)$/.test(text.slice(args.from, args.to))
        )
          token.getterReceiver = text.slice(receiver.from, receiver.to)
      }
      if (!kind) return
      let scope: SymbolInfo['scope']
      const owners: string[] = []
      if (lang === 'cpp' && node.parent?.name === 'ScopedIdentifier') {
        owners.push(
          ...text
            .slice(node.parent.from, from)
            .split('::')
            .map((part) => part.trim())
            .filter(Boolean),
        )
      }
      for (let n = node.parent?.parent; n; n = n.parent) {
        if (
          !scope &&
          owners.length === 0 &&
          scopeKinds.test(n.name) &&
          !(lang === 'cpp' && n.name === 'FunctionDefinition' && kind === 'function')
        )
          scope = [n.from, n.to]
        if (classKinds.test(n.name) || n.name === 'ModItem' || n.name === 'NamespaceDefinition') {
          const id =
            n.name === 'ModItem'
              ? n.getChild('BoundIdentifier')
              : n.name === 'NamespaceDefinition'
                ? n.getChild('Identifier')
                : n.name === 'ImplItem'
                  ? (n.getChild('GenericType')?.getChild('TypeIdentifier') ??
                    n.getChildren('TypeIdentifier').at(-1) ??
                    n.getChild('ScopedTypeIdentifier')?.getChild('TypeIdentifier'))
                  : (n.getChild('Definition') ??
                    n.getChild('VariableName') ??
                    n.getChild('VariableDefinition') ??
                    n.getChild('TypeIdentifier') ??
                    n.getChild('TypeDefinition') ??
                    n.getChild('DefName'))
          if (id) owners.unshift(text.slice(id.from, id.to))
        }
      }
      const owner = owners.at(-1)
      if (lang === 'java' && kind === 'property' && owner) {
        const annotations = node.parent?.parent?.getChild('Modifiers')?.getChildren('MarkerAnnotation')
        if (
          annotations?.some((a) => {
            const annotation = text.slice(a.from, a.to)
            return annotation === '@lombok.Getter' || (importsGetter && annotation === '@Getter')
          })
        ) {
          const getter = 'get' + name[0].toUpperCase() + name.slice(1)
          getters ??= new Map()
          if (!getters.has(getter)) getters.set(getter, new Set())
          getters.get(getter)!.add(owner)
        }
      }
      const qualifiers = owners.length > 1 ? owners : undefined
      if (kind === 'parameter') {
        for (let n = node.parent; n; n = n.parent) {
          if (/Function|Method|FuncDecl|Constructor/.test(n.name) && n.name !== 'FunctionDeclarator') {
            scope = [n.from, n.to]
            break
          }
        }
      }
      const params =
        lang === 'java' && kind === 'function' ? node.parent?.getChild('FormalParameters') : undefined
      const args = params
        ? text.slice(params.from, params.to)
        : kind === 'function'
          ? text.slice(to, to + 120).match(/^\s*(\([^)\n]*\))/)?.[1]
          : undefined
      let bodyEnd: number | undefined
      if (kind === 'function' || kind === 'class') {
        let declaration = node.parent
        if (lang === 'cpp' && kind === 'function') {
          while (
            declaration &&
            !/^(FunctionDefinition|Declaration|FieldDeclaration)$/.test(declaration.name)
          )
            declaration = declaration.parent
        }
        bodyEnd = declaration?.to
      } else if (kind === 'property') {
        bodyEnd = node.parent?.to
      }
      const symbol = { path, from, to, name, kind, scope, owner, qualifiers, detail: args, bodyEnd }
      symbols.push(symbol)
      if (lang !== 'js' && (kind === 'property' || kind === 'variable')) {
        const type = fieldType(lang, node, text)
        if (type) fields.set(symbol, text.slice(type.from, type.to))
      }
    },
  })
  if (fields.size) {
    const types = new Map<string, SymbolInfo | undefined>()
    for (const s of symbols) {
      if (s.kind === 'class') types.set(s.name, types.has(s.name) ? undefined : s)
    }
    for (const [field, name] of fields) {
      const type = types.get(name)
      if (type) field.typeRef = { path, from: type.from, to: type.to, name }
    }
  }
  return { symbols, tokens, issues, getters }
}

// Resolve common receiver declarations without running a compiler or importing a project.
function receiverType(source: string, language: string, receiver: string) {
  if (!/^\w+$/.test(receiver)) return receiver
  const lines = source.slice(-16000).split('\n').reverse()
  const assign = new RegExp('\\b' + receiver + '\\s*(?::\\s*(\\w+))?\\s*=\\s*(.+)')
  const typed = new RegExp('\\b(\\w+)(?:<[^;={}]+>)?\\s+[*&]?\\s*' + receiver + '\\s*(?:[=,;){]|$)')
  const rust = new RegExp('\\b' + receiver + '\\s*:\\s*(?:&\\s*)?(?:mut\\s+)?([A-Z]\\w*)')
  for (const line of lines) {
    if (!line.includes(receiver)) continue
    if (language === 'java' || language === 'cpp') {
      const name = line.match(typed)?.[1]
      if (name && !['return', 'new', 'auto', 'var'].includes(name)) return name
    }
    if (language === 'rs') {
      const name = rust.exec(line)?.[1]
      if (name) return name
    }
    const match = assign.exec(line)
    if (!match) continue
    const value = match[2]
    if (match[1]) return match[1]
    if (language === 'py') {
      if (value.startsWith('[')) return 'list'
      if (value.startsWith('{')) return 'dict'
      if (/^["']/.test(value)) return 'str'
    }
    const cls = value.match(/^(?:new\s+)?([A-Z]\w*)\s*(?:[({;]|::)/)?.[1]
    if (cls) return cls
  }
  return receiver
}

// Restrict offline Rust checks to a single primitive literal with an explicit
// type. Expressions, aliases and conversions need a compiler.
function rustLiteral(node: SyntaxNode, text: string): LocalProblem | undefined {
  const type = node.getChild(':')?.nextSibling
  const value = node.getChild('=')?.nextSibling
  if (type?.name !== 'TypeIdentifier' || !value || value.nextSibling?.name !== ';') return
  const expected = text.slice(type.from, type.to)
  const required = /^[iu](8|16|32|64|128|size)$/.test(expected)
    ? 'Integer'
    : /^f(32|64)$/.test(expected)
      ? 'Float'
      : expected === 'bool'
        ? 'Boolean'
        : expected === 'char'
          ? 'Char'
          : undefined
  if (
    !required ||
    required === value.name ||
    !['Integer', 'Boolean', 'String', 'Char', 'Float'].includes(value.name)
  )
    return
  return {
    code: 'java.incompatible',
    actual: value.name === 'String' ? '&str' : value.name,
    expected,
    from: value.from,
    to: value.to,
    severity: 'error',
  }
}

export class ProjectIndex {
  files = new Map<string, Indexed>()
  contents = new Map<string, string>()
  links = new LinkIndex(this.contents)
  update(path: string, text: string) {
    this.links.clear(path)
    this.contents.set(path, text)
    this.files.delete(path)
  }
  get(path: string) {
    if (!this.files.has(path)) {
      const file = indexText(path, this.contents.get(path) ?? '')
      const lang = typeOf(path)
      if (languages.has(lang) || (markup.has(lang) && lang !== 'md'))
        file.symbols = this.links.get(path).symbols
      this.files.set(path, file)
    }
    return this.files.get(path)!
  }
  *related(path: string) {
    yield this.get(path)
    for (const file of this.contents.keys())
      if (file !== path && localCandidate(path, file) && family(file) === family(path))
        yield this.get(file)
  }
  token(path: string, pos: number) {
    return this.get(path).tokens.find((t) => t.from <= pos && pos <= t.to)
  }
  private owner(path: string, pos: number, receiver: string) {
    const before = this.contents.get(path)?.slice(0, pos) ?? ''
    if (['self', 'this', 'Self'].includes(receiver)) {
      const method = this.get(path).symbols.find(
        (s) => s.kind === 'function' && s.owner && s.from <= pos && (s.bodyEnd ?? 0) >= pos,
      )
      if (method?.owner) return method.owner
    }
    return receiverType(before, family(path), receiver)
  }
  definitions(path: string, pos: number): SymbolInfo[] {
    const text = this.contents.get(path) ?? ''
    const lang = family(path)
    if (lang !== 'java') {
      const linked = this.links.definitions(path, pos)
      if (linked) return linked
    }
    const includes = lang === 'cpp' ? [...text.matchAll(/^\s*#\s*include\s*[<"]([^>"]+)[>"]/gm)] : []
    for (const include of includes) {
      const name = include[1]
      const start = include.index! + include[0].indexOf(name)
      if (pos < start || pos > start + name.length) continue
      const same = path.slice(0, path.lastIndexOf('/') + 1) + name
      const paths = this.contents.has(same)
        ? [same]
        : [...this.contents.keys()].filter((p) => p === name || p.endsWith('/' + name))
      return paths.map((path) => ({ path, name, kind: 'file', from: 0, to: 0 }))
    }
    const token = this.token(path, pos)
    if (!token) return []
    const receiver = text
      .slice(Math.max(0, token.from - 100), token.from)
      .match(/(\w+)(?:\(\)|\{\})?(?:\.|::|->)$/)?.[1]
    // Standard library paths cannot refer to unqualified project functions.
    const qualified = text.slice(Math.max(0, token.from - 256), token.from)
    if (family(path) === 'rs' && /\b(?:std|alloc|core)::(?:\w+::)*$/.test(qualified)) return []
    if (family(path) === 'cpp' && /\bstd::(?:\w+::)*$/.test(qualified)) return []
    let name = token.name,
      mod: string | undefined
    if (lang === 'rs') {
      const imports = [...text.matchAll(/\buse\s+((?:\w+::)+)(\w+)(?:\s+as\s+(\w+))?\s*;/g)]
      const binding = imports.find((m) => (m[3] || m[2]) === name)
      if (binding) {
        if (/^(?:std|core|alloc)::/.test(binding[1])) return []
        name = binding[2]
        mod = binding[1].split('::').at(-2)
      } else if (
        qualified.endsWith('::') &&
        receiver &&
        /^[a-z]/.test(receiver) &&
        !['self', 'super', 'crate'].includes(receiver)
      )
        mod = receiver
    }
    let goDirectory: string | undefined
    if (lang === 'go') {
      goDirectory = parent(path)
      if (receiver) {
        const imported = [
          ...text.matchAll(/(?:\bimport\s+|^\s*)(?:(\w+)\s+)?["\x60]([^"\x60]+)["\x60]/gm),
        ].find((m) => (m[1] || fileName(m[2])) === receiver)
        if (imported) {
          const id = imported[2]
          const possibilities = [...this.contents]
            .flatMap(([file, doc]) => {
              if (fileName(file) !== 'go.mod') return []
              const prefix = /^\s*module\s+["]?([^\s"]+)/m.exec(doc)?.[1]
              if (!prefix || (id !== prefix && !id.startsWith(prefix + '/'))) return []
              return [
                { prefix, dir: [parent(file), id.slice(prefix.length + 1)].filter(Boolean).join('/') },
              ]
            })
            .sort((a, b) => b.prefix.length - a.prefix.length)
          const vendor = [...this.contents.keys()]
            .filter((p) => family(p) === 'go' && ('/' + parent(p)).endsWith('/vendor/' + id))
            .map(parent)
          goDirectory = vendor[0] ?? possibilities[0]?.dir
          if (goDirectory === undefined) return []
        }
      }
    }
    const className = receiver && this.owner(path, token.from, receiver)
    const result: { symbol: SymbolInfo; score: number }[] = []
    for (const file of this.related(path))
      for (const s of file.symbols) {
        if (s.name !== name) continue
        if (goDirectory !== undefined && parent(s.path) !== goDirectory) continue
        if (
          mod &&
          !['self', 'super', 'crate'].includes(mod) &&
          s.owner !== mod &&
          fileName(s.path) !== mod + '.rs' &&
          !('/' + s.path).endsWith('/' + mod + '/mod.rs')
        )
          continue
        const local = s.path === path,
          inScope = local && s.scope && s.scope[0] <= pos && pos <= s.scope[1]
        if (s.scope && !inScope && !(s.owner && ['function', 'property'].includes(s.kind))) continue
        let score = local ? 10 : 0
        if (inScope && s.scope) score += 20 + 1 / (1 + s.scope[1] - s.scope[0])
        if (local && s.from === token.from) score += 100
        if (className && s.owner === className) score += 50
        if (!local && text.includes(fileName(s.path).split('.')[0])) score += 5
        if (includes.some((m) => s.path === m[1] || s.path.endsWith('/' + m[1]))) score += 15
        if (receiver && s.owner) score += 4
        result.push({ symbol: s, score })
      }
    if (lang === 'java') {
      const foreign = this.links.definitions(path, pos) ?? []
      if (!result.length || foreign.some((h) => typeOf(h.path) === 'kt')) return foreign
    }
    const best = result.sort((a, b) => b.score - a.score)[0]?.score
    return result.filter((r) => r.score === best).map((r) => r.symbol)
  }
  highlight(path: string, pos: number): Location[] {
    const defs = this.definitions(path, pos)
    if (defs.length !== 1) return []
    return [...defs.filter((s) => s.path === path), ...this.references(path, pos, true)]
  }
  private getterOwner(path: string, token: Token) {
    if (!token.getterReceiver) return
    let symbol: SymbolInfo | undefined
    for (const s of this.get(path).symbols)
      if (
        s.name === token.getterReceiver &&
        s.from < token.from &&
        s.scope &&
        s.scope[0] <= token.from &&
        token.from < s.scope[1]
      )
        symbol = s
    if (!symbol || !['parameter', 'variable', 'property'].includes(symbol.kind)) return
    // Avoid guessing from an out-of-scope assignment or a similarly named
    // class in a different package. Keep unresolved references in the list.
    return this.contents
      .get(path)
      ?.slice(Math.max(0, symbol.from - 128), symbol.from)
      .match(/(?:^|[^.\w$])([A-Za-z_$][\w$]*)\s+$/)?.[1]
  }
  references(path: string, pos: number, localOnly = false): Location[] {
    const lang = typeOf(path)
    if (languages.has(lang) || markup.has(lang)) return this.links.references(path, pos, localOnly)
    const token = this.token(path, pos)
    if (!token) return []
    const results: Location[] = []
    const defs = this.definitions(path, pos)
    if (!defs.length && !token.getterReceiver) return []
    if (defs.length > 1) return []
    // A generated getter has no method declaration. Only discard a match
    // when both receiver classes have their own getter and unique names.
    const owners = new Set<string>()
    if (!defs.length && token.getterReceiver) {
      const seen = new Set<string>(),
        ambiguous = new Set<string>()
      for (const entry of this.related(path)) {
        for (const owner of entry.getters?.get(token.name) ?? []) owners.add(owner)
        for (const s of entry.symbols)
          if (s.kind === 'class') {
            if (seen.has(s.name)) ambiguous.add(s.name)
            seen.add(s.name)
          }
      }
      for (const name of ambiguous) owners.delete(name)
    }
    const receiver = owners.size > 1 && this.getterOwner(path, token)
    const scope = defs.length === 1 && !defs[0].owner ? defs[0].scope : undefined
    for (const file of this.contents.keys()) {
      if ((localOnly || scope) && file !== path) continue
      if (!localCandidate(path, file) || family(file) !== family(path)) continue
      for (const t of this.get(file).tokens)
        if (t.name === token.name && !t.declaration) {
          if (scope && (t.from < scope[0] || t.to > scope[1])) continue
          if (receiver && owners.has(receiver) && t.getterReceiver) {
            const other = this.getterOwner(file, t)
            if (other && owners.has(other) && other !== receiver) continue
          }
          if (defs.length === 1) {
            const matches = this.definitions(file, t.from)
            if (
              matches.length !== 1 ||
              matches[0].path !== defs[0].path ||
              matches[0].from !== defs[0].from
            )
              continue
          }
          results.push({ path: file, from: t.from, to: t.to })
          if (results.length === 500) return results
        }
    }
    if (lang === 'java' && !localOnly && [...this.contents.keys()].some((p) => typeOf(p) === 'kt')) {
      results.push(...this.links.references(path, pos).filter((h) => typeOf(h.path) === 'kt'))
    }
    return results
  }
  complete(path: string, pos: number): Suggestion[] {
    const lang = family(path),
      before = this.contents.get(path)?.slice(0, pos) ?? ''
    const member = before.match(/([\w$]+)(?:\.|::|->)[\w$]*$/)?.[1]
    const prefix = before.match(/[\w$]+$/)?.[0].toLowerCase() ?? ''
    const options = new Map<string, Suggestion>()
    const add = (label: string, type: string, detail?: string, boost = 0) => {
      if (!options.has(label) && label.toLowerCase().startsWith(prefix))
        options.set(label, { label, type, detail, boost })
    }
    const tag = member && this.owner(path, pos, member)
    const methods = tag ? builtinMembers[lang]?.[tag] : undefined
    if (methods) {
      for (const method of methods.split(' ')) add(method, 'method', tag, 6)
    } else {
      for (const file of this.related(path))
        for (const s of file.symbols) {
          if (member && !['function', 'property'].includes(s.kind)) continue
          if (
            s.scope &&
            !(member && s.owner) &&
            (s.path !== path || pos < s.scope[0] || pos > s.scope[1])
          )
            continue
          if (member && tag !== member && s.owner !== tag) continue
          add(s.name, s.kind, s.detail ?? fileName(s.path), s.path === path ? 5 : 2)
        }
      if (!member) keywords[lang]?.split(' ').forEach((name) => add(name, 'keyword'))
      if (!member || !options.size)
        for (const token of this.get(path).tokens) {
          if (pos !== token.to && token.name.length > 1) add(token.name, 'text', undefined, -5)
        }
    }
    return [...options.values()].slice(0, 250)
  }
}
