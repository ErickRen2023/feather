import { it, expect } from 'vitest'
import { conflicts, markedConflict, unix, encodeMerge } from '../src/workspace/conflicts'
it('merges custom-width diff3 blocks while preserving non-conflicting edits and CRLF', () => {
  const raw = [
    'pre',
    '<<<<<<<<<< HEAD',
    'current',
    '|||||||||| base',
    'previous',
    '==========',
    'incoming',
    '>>>>>>>>>> feature',
    'between',
    '<<<<<<< HEAD',
    '=======',
    'addition',
    '>>>>>>> feature',
    'end',
  ].join('\r\n')
  const source = unix(raw)
  const [one, two] = conflicts(source)
  expect(one).toMatchObject({ left: 'current\n', base: 'previous\n', right: 'incoming\n' })
  expect(two).toMatchObject({ left: '', right: 'addition\n' })
  const next =
    source.slice(0, one.from) +
    one.left +
    source.slice(one.to, two.from) +
    two.right +
    source.slice(two.to)
  expect(markedConflict(next)).toBe(false)
  expect(encodeMerge(next, raw)).toBe('pre\r\ncurrent\r\nbetween\r\naddition\r\nend')
})
it('prevents saving incomplete end markers', () => {
  const source = '<<<<<<< HEAD\nunfinished\n=======\n'
  expect(conflicts(source)).toHaveLength(0)
  expect(markedConflict(source)).toBe(true)
  expect(markedConflict('>>> 1\n')).toBe(false)
})
