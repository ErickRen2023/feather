import ts from 'typescript'
import { type Suggestion, type Location, type Issue, family } from './model'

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
export class ScriptService {
  private files = new Map<string, { version: number; snapshot: ts.IScriptSnapshot }>()
  private service: ts.LanguageService
  private version = 0
  constructor(contents: Map<string, string>) {
    for (const [name, text] of Object.entries(declarations))
      this.store(name.slice(name.lastIndexOf('/')), text)
    for (const [path, text] of contents) this.update(path, text)
    this.service = ts.createLanguageService({
      getCompilationSettings: () => options,
      getProjectVersion: () => String(this.version),
      getScriptFileNames: () =>
        [...this.files.keys()].filter((p) => p.startsWith(root) && family(p) === 'js'),
      getScriptVersion: (p) => String(this.files.get(p)?.version ?? 0),
      getScriptSnapshot: (p) => this.files.get(p)?.snapshot,
      getCurrentDirectory: () => root,
      getDefaultLibFileName: () => '/lib.es2024.d.ts',
      fileExists: (p) => this.files.has(p),
      readFile: (p) => {
        const file = this.files.get(p)
        return file?.snapshot.getText(0, file.snapshot.getLength())
      },
    })
  }
  private store(name: string, text: string) {
    this.files.set(name, { version: ++this.version, snapshot: ts.ScriptSnapshot.fromString(text) })
  }
  update(path: string, text: string) {
    if (family(path) === 'js' || family(path) === 'json') this.store(root + path, text)
  }
  private usages(fileName: string, pos: number) {
    const groups = this.service.findReferences(fileName, pos) ?? []
    const program = this.service.getProgram()
    const imports = new Map<string, ts.Statement[]>()
    // A renamed import can occur in both the original and the alias group.
    // isDefinition is optional when the lookup starts at a call site.
    return groups.flatMap(({ definition, references }) =>
      references.filter((hit) => {
        if (hit.isDefinition || !hit.fileName.startsWith(root)) return false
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
  locations(path: string, pos: number, references: boolean): Location[] {
    const hits = references
      ? this.usages(root + path, pos)
      : this.service.getDefinitionAtPosition(root + path, pos)
    return (hits ?? [])
      .filter((h) => h.fileName.startsWith(root))
      .map((h) => ({
        path: h.fileName.slice(root.length),
        from: h.textSpan.start,
        to: h.textSpan.start + h.textSpan.length,
      }))
  }
  implementations(path: string, pos: number): Location[] {
    return (this.service.getImplementationAtPosition(root + path, pos) ?? [])
      .filter((h) => h.fileName.startsWith(root))
      .map((h) => ({
        path: h.fileName.slice(root.length),
        from: h.textSpan.start,
        to: h.textSpan.start + h.textSpan.length,
      }))
  }
  complete(path: string, pos: number): Suggestion[] {
    const suggestions = this.service.getCompletionsAtPosition(root + path, pos, {
      includeCompletionsForModuleExports: false,
      includeCompletionsWithInsertText: false,
    })
    if (!suggestions) return []
    const snapshot = this.files.get(root + path)!.snapshot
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
    const info = this.service.getQuickInfoAtPosition(root + path, pos)
    return info ? ts.displayPartsToString(info.displayParts) : ''
  }
  issues(path: string): Issue[] {
    const name = root + path
    const syntax = this.service.getSyntacticDiagnostics(name)
    const diagnostics = syntax.length
      ? syntax
      : this.service
          .getSemanticDiagnostics(name)
          .filter((d) => ![2307, 2792, 7016, 7026, 2580, 2591, 2875].includes(d.code))
    return diagnostics.slice(0, 80).map((d) => ({
      from: d.start ?? 0,
      to: (d.start ?? 0) + (d.length ?? 0),
      message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
      severity: d.category === ts.DiagnosticCategory.Error ? 'error' : 'warning',
    }))
  }
}
