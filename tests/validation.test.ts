import { expect, it, vi } from 'vitest'
import { validate } from '../src/language/validation'

it.each([
  ['app.json', '{"x":1,}', '{"x":1}'],
  ['tsconfig.json', '{"x": }', '{// hi\n"x":1,}'],
  ['app.yaml', 'a: 1\na: 2', 'a: 1\nb: 2'],
  ['app.xml', '<a><b></a>', '<a><b/></a>'],
  ['app.mysql', 'select x from ;', 'select * from accounts limit 1;'],
  ['app.sql', 'select x from ;', 'select count(*) from accounts;'],
])('checks %s and clears diagnostics after repair', async (path, bad, good) => {
  expect((await validate(path, bad))?.[0]).toMatchObject({ severity: 'error', from: expect.any(Number) })
  expect(await validate(path, good)).toEqual([])
})

it.each(['sql', 'mysql'])(
  'validates large .%s scripts in whole statements with original offsets',
  async (ext) => {
    const { Parser } =
      ext === 'mysql'
        ? await import('node-sql-parser/build/mysql')
        : await import('node-sql-parser/build/postgresql')
    const parse = vi.spyOn(Parser.prototype, 'astify')
    const path = 'report.' + ext
    const row = "select '杭州🪶;\n" + 'x'.repeat(1024) + "' as city; -- comment;\n"
    const text = row.repeat(160) + '/* ; */ select 42;'
    try {
      expect(await validate(path, text)).toEqual([])
      const parts = parse.mock.calls.map(([sql]) => sql)
      expect(parts.length).toBeGreaterThan(1)
      expect(parts.join('') === text).toBe(true)
      expect(parts.every((part) => part.length < 70_000)).toBe(true)
      const broken = text + '\nselect city from ;'
      expect((await validate(path, broken))?.[0]).toMatchObject({
        from: broken.length - 1,
        to: broken.length,
        severity: 'error',
      })
    } finally {
      parse.mockRestore()
    }
  },
)
