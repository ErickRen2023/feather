import { beforeAll, expect, it } from 'vitest'
import { ProjectIndex } from '../src/language/indexer'
import { prepareParser } from '../src/language/parsers'

beforeAll(async () => {
  await prepareParser('java')
})

const source = `class Main {
  String read(Report report, Invoice invoice) {
    return report.getName() + invoice.getName();
  }
  String next(Report data) { return data.getName(); }
}`

function project() {
  const index = new ProjectIndex()
  index.update('Report.java', 'import lombok.Getter; class Report { @Getter private String name; }')
  index.update('Invoice.java', 'class Invoice { @lombok.Getter private String name; }')
  index.update('Main.java', source)
  return index
}

it('separates same-named Lombok getters across classes while keeping aliases', () => {
  const index = project()
  expect(index.references('Main.java', source.indexOf('getName')).map((hit) => hit.from)).toEqual([
    source.indexOf('getName'),
    source.lastIndexOf('getName'),
  ])
  expect(index.references('Main.java', source.indexOf('invoice.getName') + 8)).toHaveLength(1)
})

it('keeps candidates when a type is ambiguous, unknown or the annotation is unrelated', () => {
  const index = project()
  index.update('other/Invoice.java', 'package other; class Invoice {}')
  expect(index.references('Main.java', source.indexOf('getName'))).toHaveLength(3)
  index.update('other/Invoice.java', '')
  index.update('Invoice.java', 'import custom.Getter; class Invoice { @Getter String name; }')
  expect(index.references('Main.java', source.indexOf('getName'))).toHaveLength(3)
  const unknown = source.replace('Invoice invoice', 'Service invoice')
  index.update('Main.java', unknown)
  expect(index.references('Main.java', unknown.indexOf('getName'))).toHaveLength(3)
})

it('does not infer overloads or receiver types across method scopes', () => {
  const index = project()
  const extra = `class More {
    void first(Invoice item){ item.getName(1); }
    void second(){ item.getName(); }
    void third(other.Invoice item){ item.getName(); }
  }`
  index.update('More.java', extra)
  expect(
    index.references('Main.java', source.indexOf('getName')).filter((hit) => hit.path === 'More.java'),
  ).toHaveLength(3)
})
