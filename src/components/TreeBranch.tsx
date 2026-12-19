import { useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

export function Branch({
  title,
  icon,
  children,
  action,
  initial = false,
  detail,
}: {
  title: string
  icon: ReactNode
  children: ReactNode
  action?: ReactNode
  initial?: boolean
  detail?: string
}) {
  const [open, setOpen] = useState(initial)
  return (
    <div className="java-branch">
      <div className="java-heading">
        <button
          role="treeitem"
          className="tree-row"
          aria-expanded={open}
          title={detail ?? title}
          onClick={() => setOpen(!open)}
        >
          <span className="tree-arrow">
            <ChevronRight size={14} className={open ? 'down' : ''} />
          </span>
          {icon}
          <span className="truncate">{title}</span>
        </button>
        {action}
      </div>
      {open && <div role="group">{children}</div>}
    </div>
  )
}
