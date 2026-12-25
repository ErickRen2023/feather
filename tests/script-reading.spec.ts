import { test, expect } from '@playwright/test'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { buildBridge } from './desktop'
import { sample, editor, at, destination, mod } from './reading-ui'
test.beforeAll(buildBridge)
test('TS follows a pnpm package, a declaration and a transitive dependency, refreshes and returns', async ({
  page: p,
}) => {
  const dir = 'node_modules/.pnpm/weather@1/node_modules/weather'
  const api = 'node_modules/weather/api.d.ts',
    model = 'node_modules/weather/model.d.ts'
  const decl = 'export function forecast(): Model'
  const { put } = await sample(
    p,
    {
      'main.ts': "import { forecast } from 'weather'\nforecast().temperature()",
      [dir + '/package.json']: '{"version":"1.0.0","types":"api.d.ts"}',
      [dir + '/api.d.ts']: 'import { Model } from "./model"\n' + decl,
      [dir + '/model.d.ts']: 'import { Remote } from "remote"\nexport interface Model extends Remote {}',
      'node_modules/remote/index.d.ts': 'export interface Remote { temperature(): number }',
    },
    (root) => symlinkSync(join(root, dir), join(root, 'node_modules/weather'), 'junction'),
  )
  await at(p, 'forecast', 'click')
  await destination(p, api, decl, 'forecast', 2)
  await expect(editor(p)).toHaveAttribute('aria-readonly', 'true')
  await p.keyboard.press('Shift+F12')
  await expect(p.locator('.navigation-popup [role=option]')).toHaveCount(1)
  await expect(p.locator('.navigation-popup')).toContainText('main.ts')
  await p.keyboard.press('Escape')
  await at(p, 'Model')
  await destination(p, model, 'export interface Model extends Remote {}', 'Model', 2)
  await at(p, 'Remote')
  await destination(
    p,
    'node_modules/remote/index.d.ts',
    'export interface Remote { temperature(): number }',
    'Remote',
    1,
  )
  await p.keyboard.press('Alt+ArrowLeft')
  await expect(editor(p)).toContainText('Model extends')
  await p.keyboard.press('Alt+ArrowRight')
  await destination(
    p,
    'node_modules/remote/index.d.ts',
    'export interface Remote { temperature(): number }',
    'Remote',
    1,
  )
  await p.locator('[role=tab][title="main.ts"]').click()
  put(dir + '/api.d.ts', 'export function forecast(): { humidity: string }')
  await p.getByRole('button', { name: '刷新项目', exact: true }).click()
  await expect(p.locator('[role=tab][title="' + api + '"]')).toHaveCount(0)
  await at(p, 'forecast')
  await destination(p, api, 'export function forecast(): { humidity: string }', 'forecast', 1)
  await expect(editor(p)).toHaveAttribute('aria-readonly', 'true')
  await p.keyboard.press(mod + '+7')
  await expect(p.locator('.outline-tree')).toContainText('forecast')
})
test('a user request follows an import beyond the index and file budgets', async ({ page: p }) => {
  const files: Record<string, string> = {
    'main.ts': "import { big } from './zzz'\nbig()",
    'zzz.ts': 'export function big(){}\n//' + 'x'.repeat(500001),
  }
  for (let i = 0; i < 815; i++) files['lib' + i + '.ts'] = 'export const value' + i + ' = 1'
  await sample(p, files)
  await expect(p.locator('.status')).toContainText('部分索引')
  await at(p, 'big')
  await destination(p, 'zzz.ts', 'export function big(){}', 'big', 1)
})

test('Vue template component to an unopened script, API and npm declaration and back', async ({
  page: p,
}) => {
  await sample(p, {
    'App.vue':
      '<script setup>\nimport UserCard from "./UserCard.vue"\n</script>\n<template><UserCard /></template>',
    'UserCard.vue':
      '<script setup lang="ts">\nimport {fetchUser} from "./api"\nconst user = fetchUser()\n</script>\n<template>{{user}}</template>',
    'api.ts': 'import {get} from "client"\nexport function fetchUser(){ return get() }',
    'node_modules/client/index.d.ts': 'export function get(): string',
  })
  await at(p, 'UserCard', 'click')
  await destination(p, 'UserCard.vue', '<script setup lang="ts">', 'script', 1)
  await p.keyboard.press('Shift+F12')
  await expect(p.locator('.navigation-popup')).toContainText('App.vue')
  await p.keyboard.press('Escape')
  await at(p, 'fetchUser')
  await destination(p, 'api.ts', 'export function fetchUser(){ return get() }', 'fetchUser', 2)
  await at(p, 'get')
  await destination(p, 'node_modules/client/index.d.ts', 'export function get(): string', 'get', 1)
  await p.keyboard.press('Alt+ArrowLeft')
  await expect(editor(p)).toContainText('fetchUser(){')
})

for (const ext of ['js', 'jsx', 'ts', 'tsx']) {
  test(
    ext + ' workspace component and API navigate to exact calls and declarations',
    async ({ page: p }) => {
      const main = 'main.' + ext
      const jsx = ext.endsWith('x')
      const word = jsx ? 'Forecast' : 'forecast'
      const path = 'lib/view.' + ext
      const usage = jsx ? 'const view = <Forecast />' : 'const view = forecast()'
      const declaration = 'export function ' + word + '() { return reading() }'
      await sample(p, {
        [main]: 'import { ' + word + " } from './lib/view'\n" + usage,
        [path]: "import { reading } from './api'\n" + declaration,
        'lib/api.js': 'export function reading() { return 42 }',
        ['other/view.' + ext]: declaration,
        'jsconfig.json': '{"compilerOptions":{"jsx":"preserve","allowJs":true}}',
      })
      await at(p, word, 'click')
      await destination(p, path, declaration, word, 2)
      await at(p, 'reading')
      await destination(p, 'lib/api.js', 'export function reading() { return 42 }', 'reading', 1)
      await p.keyboard.press('Shift+F12')
      const option = p.locator('.navigation-popup [role=option]')
      await expect(option).toHaveCount(1)
      await option.click()
      await destination(p, path, declaration, 'reading', 2)
    },
  )
}
test('a missing module becomes readable and disappears again on explicit refresh', async ({
  page: p,
}) => {
  const { root, put } = await sample(p, { 'main.ts': 'import { weather } from "weather"\nweather()' })
  await expect(p.locator('[data-reading="reading.missing"]')).toBeVisible()
  put('node_modules/weather/index.d.ts', 'export function weather(): number')
  await p.getByRole('button', { name: '刷新项目', exact: true }).click()
  await at(p, 'weather')
  await destination(
    p,
    'node_modules/weather/index.d.ts',
    'export function weather(): number',
    'weather',
    1,
  )
  await p.keyboard.press('Alt+ArrowLeft')
  const { unlinkSync } = await import('node:fs')
  unlinkSync(join(root, 'node_modules/weather/index.d.ts'))
  await p.getByRole('button', { name: '刷新项目', exact: true }).click()
  await expect(p.locator('[data-reading="reading.missing"]')).toBeVisible()
  await expect(p.locator('[title="node_modules/weather/index.d.ts"]')).toHaveCount(0)
})
