import { test, expect } from '@playwright/test'
import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { buildBridge } from './desktop'
import { sample, editor, current, destination, mod } from './reading-ui'
test.beforeAll(buildBridge)

// Use the actual dependency versions pinned by the editor's package-lock.
test('entry → local module → CodeMirror view → state → TypeScript iterable → entry', async ({
  page: p,
}) => {
  const view = 'node_modules/@codemirror/view/dist/index.d.ts'
  const state = 'node_modules/@codemirror/state/dist/index.d.ts'
  const std = 'tslib:/lib.es2015.iterable.d.ts'
  const call = 'openEditor()'
  const factory = 'export function openEditor() { return new EditorView() }'
  const getter = 'get state(): EditorState;'
  const doc = 'readonly doc: Text;'
  const type = 'declare abstract class Text implements Iterable<string> {'
  await sample(
    p,
    {
      'src/main.ts': "import {openEditor} from './ui'\n" + call,
      'src/ui.ts': "import {EditorView} from '@codemirror/view'\n" + factory,
      'other/ui.ts': 'export function openEditor() { return 0 }',
    },
    (root) => {
      for (const name of [
        '@codemirror/view',
        '@codemirror/state',
        'style-mod',
        'w3c-keyname',
        'crelt',
        '@marijn/find-cluster-break',
      ]) {
        const path = join('node_modules', name)
        cpSync(path, join(root, path), { recursive: true })
      }
    },
  )
  const follow = async (line: string, word: string) => {
    await editor(p)
      .locator('.cm-line')
      .filter({ hasText: line })
      .getByText(word, { exact: true })
      .click({ modifiers: [mod] })
  }
  await follow(call, 'openEditor')
  await destination(p, 'src/ui.ts', factory, 'openEditor', 2)
  await follow(factory, 'EditorView')
  const choices = p.locator('.navigation-popup [role=option]')
  await expect(choices).toHaveCount(2)
  await choices.filter({ hasText: 'declare class EditorView' }).click()
  await destination(p, view, 'declare class EditorView {', 'EditorView', 738)
  await expect(editor(p)).toHaveAttribute('aria-readonly', 'true')
  await follow(getter, 'EditorState')
  await destination(p, state, 'declare class EditorState {', 'EditorState', 1092)
  await follow(doc, 'Text')
  await destination(p, state, type, 'Text', 31)
  await follow(type, 'Iterable')
  await destination(p, std, 'interface Iterable<T, TReturn = any, TNext = any> {', 'Iterable', 48)
  await expect(editor(p)).toHaveAttribute('aria-readonly', 'true')
  for (const [file, line] of [
    [state, type],
    [state, doc],
    [view, getter],
    ['src/ui.ts', factory],
    ['src/main.ts', call],
  ]) {
    await p.keyboard.press('Alt+ArrowLeft')
    await expect(current(p)).toHaveAttribute('title', file)
    await expect(editor(p).locator('.cm-activeLine')).toHaveText(line)
  }
  await p.keyboard.press('Alt+ArrowRight')
  await expect(current(p)).toHaveAttribute('title', 'src/ui.ts')
  await expect(editor(p).locator('.cm-activeLine')).toHaveText(factory)
})
