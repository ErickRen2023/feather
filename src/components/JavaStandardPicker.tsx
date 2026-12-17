import { tr } from '../i18n'
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown, ChevronsUpDown } from 'lucide-react'

// Intersect the LTS releases with javac's --release list. Preserve any custom selection.
const milestones = new Set([8, 11, 17, 21, 25])
type Level = number | null
type Props = {
  major?: number
  value: Level
  releases: number[]
  busy: boolean
  onChange: (release: Level) => void
}

export function JavaStandardPicker({ major, value, releases, busy, onChange }: Props) {
  const features: Record<number, string> = {
    6: tr('java.feature6'),
    7: tr('java.feature7'),
    8: tr('java.feature8'),
    9: tr('java.feature9'),
    10: tr('java.feature10'),
    11: tr('java.feature11'),
    12: tr('java.feature12'),
    13: 'FileSystems.newFileSystem(Path)',
    14: tr('java.feature14'),
    15: tr('java.feature15'),
    16: tr('java.feature16'),
    17: tr('java.feature17'),
    18: tr('java.feature18'),
    19: 'Thread.threadId()',
    20: 'URL.of()',
    21: tr('java.feature21'),
    22: tr('java.feature22'),
    23: tr('java.feature23'),
    24: 'Stream Gatherers',
    25: tr('java.feature25'),
    26: tr('java.feature26'),
  }

  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const [highlight, setHighlight] = useState<Level>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const supported = value === null || releases.includes(value)
  const featured = releases.filter((r) => milestones.has(r) || r === value)
  const choices: Level[] = [null, ...(all ? releases : featured)]
  const label = !major
    ? tr('java.choose')
    : value === null
      ? tr('java.followCurrent', { version: major })
      : supported
        ? 'Java ' + value
        : tr('java.unavailable', { name: 'Java ' + value })

  useLayoutEffect(() => {
    if (!open) return
    const anchor = trigger.current!
    const menu = popup.current!
    const pane = anchor.closest('.settings-pane')!
    function position() {
      const bounds = pane.getBoundingClientRect()
      const { top, bottom } = anchor.getBoundingClientRect()
      const below = bounds.bottom - bottom
      const above = top - bounds.top
      const flip = below < 260 && above > below
      menu.classList.toggle('above', flip)
      const height = Math.min(330, (flip ? above : below) - 12)
      menu.style.maxHeight = height + 'px'
      menu.classList.toggle('compact', height < 260)
    }
    position()
    const dismiss = () => setOpen(false)
    window.addEventListener('resize', position)
    pane.addEventListener('scroll', dismiss)
    return () => {
      window.removeEventListener('resize', position)
      pane.removeEventListener('scroll', dismiss)
    }
  }, [open])

  useLayoutEffect(() => {
    popup.current?.querySelector('.highlight')?.scrollIntoView({ block: 'nearest' })
  }, [highlight, all, open])

  function show() {
    trigger.current?.focus({ preventScroll: true })
    setHighlight(supported ? value : null)
    setAll(false)
    setOpen(true)
  }
  function choose(level: Level) {
    setOpen(false)
    if (value !== level) onChange(level)
  }
  function keyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (busy) return
    const index = choices.indexOf(highlight)
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        if (!open) show()
        else if (event.key === 'ArrowDown' && index < choices.length - 1)
          setHighlight(choices[index + 1])
        else if (event.key === 'ArrowUp' && index > 0) setHighlight(choices[index - 1])
        break
      case 'Home':
      case 'End':
        if (!open) return
        setHighlight(choices[event.key === 'Home' ? 0 : choices.length - 1])
        break
      case 'Enter':
      case ' ':
        if (open) choose(highlight)
        else show()
        break
      default:
        return
    }
    event.preventDefault()
  }

  return (
    <div
      className="standard-picker"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
      }}
      onKeyDown={(e) => {
        if (open && e.key === 'Escape') {
          e.preventDefault()
          setOpen(false)
          trigger.current?.focus()
        }
      }}
    >
      <button
        id="java-standard"
        ref={trigger}
        role="combobox"
        aria-expanded={open}
        aria-controls={open ? 'java-standards' : undefined}
        aria-activedescendant={open ? 'standard-' + highlight : undefined}
        disabled={!major || !releases.length}
        aria-disabled={busy || !major || !releases.length}
        onClick={() => {
          if (busy) return
          if (open) setOpen(false)
          else show()
        }}
        onKeyDown={keyDown}
      >
        <span className="truncate">{label}</span>
        <ChevronsUpDown size={14} />
      </button>
      {open && (
        <div ref={popup} className="standard-popup" onMouseDown={(event) => event.preventDefault()}>
          <div id="java-standards" className="scroll" role="listbox" aria-label={tr('java.levels')}>
            {choices.map((level) => (
              <div
                key={level ?? 'auto'}
                id={'standard-' + level}
                role="option"
                aria-selected={level === value}
                className={level === highlight ? 'highlight' : ''}
                onPointerMove={() => setHighlight(level)}
                onClick={() => choose(level)}
              >
                <span>{level === null ? tr('java.follow') : 'Java ' + level}</span>
                <small>
                  {level === null ? tr('java.current', { version: major! }) : features[level]}
                </small>
                {value === level && <Check size={15} />}
              </div>
            ))}
          </div>
          {featured.length < releases.length && (
            <button
              className="prefs-link"
              aria-expanded={all}
              aria-controls="java-standards"
              onClick={() => {
                setAll(!all)
                setHighlight(supported ? value : null)
                trigger.current?.focus({ preventScroll: true })
              }}
            >
              {all ? tr('java.major') : tr('java.all')}
              <ChevronDown size={14} />
            </button>
          )}
        </div>
      )}
    </div>
  )
}
