import { describe, expect, it } from 'vitest'
import {
  actions,
  assign,
  bindings,
  commands,
  conflicts,
  lookup,
  preserveCustomBindings,
  restore,
  withoutWheelZoom,
  type Keymap,
  type Shortcut,
} from '../src/input/keymap'
import { plugins, pluginFor, enabledPlugin } from '../src/language/plugins'
import { defaultSettings } from '../src/editor/settings'
import { ChangeSet, Text } from '@codemirror/state'
import { remapBookmarks } from '../src/workspace/bookmarks'

describe('language plugins', () => {
  it('loads each registered grammar and treats matching variants as separate plugins', async () => {
    expect(new Set(plugins.map((p) => p.id)).size).toBe(29)
    for (const path of ['main.ebnf', 'main.tiki', 'main.solr', 'main.fcl'])
      expect(pluginFor(path)).toBeUndefined()
    for (const plugin of plugins) {
      const paths = [
        ...plugin.extensions.map((e) => 'main.' + e),
        'Dockerfile',
        'nginx.conf',
        'extensions.conf',
      ]
      const match = paths.find((path) => pluginFor(path)?.id === plugin.id)
      expect(match, plugin.id).toBeDefined()
      expect(enabledPlugin(match!, [plugin.id]), plugin.id).toBeUndefined()
      expect((await plugin.load()).language, plugin.id).toBeDefined()
    }
  }, 20000)
  it('matches filename variants, toggles one language without affecting its neighbors', () => {
    for (const [file, name] of Object.entries({
      'main.py': 'Python',
      'stub.pyi': 'Python',
      'A.java': 'Java',
      'main.go': 'Go',
      'a.c': 'C',
      'b.h': 'C',
      'main.cc': 'C++',
      'f.rs': 'Rust',
      'a.mts': 'TypeScript',
      'a.tsx': 'TSX',
      'a.js': 'JavaScript',
      'a.jsx': 'JSX',
      'a.kt': 'Kotlin',
      Dockerfile: 'Dockerfile',
      'a.yaml': 'YAML',
      'a.jsonc': 'JSON',
      'a.scss': 'SCSS',
      'a.md': 'Markdown',
      'f.css': 'CSS',
      'index.vue': 'Vue',
      'x.rb': 'Ruby',
      'schema.mysql': 'MySQL',
    })) {
      expect(pluginFor(file)?.id, file).toBe(name)
      expect(enabledPlugin(file, [name])).toBeUndefined()
      expect(enabledPlugin(file, ['PHP'])?.id).toBe(name)
    }
  })
})

describe('custom shortcuts', () => {
  it('preserves custom line and absolute shortcuts under one location command', () => {
    const map = preserveCustomBindings({ copyLine: [['Alt+KeyZ']], copyAbsolute: [['Alt+KeyU']] })
    expect(lookup(map, 'Alt+KeyZ')).toBe('copyAbsolute')
    expect(lookup(map, 'Alt+KeyU')).toBe('copyAbsolute')
    expect(map).not.toHaveProperty('copyLine')
  })
  it('keeps saved custom shortcuts ahead of newly added numbered bookmark defaults', () => {
    const [jump] = bindings({}, 'bookmark0')
    const saved = preserveCustomBindings({ settings: [jump] })
    expect(lookup(saved, jump[0])).toBe('settings')
    expect(bindings(saved, 'bookmark0')).toEqual([])
    expect(bindings(saved, 'bookmark1')).toEqual(bindings({}, 'bookmark1'))
  })
  it('disables wheel zoom in either stroke without changing other gestures or saved bindings', () => {
    const map: Keymap = {
      larger: [['WheelUp', 'KeyA'], ['PinchOut']],
      smaller: [['KeyB', 'WheelDown'], ['Minus']],
      back: [['Alt+WheelLeft']],
    }
    const active = withoutWheelZoom(map)
    expect(lookup(active, 'WheelUp')).toBeUndefined()
    expect(lookup(active, 'KeyB')).toBeUndefined()
    expect(lookup(active, 'PinchOut')).toBe('larger')
    expect(lookup(active, 'Minus')).toBe('smaller')
    expect(lookup(active, 'Alt+WheelLeft')).toBe('back')
    expect(lookup(map, 'KeyA', 'WheelUp')).toBe('larger')
  })
  it('ships with save and suggestions switched on and no conflicting shortcuts', () => {
    expect(defaultSettings.autoSave && defaultSettings.suggest).toBe(true)
    for (const action of actions)
      for (const [index, keys] of bindings({}, action).entries()) {
        expect(conflicts({}, keys, { action, index }), action).toEqual([])
        expect(lookup({}, keys[0])).toBe(action)
      }
  })
  it.each(actions)(
    '%s can replace, remove and restore its shortcuts, including mixed sequences',
    (action) => {
      const keys: Shortcut = ['Meta+KeyK', 'Shift+MouseRight']
      const old = bindings({}, action)
      const map = assign({}, action, 0, keys)
      expect(lookup(map, keys[0])).toBe('prefix')
      expect(lookup(map, keys[1]!, keys[0])).toBe(action)
      if (old.length) expect(lookup(map, old[0][0])).toBeUndefined()
      const removed: Keymap = { ...map, [action]: [] }
      expect(lookup(removed, keys[0])).toBeUndefined()
      expect(bindings(restore(removed, action), action)).toEqual(commands[action].defaults)
    },
  )
  it('handles shared prefixes and warns when replacing existing single strokes or sequences', () => {
    const map = assign(assign({}, 'new', -1, ['Ctrl+KeyK', 'ForceTouch']), 'save', -1, [
      'Ctrl+KeyK',
      'MouseLeft',
    ])
    expect(conflicts(map, ['Ctrl+KeyK'])).toEqual(['new', 'save'])
    expect(lookup(map, 'MouseLeft', 'Ctrl+KeyK')).toBe('save')
    expect(lookup(map, 'ForceTouch', 'Ctrl+KeyK')).toBe('new')
    const next = assign(map, 'definition', -1, ['Ctrl+KeyK'])
    expect(lookup(next, 'Ctrl+KeyK')).toBe('definition')
    expect(conflicts(next, ['Ctrl+KeyK', 'WheelUp'])).toEqual(['definition'])
  })
})

it('bookmarks stay on whole lines across insertions and merge when two lines collapse', () => {
  const doc = Text.of(['A', 'B', 'C'])
  const marks = [
    { path: 'a', from: 2, to: 2, line: 2 },
    { path: 'a', from: 4, to: 4, line: 3 },
  ]
  const edit = ChangeSet.of({ from: 2, insert: 'X\n' }, doc.length)
  const second = edit.apply(doc)
  expect(remapBookmarks(marks, 'a', second, edit).map((m) => m.line)).toEqual([3, 4])
  const join = ChangeSet.of({ from: 5, to: 6 }, second.length)
  expect(remapBookmarks(marks, 'a', join.apply(second), join)).toEqual([
    { path: 'a', line: 3, from: 4, to: 4 },
  ])
})

it('keeps a zero bookmark when its line merges with an unnumbered bookmark', () => {
  const doc = Text.of(['A', 'B'])
  const join = ChangeSet.of({ from: 1, to: 2 }, doc.length)
  const marks = [
    { path: 'a', from: 0, to: 0, line: 1 },
    { path: 'a', from: 2, to: 2, line: 2, digit: 0 as const },
  ]
  expect(remapBookmarks(marks, 'a', join.apply(doc), join)).toEqual([
    { path: 'a', line: 1, from: 0, to: 0, digit: 0 },
  ])
})
