import type { Parser } from '@lezer/common'
import ts from 'typescript'
import type { Location, SymbolInfo } from './model'

const camel = (s: string) => s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
const pascal = (s: string) => camel(s).replace(/^./, (c) => c.toUpperCase())
const contains = (loc: Location, pos: number) => loc.from <= pos && pos <= loc.to

// Overlay script blocks and template expressions on a blank document. Ranges
// stay in the editor's UTF-16 coordinate space, including CR-normalized lines.
export function component(parser: Parser, path: string, text: string) {
  const scripts: Location[] = [],
    expressions: Location[] = []
  const tags: (Location & { name: string; attributes: SymbolInfo[] })[] = []
  let anchor: Location | undefined
  const ranges: { from: number; to: number; code: string }[] = []
  const tree = parser.parse(text)
  tree.iterate({
    enter({ node, name, from, to }) {
      if (name === 'Script') {
        scripts.push({ path, from, to })
        ranges.push({ from, to, code: text.slice(from, to) })
        return false
      }
      if (name === 'SingleExpression') {
        expressions.push({ path, from, to })
        ranges.push({ from, to, code: text.slice(from, to) })
        return false
      }
      if (name !== 'OpenTag' && name !== 'SelfClosingTag') return
      const tag = node.getChild('TagName')
      if (!tag) return
      const label = text.slice(tag.from, tag.to)
      if (label === 'script' || label === 'template') {
        if (!anchor || label === 'script') anchor = { path, from: tag.from, to: tag.to }
        return
      }
      const attributes: SymbolInfo[] = []
      for (const a of node.getChildren('Attribute')) {
        const m = /^(v-bind:|v-on:|:|@)?([\w-]+)/.exec(text.slice(a.from, a.to))
        if (!m) continue
        const from = a.from + (m[1]?.length ?? 0)
        attributes.push({
          path,
          from,
          to: from + m[2].length,
          name: camel(m[2]),
          kind: ['@', 'v-on:'].includes(m[1]) ? 'event' : 'property',
        })
      }
      tags.push({ name: label, path, from: tag.from, to: tag.to, attributes })
    },
  })
  let code = '',
    end = 0
  for (const r of ranges) {
    // Each delimiter goes in a tag, quote or interpolation brace.
    if (r.from <= end) continue
    code += ';'.padEnd(r.from - end) + r.code
    end = r.to
  }
  code = code.padEnd(text.length)
  const source = ts.createSourceFile(path + '.ts', code, ts.ScriptTarget.Latest, true)
  const fields: SymbolInfo[] = []
  const imports = new Map<string, number>()
  const add = (n: ts.Node | undefined, kind: string) => {
    if (!n || (!ts.isStringLiteralLike(n) && !ts.isIdentifier(n))) return
    const from = n.getStart(source) + Number(ts.isStringLiteralLike(n))
    fields.push({ path, from, to: from + n.text.length, name: camel(n.text), kind })
  }
  function members(n: ts.Node | undefined, kind: string) {
    if (!n) return
    if (ts.isArrayLiteralExpression(n)) for (const item of n.elements) add(item, kind)
    if (ts.isObjectLiteralExpression(n) || ts.isTypeLiteralNode(n) || ts.isInterfaceDeclaration(n))
      for (const item of ts.isObjectLiteralExpression(n) ? n.properties : n.members) {
        add(item.name, kind)
        if (ts.isCallSignatureDeclaration(item)) {
          const type = item.parameters[0]?.type
          if (type && ts.isLiteralTypeNode(type)) add(type.literal, kind)
        }
      }
    if (ts.isTypeReferenceNode(n)) {
      const name = n.typeName.getText(source)
      for (const st of source.statements)
        if ((ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) && st.name.text === name) {
          const type = ts.isInterfaceDeclaration(st) ? st : st.type
          if (!ts.isTypeReferenceNode(type)) members(type, kind)
        }
    }
  }
  let exported = false
  function visit(n: ts.Node) {
    if (ts.isImportDeclaration(n) && n.importClause?.name)
      imports.set(n.importClause.name.text, n.importClause.name.getStart(source))
    if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      /^define(Props|Emits)$/.test(n.expression.text)
    ) {
      members(
        n.typeArguments?.[0] ?? n.arguments[0],
        n.expression.text === 'defineProps' ? 'property' : 'event',
      )
    }
    if (ts.isExportAssignment(n)) {
      exported = true
      const obj = ts.isCallExpression(n.expression) ? n.expression.arguments[0] : n.expression
      if (obj && ts.isObjectLiteralExpression(obj))
        for (const prop of obj.properties) {
          const name = prop.name?.getText(source)
          if (ts.isPropertyAssignment(prop)) {
            if (name === 'props' || name === 'emits')
              members(prop.initializer, name === 'props' ? 'property' : 'event')
            if (name === 'methods' || name === 'computed') members(prop.initializer, 'function')
            if (name === 'name' && ts.isStringLiteral(prop.initializer))
              anchor = {
                path,
                from: prop.initializer.getStart(source) + 1,
                to: prop.initializer.end - 1,
              }
          }
          if (name === 'data' && ts.isMethodDeclaration(prop))
            for (const stmt of prop.body?.statements ?? [])
              if (ts.isReturnStatement(stmt)) members(stmt.expression, 'property')
        }
    }
    ts.forEachChild(n, visit)
  }
  visit(source)
  if (!exported) code += '\n;export default {}'
  const links = tags.flatMap((tag) => {
    const pos = imports.get(tag.name) ?? imports.get(pascal(tag.name))
    return pos === undefined ? [] : [{ ...tag, pos }]
  })
  const own = (pos: number) => {
    const field = fields.find((f) => contains(f, pos))
    if (field) return field
    if (
      !expressions.some((e) => contains(e, pos)) &&
      !/\bthis\.\w*$/.test(text.slice(Math.max(0, pos - 100), pos))
    )
      return
    const left = text.slice(0, pos).match(/[\w$]*$/)?.[0] ?? ''
    const word = left + (text.slice(pos).match(/^[\w$]*/)?.[0] ?? '')
    return fields.find((f) => f.name === word && f.kind !== 'event')
  }
  return { text, code, fields, scripts, links, own, anchor, expressions }
}

