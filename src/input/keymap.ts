import { tr, type Message } from '../i18n'
import { bookmarkDigits, type BookmarkDigit } from '../workspace/bookmarks'

// A shortcut is one stroke or two consecutive strokes. A command can have
// multiple independent shortcuts, including pointer and keyboard alternatives.
export type Shortcut = [string] | [string, string]
const mac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)
const main = mac ? 'Meta+' : 'Ctrl+'
const key = (code: string) => main + code
const command = (message: Message, ...strokes: string[]) => ({
  get name() {
    return tr(message)
  },
  defaults: strokes.map((stroke): Shortcut => [stroke]),
})
export const bookmarkAction = (digit: BookmarkDigit) => `bookmark${digit}` as const
const numberedBookmarks = Object.fromEntries(
  bookmarkDigits.map((digit) => [
    bookmarkAction(digit),
    {
      get name() {
        return tr('bookmark.goto', { number: digit })
      },
      defaults: [[key('Alt+Digit' + digit)]],
      digit,
    },
  ]),
) as Record<ReturnType<typeof bookmarkAction>, ReturnType<typeof command> & { digit: BookmarkDigit }>
export const commands = {
  open: command('file.openProject', key('KeyO')),
  file: command('file.open', key('Shift+KeyO')),
  new: command('file.new', key('KeyN')),
  close: command('tab.close', key('KeyW')),
  closeOthers: command('tab.closeOthers'),
  closeAll: command('tab.closeAll'),
  closeRight: command('tab.closeRight'),
  splitRight: command('split.right'),
  splitDown: command('split.down'),
  mergePanes: command('split.merge'),
  git: command('git.title', key('Digit9')),
  save: command('file.saveCurrent', key('KeyS')),
  'save-all': command('file.saveAll', key('Shift+KeyS')),
  export: command('file.export'),
  finder: command('nav.quickFind', key('KeyP')),
  search: command('search.project', key('Shift+KeyF')),
  find: command('search.findReplace', key('KeyF')),
  definition: command('nav.definition', key('KeyB'), 'F12', key('MouseLeft'), 'ForceTouch'),
  references: command('nav.findReferences', 'Shift+F12', 'Alt+F7'),
  related: command('nav.goRelated', mac ? 'Meta+Ctrl+ArrowUp' : 'Ctrl+Alt+Home'),
  copyReference: command('keymap.copyRef', key('Alt+Shift+KeyC')),
  copyAbsolute: command('keymap.copyLocation', key('Alt+Shift+KeyL'), key('Alt+Shift+KeyA')),
  format: command('format.code', key('Alt+KeyL')),
  lastEdit: command('nav.lastEdit', key('Shift+Backspace')),
  back: command('nav.previousCursor', 'Alt+ArrowLeft', 'MouseBack'),
  forward: command('nav.forward', 'Alt+ArrowRight', 'MouseForward'),
  complete: command('editor.complete', 'Ctrl+Space', 'Alt+Slash'),
  accept: command('editor.accept', 'Tab', 'Enter'),
  comment: command('editor.comment', key('Slash')),
  bookmark: command('bookmark.action', 'F3'),
  bookmarkList: command('bookmark.quick', key('F3')),
  nextBookmark: command('bookmark.next', 'F2'),
  prevBookmark: command('bookmark.previous', 'Shift+F2'),
  ...numberedBookmarks,
  bookmarks: command('panel.bookmarkSidebar', key('Digit2')),
  project: command('panel.projectSidebar', key('Digit1')),
  structure: command('panel.structure', key('Digit7')),
  larger: command('font.increase', key('Equal'), key('Shift+Equal'), key('WheelUp')),
  smaller: command('font.decrease', key('Minus'), key('WheelDown')),
  resetSize: command('font.reset', key('Digit0')),
  wrap: command('editor.wrap'),
  settings: command('settings.title', key('Comma')),
}
export type Action = keyof typeof commands
export type Keymap = Partial<Record<Action, Shortcut[]>>
export const actions = Object.keys(commands) as Action[]
export const bindings = (overrides: Keymap, action: Action) =>
  overrides[action] ?? commands[action].defaults
