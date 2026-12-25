import { pythonConfig, declaredDependencies } from '../src/language/pythonConfig'
import { expect, it } from 'vitest'
import { Lines, applyEdits, signature, suggestions } from '../src/language/protocol'
import { importedModules } from '../src/workspace/python'
import { typePackages } from '../src/workspace/scriptTypes'
import { EditorState } from '@codemirror/state'
import { python } from '@codemirror/lang-python'
import { inProse } from '../src/editor/intelligence'

it('converts LSP and Ruff UTF-16 ranges and rejects overlapping edits', () => {
  const source = '🌏 上海\nprint(temperature)\n'
  const lines = new Lines(source)
  for (let pos = 0; pos <= source.length; pos++) expect(lines.offset(lines.position(pos))).toBe(pos)
  const start = { line: 1, character: 6 }
  const end = { line: 1, character: 17 }
  const edit = lines.edit({ range: { start, end }, newText: 'temp' })
  expect(applyEdits(source, [edit])).toBe('🌏 上海\nprint(temp)\n')
  expect(() => applyEdits(source, [edit, edit])).toThrow()
  expect(
    suggestions(
      [{ label: 'temp', additionalTextEdits: [{ range: { start, end }, newText: 'temp' }] }],
      lines,
    )[0].extra,
  ).toEqual([edit])
  expect(
    signature({ signatures: [{ label: '(x: str)', parameters: [{ label: 'x: str' }] }] })?.active,
  ).toEqual([1, 7])
})
it('distinguishes string text and f-string expressions', () => {
  const state = EditorState.create({
    doc: 's = f"total {data.value}" # comment',
    extensions: [python()],
  })
  expect(inProse(state, 10)).toBe(true)
  expect(inProse(state, 21)).toBe(false)
  expect(inProse(state, state.doc.length)).toBe(true)
})
it('loads distinct top-level modules for absolute imports and dependencies for scoped packages', () => {
  expect([
    ...importedModules('import a.b, c as d\nfrom abc.io import test\nfrom . import e\n# import no'),
  ]).toEqual(['a', 'c', 'abc'])
  expect(
    typePackages(
      new Map([
        [
          'main.ts',
          `import {a} from '@scope/pkg/dir'
import local from './local'
const b = require('lib')
`,
        ],
      ]),
    ),
  ).toEqual(['@scope/pkg', '@types/scope__pkg', 'lib', '@types/lib'])
})

it('recognizes manifests without evaluating plugins or using external paths', () => {
  const files = new Map([
    [
      'pyproject.toml',
      '[project]\ndependencies=["requests>=2"]\n[tool.pyright]\nextraPaths=["../above","/outside","lib"]\n[tool.ruff]\nline-length=100',
    ],
  ])
  expect(pythonConfig(files).analysis.extraPaths).toEqual(['./src', 'lib'])
  expect(pythonConfig(files).ruff).toEqual({ 'line-length': 100 })
  expect(declaredDependencies('pyproject.toml', files.get('pyproject.toml')!)).toEqual(['requests>=2'])
  expect(declaredDependencies('requirements.txt', '# demo\npytest==9\n-r constraints.txt')).toEqual([
    'pytest==9',
  ])
  files.set('pyrightconfig.json', '{"typeCheckingMode":"strict","pythonVersion":"3.11",}')
  expect(pythonConfig(files).analysis).toMatchObject({
    typeCheckingMode: 'strict',
    pythonVersion: '3.11',
  })
})

it('reads scoped Poetry, uv and Pipenv declarations and isolates module paths', () => {
  const text =
    '[tool.poetry]\npackages=[{include="app",from="lib"}]\n[tool.poetry.dependencies]\npython="^3.10"\nhttpx="^0.28"\n[dependency-groups]\ndev=["ruff"]\n[tool.uv]\ndev-dependencies=["pytest"]'
  expect(declaredDependencies('backend/pyproject.toml', text)).toEqual(['ruff', 'pytest', 'httpx ^0.28'])
  expect(
    declaredDependencies('other/Pipfile', '[packages]\nrequests="*"\n[dev-packages]\nblack="==25"'),
  ).toEqual(['requests', 'black ==25'])
  expect(
    pythonConfig(new Map([['backend/pyproject.toml', text]]), 'backend').analysis.extraPaths,
  ).toEqual(['./backend/.', './backend/src', './backend/lib'])
})