type Component = ReturnType<typeof component>
export class Components extends Map<string, Component> {
  definition(path: string, pos: number, lookup: (path: string, pos: number) => Location[]) {
    const file = this.get(path)
    for (const link of file?.links ?? []) {
      const attr = link.attributes.find((a) => contains(a, pos))
      if (!attr && !contains(link, pos)) continue
      const defs = lookup(path, link.pos)
      return attr
        ? defs.flatMap(
            (d) =>
              this.get(d.path)?.fields.filter((f) => f.kind === attr.kind && f.name === attr.name) ?? [],
          )
        : defs
    }
    const own = file?.own(pos)
    if (own) return [own]
    if (file?.anchor && contains(file.anchor, pos)) return [file.anchor]
  }
  references(target: Location, lookup: (path: string, pos: number) => Location[]) {
    const file = this.get(target.path)
    const hits: Location[] = []
    if (!file) return hits
    const field = file.fields.find((f) => contains(f, target.from))
    if (!field && (!file.anchor || !contains(file.anchor, target.from))) return hits
    for (const [path, component] of this) {
      for (const link of component.links) {
        if (!lookup(path, link.pos).some((d) => d.path === target.path)) continue
        if (field)
          hits.push(...link.attributes.filter((a) => a.kind === field.kind && a.name === field.name))
        else hits.push({ path, from: link.from, to: link.to })
      }
    }
    if (field)
      for (const expr of file.expressions)
        for (const m of file.text.slice(expr.from, expr.to).matchAll(/[\w$]+/g)) {
          const from = expr.from + m.index!
          if (m[0] === field.name && file.own(from) === field)
            hits.push({ path: target.path, from, to: from + m[0].length })
        }
    return hits
  }
}
