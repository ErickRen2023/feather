import { tr, locale } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Keyboard, Mouse, Plus, RotateCcw, Search, X } from 'lucide-react'
import { Tool } from './Icons'
import { mac } from '../workspace/storage'
import {
  actions,
  commands,
  assign,
  bindings,
  conflicts,
  keyStroke,
  mouseButtons,
  pointerNames,
  restore,
  shortcutLabel,
  stroke,
  strokeLabel,
  wheelCode,
  type Action,
  type Keymap,
  type Shortcut,
} from '../input/keymap'

type Edit = { action: Action; index: number }
type Props = { map: Keymap; change: (map: Keymap) => void }

function BindingEditor({ map, change, edit, close }: Props & { edit: Edit; close: () => void }) {
  const { action, index } = edit
  const initial = bindings(map, action)[index]
  const [parts, setParts] = useState([initial?.[0] ?? '', initial?.[1] ?? ''])
  const [slot, select] = useState(0)
  const pad = useRef<HTMLDivElement>(null)
  const selected = parts[slot].split('+')
  function capture(input: string) {
    if (!input) return
    setParts((prev) => prev.map((part, i) => (i === slot ? input : part)))
  }
  useEffect(() => {
    const target = pad.current!
    target.focus({ preventScroll: true })
    const events = new AbortController()
    const options = { capture: true, passive: false, signal: events.signal }
    function key(e: KeyboardEvent) {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
        return
      }
      if (document.activeElement instanceof HTMLSelectElement) return
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) capture(keyStroke(e))
    }
    function wheel(e: WheelEvent) {
      e.preventDefault()
      capture(stroke(e, wheelCode(e)))
    }
    function pressure(e: Event) {
      e.preventDefault()
      if (e.type === 'webkitmouseforcedown') capture(stroke(e as MouseEvent, 'ForceTouch'))
    }
    function gesture(e: Event) {
      e.preventDefault()
      const pinch = e as MouseEvent & { scale: number }
      if (Math.abs(pinch.scale - 1) > 0.04)
        capture(stroke(pinch, pinch.scale > 1 ? 'PinchOut' : 'PinchIn'))
    }
    window.addEventListener('keydown', key, options)
    target.addEventListener('wheel', wheel, options)
    target.addEventListener('webkitmouseforcewillbegin', pressure, options)
    target.addEventListener('webkitmouseforcedown', pressure, options)
    target.addEventListener('gesturestart', gesture, options)
    target.addEventListener('gesturechange', gesture, options)
    return () => events.abort()
  }, [slot])
  const keys: Shortcut = parts[1] ? [parts[0], parts[1]] : [parts[0]]
  const clash = conflicts(map, keys, edit)
  const qualifiers = ['Meta', 'Ctrl', 'Alt', 'Shift']
  const code = selected.at(-1) ?? ''
  const combine = (mods: string[], end: string) =>
    capture([...qualifiers.filter((k) => mods.includes(k)), end].join('+'))
  const valid = !!parts[0] && !parts.some((part) => part.endsWith('+'))
  return (
    <div className="binding-editor">
      <button className="prefs-link" onClick={close}>
        <ArrowLeft size={14} />
        {tr('keymap.title')}
      </button>
      <h3>{commands[action].name}</h3>
      <div className="stroke-pair">
        {parts.map((part, i) => (
          <div key={i}>
            <button
              aria-pressed={slot === i}
              aria-label={i ? tr('keymap.second') : tr('keymap.first')}
              className={slot === i ? 'recording' : ''}
              onClick={() => select(i)}
            >
              <small>{i ? tr('keymap.optional') : tr('keymap.first')}</small>
              <kbd>
                {part ? strokeLabel(part) : slot === i ? tr('keymap.recording') : tr('keymap.record')}
              </kbd>
            </button>
            {part && (
              <Tool
                label={i ? tr('keymap.clearSecond') : tr('keymap.clearFirst')}
                icon={X}
                size={14}
                onClick={() => {
                  setParts(parts.map((p, j) => (i === j ? '' : p)))
                  select(i)
                }}
              />
            )}
            {!i && <ArrowRight size={15} />}
          </div>
        ))}
      </div>
      <div
        ref={pad}
        className="gesture-pad"
        aria-label={tr('keymap.input')}
        tabIndex={0}
        onMouseDown={(e) => {
          e.preventDefault()
          if (mouseButtons[e.button]) capture(stroke(e, mouseButtons[e.button]))
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <span>
          <Keyboard size={20} />
          <Mouse size={20} />
        </span>
        {tr('keymap.prompt')}
        <small>{tr('keymap.help')}</small>
      </div>
      <div className="manual-gesture">
        {qualifiers.map((key) => (
          <button
            key={key}
            aria-pressed={selected.includes(key)}
            className={selected.includes(key) ? 'selected' : ''}
            onClick={() =>
              combine(
                selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key],
                code,
              )
            }
          >
            {key === 'Meta' && mac ? '⌘ Command' : key === 'Alt' && mac ? '⌥ Option' : key}
          </button>
        ))}
        <select
          value={pointerNames[code] ? code : ''}
          aria-label={tr('keymap.choose')}
          onChange={(e) => {
            combine(selected, e.target.value)
            pad.current?.focus()
          }}
        >
          <option disabled value="">
            {tr('keymap.gesture')}
          </option>
          {Object.entries(pointerNames).map(([id, label]) => (
            <option key={id} value={id}>
              {tr(label)}
            </option>
          ))}
        </select>
      </div>
      {clash.length > 0 && (
        <p role="alert">
          {tr('keymap.conflict', {
            shortcuts: new Intl.ListFormat(locale()).format(clash.map((a) => commands[a].name)),
          })}
        </p>
      )}
      <footer>
        <button onClick={close}>{tr('action.cancel')}</button>
        <button
          className="primary"
          disabled={!valid}
          onClick={() => {
            change(assign(map, action, index, keys))
            close()
          }}
        >
          {clash.length ? tr('keymap.replace') : tr('keymap.apply')}
        </button>
      </footer>
    </div>
  )
}

