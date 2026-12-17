import { bookmarkDigits, type BookmarkDigit } from '../workspace/bookmarks'

// A shortcut is one stroke or two consecutive strokes. A command can have
// multiple independent shortcuts, including pointer and keyboard alternatives.
export type Shortcut = [string] | [string, string]
const mac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)
const main = mac ? 'Meta+' : 'Ctrl+'
const key = (code: string) => main + code
const command = (name: string, ...strokes: string[]) => ({
  name,
  defaults: strokes.map((stroke): Shortcut => [stroke]),
})
export const bookmarkAction = (digit: BookmarkDigit) => `bookmark${digit}` as const
const numberedBookmarks = Object.fromEntries(
  bookmarkDigits.map((digit) => [
    bookmarkAction(digit),
    { ...command('跳转到书签 ' + digit, key('Alt+Digit' + digit)), digit },
  ]),
) as Record<ReturnType<typeof bookmarkAction>, ReturnType<typeof command> & { digit: BookmarkDigit }>
export const commands = {
  open: command('打开项目', key('KeyO')),
  file: command('打开文件', key('Shift+KeyO')),
  new: command('新建文件', key('KeyN')),
  close: command('关闭标签页', key('KeyW')),
  closeOthers: command('关闭其他标签'),
  closeAll: command('关闭所有标签'),
  closeRight: command('关闭右侧所有标签'),
  splitRight: command('向右拆分'),
  splitDown: command('向下拆分'),
  mergePanes: command('合并所有编辑区'),
  git: command('Git 更改与提交', key('Digit9')),
  save: command('保存当前文件', key('KeyS')),
  'save-all': command('全部保存', key('Shift+KeyS')),
  export: command('导出当前文件'),
  finder: command('快速查找文件 / 符号', key('KeyP')),
  search: command('搜索项目内容', key('Shift+KeyF')),
  find: command('查找与替换', key('KeyF')),
  definition: command('跳转到定义', key('KeyB'), 'F12', key('MouseLeft'), 'ForceTouch'),
  references: command('查找引用', 'Shift+F12', 'Alt+F7'),
  related: command('跳转到相关代码', mac ? 'Meta+Ctrl+ArrowUp' : 'Ctrl+Alt+Home'),
  copyReference: command('复制引用 · Copy Reference', key('Alt+Shift+KeyC')),
  copyAbsolute: command(
    '复制绝对位置 · Copy Absolute Location',
    key('Alt+Shift+KeyL'),
    key('Alt+Shift+KeyA'),
  ),
  format: command('格式化代码', key('Alt+KeyL')),
  lastEdit: command('返回上次编辑位置', key('Shift+Backspace')),
  back: command('返回上一光标位置', 'Alt+ArrowLeft', 'MouseBack'),
  forward: command('前进', 'Alt+ArrowRight', 'MouseForward'),
  complete: command('触发补全', 'Ctrl+Space', 'Alt+Slash'),
  accept: command('接受补全', 'Tab', 'Enter'),
  comment: command('切换行注释', key('Slash')),
  bookmark: command('切换书签', 'F3'),
  bookmarkList: command('快速跳转书签', key('F3')),
  nextBookmark: command('下一个书签', 'F2'),
  prevBookmark: command('上一个书签', 'Shift+F2'),
  ...numberedBookmarks,
  bookmarks: command('书签侧栏', key('Digit2')),
  project: command('项目侧栏', key('Digit1')),
  structure: command('文件结构', key('Digit7')),
  larger: command('增大字号', key('Equal'), key('Shift+Equal'), key('WheelUp')),
  smaller: command('减小字号', key('Minus'), key('WheelDown')),
  resetSize: command('重置字号', key('Digit0')),
  wrap: command('切换自动换行'),
  settings: command('编辑器设置', key('Comma')),
}
export type Action = keyof typeof commands
export type Keymap = Partial<Record<Action, Shortcut[]>>
export const actions = Object.keys(commands) as Action[]
export const bindings = (overrides: Keymap, action: Action) =>
  overrides[action] ?? commands[action].defaults
export const pointerNames: Record<string, string> = {
  MouseLeft: '左键',
  MouseRight: '右键',
  MouseMiddle: '中键',
  MouseBack: '侧键后退',
  MouseForward: '侧键前进',
  WheelUp: '滚轮向上',
  WheelDown: '滚轮向下',
  WheelLeft: '向左滚动',
  WheelRight: '向右滚动',
  ForceTouch: '触控板重按',
  PinchOut: '触控板放大',
  PinchIn: '触控板缩小',
}
const labels: Record<string, string> = {
  ...pointerNames,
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
    .map((k) => labels[k] ?? k.replace(/^(Key|Digit)/, ''))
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
