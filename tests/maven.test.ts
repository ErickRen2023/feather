import { describe, expect, it } from 'vitest'
import { locale, setLocale } from '../src/i18n'
import { isPom, mavenLabel, xmlIssues } from '../src/workspace/maven'

it('reports a missing Maven installation without suggesting a version', () => {
  const original = locale()
  try {
    setLocale('zh-CN')
    expect(mavenLabel({ source: 'missing' })).toBe('未找到 Maven')
    setLocale('en')
    expect(mavenLabel({ source: 'missing' })).toBe('Maven not found')
  } finally {
    setLocale(original)
  }
})

describe('Maven XML diagnostics', () => {
  const issue = { kind: 'dependency', id: 'missing', pom: 'pom.xml', line: 2, column: 1 }
  it('selects the indicated XML value even with other tags and supplementary characters on the line', () => {
    const line = '<name>🚀</name><artifactId>missing</artifactId>'
    const text = '<project>\n' + line + '\n</project>'
    const location = { ...issue, column: line.indexOf('<artifactId>') + 1 }
    const diagnostics = xmlIssues(text, [location, location])
    expect(diagnostics).toHaveLength(1)
    const [{ from, to, severity, message }] = diagnostics
    expect(text.slice(from, to)).toBe('missing')
    expect(message).toContain('missing')
    expect(severity).toBe('error')
    expect(xmlIssues(text, [])).toEqual([])
  })
  it('handles wrapped values and keeps structural errors on their opening tag', () => {
    const xml = '<project>\n<artifactId>\n  missing\n</artifactId>\n</project>'
    const problems = xmlIssues(xml, [issue, { ...issue, line: 1, kind: 'model' }])
    expect(problems.map((p) => xml.slice(p.from, p.to))).toEqual(['missing', 'project'])
    expect(xmlIssues('', [issue])[0]).toMatchObject({ from: 0, to: 0 })
  })
  it('detects project descriptors at every depth without matching unrelated file names', () => {
    expect(['pom.xml', 'parent/module/pom.xml', 'sample-pom.xml', 'pom.xml.bak'].filter(isPom)).toEqual([
      'pom.xml',
      'parent/module/pom.xml',
    ])
  })
})