export const pointerNames: Record<string, Message> = {
  MouseLeft: 'pointer.left',
  MouseRight: 'pointer.right',
  MouseMiddle: 'pointer.middle',
  MouseBack: 'pointer.back',
  MouseForward: 'pointer.forward',
  WheelUp: 'pointer.up',
  WheelDown: 'pointer.down',
  WheelLeft: 'pointer.scrollLeft',
  WheelRight: 'pointer.scrollRight',
  ForceTouch: 'pointer.force',
  PinchOut: 'pointer.zoomIn',
  PinchIn: 'pointer.zoomOut',
}
const labels: Record<string, string> = {
  Meta: mac ? '⌘' : 'Win',
  Ctrl: mac ? '⌃' : 'Ctrl',
  Shift: mac ? '⇧' : 'Shift',
  Alt: mac ? '⌥' : 'Alt',
  Equal: '=',
  Minus: '−',
  Slash: '/',
  Comma: ',',
  Period: '.',
  Backslash: '\\',
  Backquote: '\x60',
  BracketLeft: '[',
  BracketRight: ']',
  Quote: "'",
  Semicolon: ';',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowDown: '↓',
  ArrowUp: '↑',
  Space: 'Space',
}
export function strokeLabel(stroke: string) {
  return stroke
    .split('+')
    .map((k) => (pointerNames[k] ? tr(pointerNames[k]) : (labels[k] ?? k.replace(/^(Key|Digit)/, ''))))
    .join(mac ? '' : '+')
}
export const shortcutLabel = (keys: Shortcut) => keys.map(strokeLabel).join(' → ')
export function hint(keymap: Keymap, action: Action) {
  const first = bindings(keymap, action)[0]
  return first ? shortcutLabel(first) : ''
}
export type ModifierState = Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>
export function stroke(event: ModifierState, code: string) {
  return (
    (event.metaKey ? 'Meta+' : '') +
    (event.ctrlKey ? 'Ctrl+' : '') +
    (event.altKey ? 'Alt+' : '') +
    (event.shiftKey ? 'Shift+' : '') +
    code
  )
}
export function keyStroke(e: KeyboardEvent) {
  if (
    e.isComposing ||
    e.keyCode === 229 ||
    /^(Control|Alt|Shift|Meta|AltGraph|CapsLock|Fn|Dead|Process|Unidentified)$/.test(e.key)
  )
    return ''
  const code =
    e.code && e.code !== 'Unidentified'
      ? e.code
      : /^[a-z]$/i.test(e.key)
        ? 'Key' + e.key.toUpperCase()
        : e.key
  return stroke(e, code)
}
export const mouseButtons = ['MouseLeft', 'MouseMiddle', 'MouseRight', 'MouseBack', 'MouseForward']
export function wheelCode(e: WheelEvent) {
  if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return e.deltaX < 0 ? 'WheelLeft' : 'WheelRight'
  return e.deltaY < 0 ? 'WheelUp' : 'WheelDown'
}
export function collides(a: Shortcut, b: Shortcut) {
  return a[0] === b[0] && (!a[1] || !b[1] || a[1] === b[1])
}
// A new default (e.g. a numbered bookmark) must not steal a shortcut from an older profile.
export function preserveCustomBindings(map: Keymap & { copyLine?: Shortcut[] }): Keymap {
  // Fold shortcuts from both former location commands into the single action.
  if (map.copyLine) {
    const { copyLine, ...rest } = map
    const oldAbsolute = rest.copyAbsolute ?? commands.copyAbsolute.defaults.slice(1)
    map = {
      ...rest,
      copyAbsolute: [...copyLine, ...oldAbsolute.filter((a) => !copyLine.some((b) => collides(a, b)))],
    }
  }
  const saved = Object.values(map).flat()
  if (!saved.length) return map
  const next = { ...map }
  for (const action of actions) {
    if (map[action]) continue
    const defaults = commands[action].defaults
    const free = defaults.filter((keys) => !saved.some((other) => collides(keys, other)))
    if (free.length !== defaults.length) next[action] = free
  }
  return next
}
export const usesWheel = (keys: Shortcut) => keys.some((k) => k.includes('Wheel'))
export function withoutWheelZoom(map: Keymap): Keymap {
  const next = { ...map }
  for (const action of ['larger', 'smaller', 'resetSize'] as const) {
    next[action] = bindings(map, action).filter((keys) => !usesWheel(keys))
  }
  return next
}
export function conflicts(map: Keymap, keys: Shortcut, ignore?: { action: Action; index: number }) {
  return actions.filter((action) =>
    bindings(map, action).some(
      (other, i) => !(action === ignore?.action && i === ignore.index) && collides(keys, other),
    ),
  )
}
export function assign(map: Keymap, action: Action, index: number, keys: Shortcut) {
  const next = { ...map }
  for (const name of actions) {
    const existing = bindings(map, name)
    const kept = existing.filter(
      (other, i) => !(name === action && i === index) && !collides(keys, other),
    )
    if (name === action) kept.splice(index < 0 ? kept.length : index, 0, keys)
    if (name === action || kept.length !== existing.length) next[name] = kept
  }
  return next
}
export function restore(map: Keymap, action: Action) {
  let next = { ...map, [action]: [] }
  for (const key of commands[action].defaults) next = assign(next, action, -1, key)
  delete next[action]
  return next
}
export function lookup(map: Keymap, input: string, prefix?: string) {
  for (const action of actions) {
    for (const [first, second] of bindings(map, action)) {
      if (prefix ? first === prefix && second === input : first === input)
        return second && !prefix ? 'prefix' : action
    }
  }
}
