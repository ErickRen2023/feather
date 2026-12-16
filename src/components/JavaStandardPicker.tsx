import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown, ChevronsUpDown } from 'lucide-react'

// Intersect the LTS releases with javac's --release list. Preserve any custom selection.
const milestones = new Set([8, 11, 17, 21, 25])
const features: Record<number, string> = {
  6: 'Java 编译器 API',
  7: '自动关闭资源、菱形语法',
  8: 'Lambda 表达式、Stream API',
  9: '模块系统、接口私有方法',
  10: 'var 局部变量类型推断',
  11: 'HTTP 客户端、Lambda 参数支持 var',
  12: 'String.indent() 和 transform()',
  13: 'FileSystems.newFileSystem(Path)',
  14: 'switch 表达式',
  15: '多行文本块',
  16: 'record、instanceof 模式匹配',
  17: '密封类和接口（sealed）',
  18: '简易 Web 服务器',
  19: 'Thread.threadId()',
  20: 'URL.of()',
  21: '虚拟线程、switch 模式匹配',
  22: '未命名变量与模式',
  23: 'Markdown 文档注释',
  24: 'Stream Gatherers',
  25: '模块导入、紧凑源文件',
  26: 'HTTP 客户端支持 HTTP/3',
}

type Level = number | null
type Props = {
  major?: number
  value: Level
  releases: number[]
  busy: boolean
  onChange: (release: Level) => void
}

export function JavaStandardPicker({ major, value, releases, busy, onChange }: Props) {
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const [highlight, setHighlight] = useState<Level>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const supported = value === null || releases.includes(value)
  const featured = releases.filter((r) => milestones.has(r) || r === value)
  const choices: Level[] = [null, ...(all ? releases : featured)]
  const label = !major
    ? '请先选择 JDK'
    : value === null
      ? '跟随 JDK（Java ' + major + '）'
      : 'Java ' + value + (supported ? '' : '（不可用）')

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
          <div id="java-standards" className="scroll" role="listbox" aria-label="可选 Java 语言标准">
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
                <span>{level === null ? '跟随 JDK' : 'Java ' + level}</span>
                <small>{level === null ? '当前为 Java ' + major : features[level]}</small>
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
              {all ? '只显示主要版本' : '显示全部版本'}
              <ChevronDown size={14} />
            </button>
          )}
        </div>
      )}
    </div>
  )
}
