import {
  Braces,
  File,
  FileCode2,
  FileText,
  Hash,
  Settings,
  Terminal,
  Box,
  Globe,
  Database,
  type LucideIcon,
} from 'lucide-react'
import { ext, fileName } from '../language/model'
import type { ReactNode, MouseEventHandler } from 'react'

export function Tool({
  icon: Icon,
  label,
  onClick,
  active,
  disabled,
  children,
  size = 17,
  className = '',
}: {
  icon?: LucideIcon
  label: string
  onClick?: MouseEventHandler<HTMLButtonElement>
  active?: boolean
  disabled?: boolean
  children?: ReactNode
  size?: number
  className?: string
}) {
  return (
    <button
      className={'tool ' + (active ? 'on ' : '') + className}
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      {Icon && <Icon size={size} />}
      {children}
    </button>
  )
}

export function DirIcon({ open, root = false }: { open: boolean; root?: boolean }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 20 20"
      fill="none"
      className={'dir-icon' + (root ? ' root-icon' : '')}
    >
      <path
        d="M1.6 5c0-1 .65-1.75 1.7-1.75h4.6l2 2h6.4c1.2 0 1.9.7 1.9 1.8v8.15c0 .9-.6 1.55-1.6 1.55H3.3c-1.1 0-1.7-.75-1.7-1.8Z"
        fill="currentColor"
        opacity={open ? 0.64 : 0.92}
      />
      {open && (
        <path
          d="M3.5 9c.15-.9.65-1.35 1.55-1.35h13.1c.95 0 1.42.65 1.2 1.6l-1.65 6.4c-.16.75-.74 1.1-1.48 1.1H2.1Z"
          fill="currentColor"
        />
      )}
    </svg>
  )
}
function Glyph({ text, color }: { text: string; color: string }) {
  return (
    <span className="file-glyph" style={{ color }}>
      {text}
    </span>
  )
}
export function FileIcon({ path }: { path: string }) {
  const suffix = ext(path)
  const cls = 'file-icon'
  if (fileName(path) === 'package.json') return <Box className={cls} color="var(--red)" size={16} />
  if (fileName(path) === 'tsconfig.json')
    return <Settings className={cls} color="var(--blue)" size={16} />
  switch (suffix) {
    case 'tsx':
    case 'jsx':
      return <Glyph color="var(--cyan)" text="⚛" />
    case 'ts':
    case 'mts':
    case 'cts':
      return <span className="file-logo ts">TS</span>
    case 'js':
    case 'mjs':
    case 'cjs':
      return <span className="file-logo js">JS</span>
    case 'py':
    case 'pyw':
    case 'pyi':
      return (
        <svg className={cls} viewBox="0 0 18 18" width="16" height="16">
          <path
            fill="#609fe3"
            d="M9 .5Q5 .5 5 2.5v2h4v.85H3q-2.5 0-2.5 4t2.4 4h1.25v-2A3 3 0 0 1 7.2 8.2h3.9Q13 8.2 13 6V2.6Q13 .5 9 .5"
          />
          <circle fill="#f3f8ff" cx="7" cy="2.6" r=".8" />
          <path
            fill="#f5ca60"
            transform="rotate(180 9 9)"
            d="M9 .5Q5 .5 5 2.5v2h4v.85H3q-2.5 0-2.5 4t2.4 4h1.25v-2A3 3 0 0 1 7.2 8.2h3.9Q13 8.2 13 6V2.6Q13 .5 9 .5"
          />
          <circle fill="#725622" cx="11" cy="15.4" r=".8" />
        </svg>
      )
    case 'java':
      return (
        <svg
          className={cls}
          viewBox="0 0 18 18"
          width="16"
          height="16"
          fill="none"
          strokeWidth="1.5"
          strokeLinecap="round"
        >
          <path stroke="#ed9060" d="M9 1c4 2-6 3-1 6m4-3c-3 1-3 2-2 3" />
          <path stroke="#78b2ed" d="M3 9q5 1.7 10 0m1 0q3 0 0 3M5 12q3 1 6 0m-8 2q4 2 11 0M4 17h8" />
        </svg>
      )
    case 'html':
    case 'xml':
      return <Glyph color="var(--orange)" text="&lt;&gt;" />
    case 'css':
    case 'scss':
      return <Hash className={cls} size={16} color="var(--accent)" />
    case 'md':
      return <span className="markdown-icon">M↓</span>
    case 'json':
      return <Braces className={cls} size={16} color="var(--yellow)" />
    case 'rs':
      return <Glyph color="var(--orange)" text="R" />
    case 'go':
      return <Glyph color="var(--cyan)" text="Go" />
    case 'c':
    case 'h':
    case 'cpp':
    case 'hpp':
      return <Glyph color="var(--blue)" text={suffix.length > 1 ? 'C+' : 'C'} />
    case 'sql':
      return <Database className={cls} size={16} color="var(--cyan)" />
    case 'sh':
      return <Terminal className={cls} size={16} color="var(--green)" />
    case 'txt':
    case 'log':
      return <FileText className={cls} size={16} />
    case 'vue':
      return <Glyph color="var(--green)" text="V" />
    case 'svg':
      return <Globe className={cls} size={16} color="var(--orange)" />
    case 'toml':
    case 'yaml':
    case 'yml':
      return <FileCode2 className={cls} size={16} color="var(--red)" />
    default:
      return <File className={cls} size={16} />
  }
}
export function SymbolIcon({ kind }: { kind: string }) {
  return (
    <span className={'symbol-icon ' + kind}>{kind === 'function' ? 'ƒ' : kind[0].toUpperCase()}</span>
  )
}
