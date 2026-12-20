import { useEffect, useRef, useState } from 'react'
import { Play } from 'lucide-react'
import { tr } from '../i18n'

export function Goal({
  goal,
  label,
  run,
  disabled,
  hint,
}: {
  goal: string
  label: string
  run: (goal: string) => void
  disabled: boolean
  hint?: string
}) {
  const [menu, setMenu] = useState(false)
  return (
    <div className="goal" title={hint}>
      <button
        role="treeitem"
        className="tree-row java-leaf"
        title={hint ?? tr('maven.double', { goal })}
        disabled={disabled}
        onDoubleClick={() => run(goal)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') run(goal)
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          if (!disabled) setMenu(true)
        }}
      >
        <Play size={12} />
        <span className="truncate">{label}</span>
      </button>
      {menu && !disabled && (
        <button
          role="menuitem"
          className="run-goal"
          autoFocus
          onMouseDown={(e) => e.preventDefault()}
          onBlur={() => setMenu(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setMenu(false)
          }}
          onClick={() => {
            setMenu(false)
            run(goal)
          }}
        >
          <Play size={13} />
          {tr('maven.run')} {label}
        </button>
      )}
    </div>
  )
}

type OutputProps = {
  status: 'idle' | 'running' | 'failed' | 'success' | 'cancelled'
  log: string[]
  code?: number | null
  label: string
}

export function TaskOutput({ status, log, code, label }: OutputProps) {
  const output = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight
  }, [log])
  return (
    <>
      {status !== 'idle' && (
        <div className={'maven-status ' + status} role="status">
          {tr(`maven.${status}`)}
          {code != null && ' · ' + tr('go.ui.exit', { code })}
        </div>
      )}
      {!!log.length && (
        <pre ref={output} className="scroll" role="log" aria-label={label}>
          {log.join('\n')}
        </pre>
      )}
    </>
  )
}

export function Toggle({
  checked,
  label,
  toggle,
}: {
  checked: boolean
  label: string
  toggle: () => void
}) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="prefs-toggle"
      onClick={toggle}
    >
      <span className={'toggle ' + (checked ? 'checked' : '')} />
    </button>
  )
}
