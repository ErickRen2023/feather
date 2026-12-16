import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { jdk, type Jdk } from '../language/java'
import { desktop } from '../workspace/storage'

export function JdkSettings({ changed }: { changed: () => void }) {
  const panel = useRef<HTMLElement>(null)
  const [current, setCurrent] = useState<Jdk | null>(null)
  const [busy, setBusy] = useState(desktop)
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest' })
  }, [current, error, busy])
  useEffect(() => {
    if (!desktop) return
    let active = true
    jdk('status')
      .then((value) => {
        if (active) setCurrent(value)
      })
      .catch((e) => {
        if (active) setError(String(e))
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
    }
  }, [])
  async function configure(action: 'select' | 'auto') {
    setBusy(true)
    setError('')
    try {
      const value = await jdk(action)
      if (value?.home !== current?.home || value?.custom !== current?.custom) changed()
      setCurrent(value)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section ref={panel} className="jdk-settings" aria-label="Java 解析器">
      <div className="prefs-row">
        <strong>Java 解析器</strong>
        <div className="spacer" />
        {desktop && (
          <>
            {(current?.custom || error) && (
              <button disabled={busy} className="prefs-link" onClick={() => void configure('auto')}>
                恢复自动检测
              </button>
            )}
            <button disabled={busy} className="prefs-link" onClick={() => void configure('select')}>
              <FolderOpen size={14} /> 选择 JDK 目录
            </button>
          </>
        )}
      </div>
      {!desktop ? (
        <small>网页版提供基础语法检查。请在桌面版配置 JDK 以启用编译器诊断和库源码跳转。</small>
      ) : current ? (
        <>
          <small>
            {current.custom ? '自定义' : '自动检测'} · JDK {current.version} ·{' '}
            {current.sources ? '已找到 src.zip' : '未找到 src.zip，将显示类声明'}
          </small>
          <code title={current.home}>
            {current.home.split(/([\\/])/).map((part, i) =>
              i % 2 ? (
                <Fragment key={i}>
                  {part}
                  <wbr />
                </Fragment>
              ) : (
                part
              ),
            )}
          </code>
        </>
      ) : (
        !error && (
          <small>
            {busy ? '正在检测 JDK…' : '未检测到 JDK，当前使用基础语法检查。请选择 JDK 11 或更高版本。'}
          </small>
        )
      )}
      {error && <small role="alert">{error}</small>}
    </section>
  )
}