export function KeymapPanel({ map, change }: Props) {
  const [query, setQuery] = useState('')
  const [edit, setEdit] = useState<Edit>()
  const [reset, askReset] = useState(false)
  const list = actions.filter((action) =>
    [commands[action].name, action, ...bindings(map, action).map(shortcutLabel)]
      .join(' ')
      .toLowerCase()
      .includes(query.toLowerCase().trim()),
  )
  if (edit)
    return <BindingEditor map={map} change={change} edit={edit} close={() => setEdit(undefined)} />
  return (
    <>
      <div className="prefs-row">
        <h3>{tr('keymap.title')}</h3>
        <div className="spacer" />
        {reset ? (
          <>
            <button className="prefs-link" onClick={() => askReset(false)}>
              {tr('action.cancel')}
            </button>
            <button
              className="prefs-link"
              onClick={() => {
                change({})
                askReset(false)
              }}
            >
              {tr('keymap.confirm')}
            </button>
          </>
        ) : (
          <button
            className="prefs-link"
            disabled={!Object.keys(map).length}
            onClick={() => askReset(true)}
          >
            <RotateCcw size={13} />
            {tr('action.reset')}
          </button>
        )}
      </div>
      <p>{tr('keymap.hint')}</p>
      <label className="prefs-field">
        <Search size={15} />
        <input
          aria-label={tr('keymap.search')}
          placeholder={tr('keymap.placeholder')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="scroll key-list">
        {list.map((action) => {
          const title = commands[action].name
          const keys = bindings(map, action)
          return (
            <div key={action} className="key-row" data-action={action}>
              <span>{title}</span>
              <div className="bindings">
                {keys.map((key, index) => (
                  <div className="binding" key={index}>
                    <button
                      aria-label={tr('keymap.edit', { action: title, key: shortcutLabel(key) })}
                      onClick={() => setEdit({ action, index })}
                    >
                      <kbd>{shortcutLabel(key)}</kbd>
                    </button>
                    <button
                      aria-label={tr('keymap.remove', { action: title, key: shortcutLabel(key) })}
                      onClick={() => change({ ...map, [action]: keys.filter((_, i) => i !== index) })}
                    >
                      <X size={11} />
                    </button>
                  </div>
                ))}
                {!keys.length && <small>{tr('keymap.none')}</small>}
              </div>
              {map[action] && (
                <Tool
                  icon={RotateCcw}
                  label={tr('keymap.reset', { action: title })}
                  size={13}
                  onClick={() => change(restore(map, action))}
                />
              )}
              <Tool
                icon={Plus}
                label={tr('keymap.add', { action: title })}
                size={15}
                onClick={() => setEdit({ action, index: -1 })}
              />
            </div>
          )
        })}
        {!list.length && <p>{tr('keymap.noResults')}</p>}
      </div>
    </>
  )
}
