import { expect, it } from 'vitest'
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
