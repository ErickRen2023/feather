import { useEffect, useState } from 'react'
import { Check, Pencil, Plus, ScanSearch, Trash2, X } from 'lucide-react'
import { jdk, type JavaSettings, type Jdk, type JdkRequest } from '../language/java'
import { desktop } from '../workspace/storage'
import { Tool } from './Icons'

type RowAction = Extract<JdkRequest, { kind: 'rename' | 'remove' }>

function label({ name, display, info }: Jdk) {
  return name || (info ? 'JDK ' + info.version + (info.vendor ? ' · ' + info.vendor : '') : display)
}

function current(settings?: JavaSettings) {
  return settings?.entries.find((item) => item.home === settings.current)
}

export function JdkSettings({ changed }: { changed: () => void }) {
  const [settings, setSettings] = useState<JavaSettings>()
  const [busy, setBusy] = useState(desktop)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [action, setAction] = useState<RowAction>()
  const selected = current(settings)

  useEffect(() => {
    if (!desktop) return
    let active = true
    jdk({ kind: 'status' })
      .then((value) => {
        if (active) setSettings(value)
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

  async function configure(request: JdkRequest) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const value = await jdk(request)
      const next = current(value)
      if (selected?.home !== next?.home || selected?.release !== next?.release) changed()
      if (request.kind === 'scan' && settings) {
        const count = value.entries.length - settings.entries.length
        setNotice(count > 0 ? '新增 ' + count + ' 个 JDK' : '未发现新 JDK')
      }
      setSettings(value)
      setAction(undefined)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="jdk-settings" aria-label="Java 语言设置" aria-busy={busy}>
      <h3>Java 语言设置</h3>
      {(error || settings?.error) && <p role="alert">{error || settings?.error}</p>}
      {!desktop ? (
        <p>
          网页版提供基础语法检查。请在桌面版添加本机 JDK，选择 Java 标准并启用编译器诊断和库源码跳转。
        </p>
      ) : !settings ? (
        busy && <p>正在检测本机 JDK…</p>
      ) : (
        <>
          <div className="setting-row">
            <div>
              <label htmlFor="current-jdk">当前 JDK</label>
              <small>用于本机所有项目的代码检查和源码跳转</small>
            </div>
            <select
              id="current-jdk"
              value={settings.active ?? ''}
              disabled={busy || !settings.entries.length}
              onChange={(e) => void configure({ kind: 'use', home: e.target.value || null })}
            >
              <option value="">
                自动选择{!settings.active && selected ? '（JDK ' + selected.info?.major + '）' : ''}
              </option>
              {settings.entries.map((item) => (
                <option key={item.home} value={item.home} disabled={!item.info} title={item.home}>
                  {label(item)}
                  {!item.info && '（不可用）'}
                </option>
              ))}
            </select>
          </div>
          <div className="setting-row">
            <div>
              <label htmlFor="java-standard">Java 语言标准</label>
              <small>每个 JDK 可单独设置语法和标准库版本</small>
            </div>
            <select
              id="java-standard"
              value={selected?.release ?? ''}
              disabled={busy || !selected || !settings.releases.length}
              onChange={(e) =>
                selected &&
                void configure({
                  kind: 'standard',
                  home: selected.home,
                  release: Number(e.target.value) || null,
                })
              }
            >
              <option value="">
                {selected ? '跟随 JDK（Java ' + selected.info?.major + '）' : '请先选择 JDK'}
              </option>
              {selected?.release && !settings.releases.includes(selected.release) && (
                <option value={selected.release} disabled>
                  Java {selected.release}（不可用）
                </option>
              )}
              {settings.releases.map((release) => (
                <option key={release} value={release}>
                  Java {release}
                </option>
              ))}
            </select>
          </div>
          <div className="prefs-row jdk-toolbar">
            <strong>本机 JDK</strong>
            <span>{settings.entries.length}</span>
            <span role="status">{notice}</span>
            <div className="spacer" />
            <button
              className="prefs-link"
              disabled={busy}
              onClick={() => void configure({ kind: 'scan' })}
            >
              <ScanSearch size={15} /> 扫描本机
            </button>
            <button className="jdk-add" disabled={busy} onClick={() => void configure({ kind: 'add' })}>
              <Plus size={15} /> 添加 JDK
            </button>
          </div>
          {!selected && (
            <p>
              {settings.active
                ? '已选的 JDK 不可用，请切换到其他 JDK 或改用「自动选择」。'
                : '未找到可用的 JDK。请扫描本机或添加 JDK 11 及以上版本的主目录。'}
            </p>
          )}
          <ul className="jdk-list">
            {settings.entries.map((item) => (
              <JdkItem
                key={item.home}
                item={item}
                active={item.home === settings.current}
                busy={busy}
                action={action?.home === item.home ? action : undefined}
                edit={setAction}
                apply={configure}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

function JdkItem({
  item,
  active,
  busy,
  action,
  edit,
  apply,
}: {
  item: Jdk
  active: boolean
  busy: boolean
  action?: RowAction
  edit: (action?: RowAction) => void
  apply: (request: RowAction) => void
}) {
  const { home, info, release } = item
  const name = label(item)
  const details = info
    ? [
        item.name && 'JDK ' + info.version,
        'Java ' + (release ?? info.major),
        info.sources ? '已找到 src.zip' : '缺少 src.zip，仅显示类声明',
      ]
        .filter(Boolean)
        .join(' · ')
    : '目录不可用'
  return (
    <li className="jdk-item">
      <span className="plugin-symbol">{info?.major ?? '–'}</span>
      <div className="jdk-details">
        <div className="prefs-row">
          {action?.kind === 'rename' ? (
            <input
              autoFocus
              aria-label="JDK 名称"
              maxLength={64}
              placeholder="留空恢复默认名称"
              value={action.name}
              disabled={busy}
              onFocus={(e) => e.target.select()}
              onChange={(e) => edit({ ...action, name: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) apply(action)
              }}
            />
          ) : (
            <>
              <strong className="truncate" title={name}>
                {name}
              </strong>
              {active && <span className="jdk-active">使用中</span>}
            </>
          )}
        </div>
        <small>{details}</small>
        <code className="truncate" title={home}>
          {item.display}
        </code>
      </div>
      {action?.kind === 'rename' ? (
        <>
          <Tool icon={Check} label="保存名称" size={15} disabled={busy} onClick={() => apply(action)} />
          <Tool icon={X} label="取消重命名" size={15} disabled={busy} onClick={() => edit()} />
        </>
      ) : action?.kind === 'remove' ? (
        <div className="jdk-confirm">
          <small>仅从列表移除，保留本机文件</small>
          <button className="prefs-link" disabled={busy} onClick={() => edit()}>
            取消
          </button>
          <button disabled={busy} onClick={() => apply(action)}>
            确认移除
          </button>
        </div>
      ) : (
        <>
          <Tool
            icon={Pencil}
            label={'重命名 ' + name}
            size={15}
            disabled={busy}
            onClick={() => edit({ kind: 'rename', home, name })}
          />
          <Tool
            icon={Trash2}
            label={'移除 ' + name}
            size={15}
            disabled={busy}
            onClick={() => edit({ kind: 'remove', home })}
          />
        </>
      )}
    </li>
  )
}
