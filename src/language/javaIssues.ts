import type { SyntaxNodeRef } from '@lezer/common'
import type { LocalProblem } from './model'

// Offline fallback for the browser and desktops without a JDK. Only diagnose
// literal initializers with a known destination, never infer an expression's type.
const literals: Record<string, string> = {
  IntegerLiteral: 'int',
  FloatingPointLiteral: 'double',
  CharacterLiteral: 'char',
  BooleanLiteral: 'boolean',
  StringLiteral: 'String',
  null: 'null',
}

export function javaIssue(ref: SyntaxNodeRef, text: string): LocalProblem | undefined {
  if (ref.type.isError) {
    const from = Math.min(ref.from, Math.max(0, text.length - 1))
    return {
      from,
      to: Math.min(text.length, Math.max(from + 1, ref.to)),
      code: 'java.syntax',
      severity: 'error',
    }
  }
  if (ref.name !== 'VariableDeclarator') return
  const declaration = ref.node
  const type = declaration.parent?.getChild('TypeName') ?? declaration.parent?.getChild('PrimitiveType')
  const value = declaration.getChild('AssignOp')?.nextSibling
  if (!type || !value || declaration.getChild('Dimension')) return
  const expected = text.slice(type.from, type.to)
  const actual = literals[value.name]
  if (!actual) return
  const invalid =
    expected === 'String'
      ? actual !== 'String' && actual !== 'null'
      : type.name === 'PrimitiveType' &&
        (actual === 'String' || actual === 'null' || (expected === 'boolean') !== (actual === 'boolean'))
  if (invalid)
    return {
      from: value.from,
      to: value.to,
      code: 'java.incompatible',
      actual,
      expected,
      severity: 'error',
    }
}
