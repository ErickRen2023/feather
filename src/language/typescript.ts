import { Components, component } from './vue'
import { parserFor, prepareParser } from './parsers'
import { ScriptGraph, scriptName, scriptPath, library } from './scriptGraph'
import ts from 'typescript'
import { type Suggestion, type Location, type Issue, type SymbolInfo, family } from './model'

// Bundle the declaration files with the worker. No project text is sent to a server.
const declarations = import.meta.glob(
  [
    '/node_modules/typescript/lib/lib.es5.d.ts',
    '/node_modules/typescript/lib/lib.es20{15,16,17,18,19,20,21,22,23,24}*.d.ts',
    '/node_modules/typescript/lib/lib.dom*.d.ts',
    '/node_modules/typescript/lib/lib.decorators*.d.ts',
  ],
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>

const root = '/project/'
const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.Preserve,
  strict: true,
  maxNodeModuleJsDepth: 12,
  allowJs: true,
  checkJs: true,
  noEmit: true,
  skipLibCheck: true,
  allowImportingTsExtensions: true,
  resolveJsonModule: true,
  baseUrl: root,
  paths: { '@/*': ['src/*'] },
  lib: ['lib.es2024.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
}
const kindMap: Record<string, string> = {
  const: 'constant',
  let: 'variable',
  var: 'variable',
  alias: 'variable',
  type: 'type',
  interface: 'interface',
  property: 'property',
  parameter: 'variable',
  module: 'namespace',
  warning: 'text',
}
// Follow the element of an array and the non-null branch of an optional
// type. Do not guess a single target for a union of distinct object types.
function memberType(node: ts.TypeNode): ts.EntityName | undefined {
  if (ts.isArrayTypeNode(node)) return memberType(node.elementType)
  if (
    ts.isParenthesizedTypeNode(node) ||
    (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword)
  )
    return memberType(node.type)
  if (ts.isUnionTypeNode(node)) {
    const types = node.types.filter(
      (t) =>
        t.kind !== ts.SyntaxKind.UndefinedKeyword &&
        !(ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword),
    )
    if (types.length === 1) return memberType(types[0])
  }
  if (!ts.isTypeReferenceNode(node)) return
  if (
    ts.isIdentifier(node.typeName) &&
    /^(Array|ReadonlyArray)$/.test(node.typeName.text) &&
    node.typeArguments?.length === 1
  )
    return memberType(node.typeArguments[0])
  return node.typeName
}

export class ScriptService {
  private files = new Map<string, { version: number; snapshot: ts.IScriptSnapshot }>()
  private services = new Map<string, ts.LanguageService>()
  private configs = new Map<ts.LanguageService, ts.CompilerOptions>()
  private version = 0
  private graph: ScriptGraph
  private libraries = new Set<string>()
  private modules = new Map<string, string>()
  private components = new Components()
  private pending = new Map<string, string>()
  private documents = new Map<string, string>()
  async prepare() {
    if (!this.pending.size) return
    await prepareParser('vue')
    for (const [path, text] of this.pending) {
      const file = component(parserFor(path)!, path, text)
      this.components.set(path, file)
      this.update(path, file.code, true)
    }
    this.pending.clear()
  }
  constructor(contents: Map<string, string>) {
    this.graph = new ScriptGraph(this.documents)
    for (const [name, text] of Object.entries(declarations))
      this.store(name.slice(name.lastIndexOf('/')), text)
    for (const [path, text] of contents) this.update(path, text)
  }
  private read = (name: string) => {
    const snapshot = this.files.get(name)?.snapshot
    return snapshot?.getText(0, snapshot.getLength())
  }
  private project(path: string) {
    const exists = (file: string) => this.files.has(file)
    const name = scriptName(path)
    if (library(path) && !this.libraries.has(name)) {
      this.libraries.add(name)
      this.version++
    }
    const dir = name.slice(0, name.lastIndexOf('/'))
    const candidates = ['tsconfig.json', 'jsconfig.json'].map(
      (name) => ts.findConfigFile(dir, exists, name) ?? '',
    )
    const config = candidates.sort((a, b) => b.length - a.length)[0]
    const existing = this.services.get(config)
    if (existing) return existing
    let compiler = options
    let references: readonly ts.ProjectReference[] | undefined
    const readDirectory = (dir: string) =>
      [...this.files.keys()].filter((p) => p.startsWith(dir + '/') && !library(p) && family(p) === 'js')
    if (config) {
      const base = config.slice(0, config.lastIndexOf('/'))
      const parsed = ts.parseConfigFileTextToJson(config, this.read(config)!)
      if (!parsed.error) {
        // Resolve extends and relative paths with the same in-memory snapshots as
        // the editor. Never consult the host filesystem or load compiler plugins.
        const { options: configured, projectReferences } = ts.parseJsonConfigFileContent(
          parsed.config,
          {
            fileExists: exists,
            readFile: this.read,
            useCaseSensitiveFileNames: true,
            readDirectory,
          },
          base,
          {},
          config,
        )
        references = projectReferences
        compiler = {
          ...options,
          paths: undefined,
          baseUrl: undefined,
          ...configured,
          noEmit: true,
          allowJs: true,
        }
      }
    }
    const paths = { ...compiler.paths }
    const scope = config ? config.slice(0, config.lastIndexOf('/') + 1) : root
    for (const [name, base] of this.modules) {
      const prefix = base + '/'
      if (
        this.files.has(scope + 'node_modules/' + name + '/package.json') ||
        this.files.has(root + 'node_modules/' + name + '/package.json')
      )
        continue
      paths[name] ??= [prefix + 'src/index', prefix + 'index', base]
      paths[name + '/*'] ??= [prefix + 'src/*', prefix + '*']
    }
    // Read literal Vite aliases without importing or evaluating the config.
    for (const [key, text] of this.documents)
      if (
        /(^|\/)vite\.config\.[mc]?[jt]s$/.test(key) &&
        !library(key) &&
        name.startsWith(root + key.slice(0, key.lastIndexOf('/') + 1))
      ) {
        const alias = /\balias\s*:\s*\{([^}]+)\}/.exec(text)?.[1] ?? ''
        for (const m of alias.matchAll(
          /['"]?([~@$\w-]+)['"]?\s*:\s*(?:(?:\w+\.)?resolve\(\s*__dirname\s*,\s*|(?:fileURLToPath\(\s*)?new URL\(\s*)?['"](?:\.\/|\/)?([\w./-]+)['"]/g,
        )) {
          const target = root + key.slice(0, key.lastIndexOf('/') + 1) + m[2].replace(/\/$/, '')
          paths[m[1] + '/*'] = [target + '/*']
          paths[m[1]] = [target]
        }
      }
    compiler = { ...compiler, paths }
    const host: ts.LanguageServiceHost & { useSourceOfProjectReferenceRedirect: () => boolean } = {
      getProjectReferences: () => references,
      useSourceOfProjectReferenceRedirect: () => true,
      readDirectory,
      useCaseSensitiveFileNames: () => true,

      getCompilationSettings: () => compiler,
      getProjectVersion: () => String(this.version),
      getScriptFileNames: () =>
        [...this.files.keys()].filter(
          (p) =>
            this.libraries.has(p) ||
            (p.startsWith(scope) &&
              family(p) === 'js' &&
              (!library(p) || /\/node_modules\/@types\/node\/index.d.ts$/.test(p))),
        ),
      getScriptVersion: (p) => String(this.files.get(p)?.version ?? 0),
      getScriptSnapshot: (p) => this.files.get(p)?.snapshot,
      getCurrentDirectory: () => root,
      getDefaultLibFileName: () => '/lib.es2024.d.ts',
      fileExists: (p) => this.files.has(p),
      readFile: this.read,
    }
    const service = ts.createLanguageService(host)
    this.configs.set(service, compiler)
    this.services.set(config, service)
    return service
  }
  private store(name: string, text: string) {
    this.files.set(name, { version: ++this.version, snapshot: ts.ScriptSnapshot.fromString(text) })
  }
  update(path: string, text: string, virtual = false) {
    if (path.endsWith('.vue') && !virtual) {
      if (this.components.get(path)?.text !== text) this.pending.set(path, text)
      else this.pending.delete(path)
      return
    }
    this.documents.set(path, text)
    if (!virtual && family(path) !== 'js' && family(path) !== 'json') return
    if (this.read(scriptName(path)) === text) return
    if (/(^|\/)package\.json$/.test(path) && !library(path)) {
      const pkg = ts.parseConfigFileTextToJson(path, text).config
      for (const [name, dir] of this.modules)
        if (dir === scriptName(path).slice(0, -13)) this.modules.delete(name)
      if (pkg?.name && typeof pkg.name === 'string')
        this.modules.set(pkg.name, scriptName(path).slice(0, -13))
    }
    if (family(path) === 'json' || !this.files.has(scriptName(path))) {
      for (const service of this.services.values()) service.dispose()
      this.services.clear()
      this.configs.clear()
    }
    this.store(scriptName(path), text)
  }
  forget(paths: string[]) {
    if (!paths.length) return
    for (const path of paths) {
      this.pending.delete(path)
      this.documents.delete(path)
      this.components.delete(path)
      this.files.delete(scriptName(path))
      this.libraries.delete(scriptName(path))
    }
    this.bindings.clear()
    this.graph = new ScriptGraph(this.documents)
    for (const service of this.services.values()) service.dispose()
    this.services.clear()
    this.configs.clear()
    this.version++
  }
  source(path: string) {
    return this.components.get(path)?.text ?? this.read(scriptName(path))
  }
  async plan(path: string, focus?: string, allowBundled = false) {
    await this.prepare()
    const service = this.project(path)
    const plan = this.graph.plan(path, this.configs.get(service) ?? options, focus)
    if (
      plan.node &&
      allowBundled &&
      ![...this.files.keys()].some((p) => p.endsWith('/node_modules/@types/node/index.d.ts'))
    ) {
      for (const [name, text] of Object.entries((await import('./nodeTypes')).default)) {
        this.store(root + name.slice(1), text)
      }
    }
    return plan
  }
  outline(path: string, symbols: SymbolInfo[]): SymbolInfo[] {
    const program = this.project(path).getProgram()
    const source = program?.getSourceFile(scriptName(path))
    if (!program || !source) return symbols
    const checker = program.getTypeChecker()
    const entries = new Map(symbols.map((symbol) => [symbol.from, symbol]))
    function visit(node: ts.Node) {
      if (
        ts.isVariableDeclaration(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isPropertySignature(node) ||
        ts.isPropertyAssignment(node) ||
        ts.isTypeAliasDeclaration(node)
      ) {
        const symbol = entries.get(node.name.getStart(source))
        if (symbol) {
          // A variable statement can contain several declarations. Each has its own end.
          const item: SymbolInfo = { ...symbol, bodyEnd: node.end }
          entries.set(item.from, item)
          const annotation = ts.isPropertyAssignment(node) ? undefined : node.type
          const type = annotation && memberType(annotation)
          if (annotation && type) {
            let target = checker.getSymbolAtLocation(type)
            if (target && target.flags & ts.SymbolFlags.Alias) target = checker.getAliasedSymbol(target)
            const decl = target?.declarations?.find(
              (d) =>
                ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d) || ts.isTypeAliasDeclaration(d),
            )
            const file = decl?.getSourceFile()
            if (decl?.name && file?.fileName.startsWith(root)) {
              item.detail = ': ' + annotation.getText(source)
              item.typeRef = {
                path: scriptPath(file.fileName),
                name: decl.name.text,
                from: decl.name.getStart(file),
                to: decl.name.end,
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    for (const item of this.components.get(path)?.fields ?? []) entries.set(item.from, item)
    return [...entries.values()]
  }
  private usages(fileName: string, pos: number) {
    const service = this.project(scriptPath(fileName))
    const groups = service.findReferences(fileName, pos) ?? []
    const program = service.getProgram()
    const imports = new Map<string, ts.Statement[]>()
    // A renamed import can occur in both the original and the alias group.
    // isDefinition is optional when the lookup starts at a call site.
    return groups.flatMap(({ definition, references }) =>
      references.filter((hit) => {
        if (hit.isDefinition || !hit.fileName.startsWith(root) || library(hit.fileName)) return false
        const start = hit.textSpan.start
        if (hit.fileName === definition.fileName && start === definition.textSpan.start) return false
        let spans = imports.get(hit.fileName)
        if (!spans) {
          const statements = program?.getSourceFile(hit.fileName)?.statements ?? []
          spans = statements.filter(
            (s) =>
              ts.isImportDeclaration(s) || ts.isImportEqualsDeclaration(s) || ts.isExportDeclaration(s),
          )
          imports.set(hit.fileName, spans)
        }
        return !spans.some((s) => s.pos <= start && start < s.end)
      }),
    )
  }
  private bindings = new Map<string, Location>()
  private implementation(hit: Location): Location {
    const candidates = this.graph.sources.get(hit.path)
    if (!candidates?.length) return hit
    const name = this.source(hit.path)?.slice(hit.from, hit.to)
    if (!name) return hit
    for (const path of candidates) {
      const text = this.source(path)
      if (!text || text.length > 500000) continue
      const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest)
      for (const statement of source.statements) {
        if (
          !ts.canHaveModifiers(statement) ||
          !ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
        )
          continue
        const declarations = ts.isVariableStatement(statement)
          ? statement.declarationList.declarations
          : ts.isFunctionDeclaration(statement) ||
              ts.isClassDeclaration(statement) ||
              ts.isInterfaceDeclaration(statement) ||
              ts.isTypeAliasDeclaration(statement)
            ? [statement]
            : []
        for (const decl of declarations)
          if (decl.name?.getText(source) === name) {
            const from = decl.name.getStart(source)
            this.bindings.set(path + ':' + from, hit)
            return { path, from, to: decl.name.end }
          }
      }
    }
    return hit
  }
  locations(path: string, pos: number, references: boolean): Location[] {
    const lookup = (p: string, i: number) => this.lookup(p, i, false)
    const bound = this.components.definition(path, pos, lookup)
    if (!references) return bound ?? lookup(path, pos)
    const hits = this.lookup(path, pos, true)
    for (const target of bound ?? lookup(path, pos))
      hits.push(...this.components.references(target, lookup))
    return hits.filter((h, i) => hits.findIndex((t) => h.path === t.path && h.from === t.from) === i)
  }
  private lookup(path: string, pos: number, references: boolean): Location[] {
    if (references) {
      const text = this.source(path) ?? ''
      const start = pos - (text.slice(0, pos).match(/[\w$]+$/)?.[0].length ?? 0)
      const declaration = this.bindings.get(path + ':' + start)
      if (declaration && declaration.path !== path)
        return this.locations(declaration.path, declaration.from, true)
    }
    const hits = references
      ? this.usages(scriptName(path), pos)
      : this.project(path).getDefinitionAtPosition(scriptName(path), pos)
    return (hits ?? [])
      .filter((h) => {
        if (references || h.fileName !== scriptName(path)) return true
        const begin = h.textSpan.start
        // TS returns the unresolved import alias itself when the package is missing.
        return !this.project(path)
          .getProgram()
          ?.getSourceFile(h.fileName)
          ?.statements.some((s) => ts.isImportDeclaration(s) && s.pos <= begin && begin < s.end)
      })
      .filter((h) => h.fileName.startsWith(root) || this.files.has(h.fileName))
      .map((h) => ({
        path: scriptPath(h.fileName),
        from: h.textSpan.start,
        to: h.textSpan.start + h.textSpan.length,
      }))
      .map((h) => {
        if (references) return h
        const file = this.components.get(h.path)
        return file?.anchor &&
          (!h.from || h.from >= file.text.length || /^export\b/.test(file.text.slice(h.from)))
          ? file.anchor
          : this.implementation(h)
      })
  }
  implementations(path: string, pos: number): Location[] {
    return (this.project(path).getImplementationAtPosition(scriptName(path), pos) ?? [])
      .filter((h) => h.fileName.startsWith(root) || this.files.has(h.fileName))
      .map((h) => ({
        path: scriptPath(h.fileName),
        from: h.textSpan.start,
        to: h.textSpan.start + h.textSpan.length,
      }))
  }
  complete(path: string, pos: number): Suggestion[] {
    const suggestions = this.project(path).getCompletionsAtPosition(scriptName(path), pos, {
      includeCompletionsForModuleExports: false,
      includeCompletionsWithInsertText: false,
    })
    if (!suggestions) return []
    const snapshot = this.files.get(scriptName(path))!.snapshot
    const prefix =
      snapshot
        .getText(Math.max(0, pos - 150), pos)
        .match(/[\w$]+$/)?.[0]
        .toLowerCase() ?? ''
    const list = suggestions.entries
      .filter((e) => !e.name.startsWith('__') && (!prefix || e.name.toLowerCase().startsWith(prefix)))
      .slice(0, 350)
    return list.map((e) => ({
      label: e.name,
      type: kindMap[e.kind] ?? e.kind,
      detail: e.kind,
      boost: e.sortText === '11' ? 8 : 0,
    }))
  }
  hover(path: string, pos: number) {
    const bound = this.components.definition(path, pos, (p, i) => this.lookup(p, i, false))
    if (bound?.length === 1)
      return this.source(bound[0].path)?.slice(bound[0].from, bound[0].to) + ' · ' + bound[0].path
    const info = this.project(path).getQuickInfoAtPosition(scriptName(path), pos)
    return info
      ? [ts.displayPartsToString(info.displayParts), ts.displayPartsToString(info.documentation)]
          .filter(Boolean)
          .join('\n\n')
      : ''
  }
  highlight(path: string, pos: number) {
    const name = scriptName(path)
    return (this.project(path).getDocumentHighlights(name, pos, [name]) ?? []).flatMap((group) =>
      group.highlightSpans.map(({ textSpan }) => ({
        path,
        from: textSpan.start,
        to: textSpan.start + textSpan.length,
      })),
    )
  }
  signature(path: string, pos: number): import('./model').Signature | undefined {
    const help = this.project(path).getSignatureHelpItems(scriptName(path), pos, undefined)
    const item = help?.items[help.selectedItemIndex]
    if (!help || !item) return
    const display = ts.displayPartsToString
    let label = display(item.prefixDisplayParts),
      active: [number, number] | undefined
    item.parameters.forEach((param, i) => {
      if (i) label += display(item.separatorDisplayParts)
      const from = label.length
      label += display(param.displayParts)
      if (i === help.argumentIndex) active = [from, label.length]
    })
    return {
      label: label + display(item.suffixDisplayParts),
      active,
      documentation: display(item.documentation),
    }
  }
  issues(path: string): Issue[] {
    const name = scriptName(path)
    const syntax = this.project(path).getSyntacticDiagnostics(name)
    const diagnostics = syntax.length
      ? syntax
      : this.project(path)
          .getSemanticDiagnostics(name)
          .filter((d) => ![7016, 7026, 2580, 2591, 2875].includes(d.code))
    const vue = this.components.get(path)
    return diagnostics
      .filter(
        (d) =>
          !vue ||
          (vue.scripts.some((s) => s.from <= (d.start ?? 0) && (d.start ?? 0) < s.to) &&
            ![2304, 7006, 2339].includes(d.code)),
      )
      .slice(0, 80)
      .map((d) => ({
        from: d.start ?? 0,
        to: (d.start ?? 0) + (d.length ?? 0),
        message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
        severity: d.category === ts.DiagnosticCategory.Error ? 'error' : 'warning',
      }))
  }
}
