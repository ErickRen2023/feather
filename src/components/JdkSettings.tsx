import { MavenSettings } from './MavenSettings'
import { tr } from '../i18n'
import { useEffect, useState } from 'react'
import { Check, Pencil, Plus, ScanSearch, Trash2, X } from 'lucide-react'
import { jdk, type JavaSettings, type Jdk, type JdkRequest } from '../language/java'
import { desktop } from '../workspace/storage'
import { Tool } from './Icons'
import { JavaStandardPicker } from './JavaStandardPicker'

type RowAction = Extract<JdkRequest, { kind: 'rename' | 'remove' }>

function label({ name, display, info }: Jdk) {
  return name || (info ? 'JDK ' + info.version + (info.vendor ? ' · ' + info.vendor : '') : display)
}

function current(settings?: JavaSettings) {
  return settings?.entries.find((item) => item.home === settings.current)
}

export function JdkSettings({ changed }: { changed: () => void }) {
  const [version, setVersion] = useState(21)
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
        setNotice(count > 0 ? tr('java.added', { count }) : tr('java.noneFound'))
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
    <section className="jdk-settings" aria-label={tr('java.settings')} aria-busy={busy}>
      <h3>{tr('java.settings')}</h3>
      {(error || settings?.error) && <p role="alert">{error || settings?.error}</p>}
      {!desktop ? (
        <p>{tr('java.web')}</p>
      ) : !settings ? (
        busy && <p>{tr('java.scanning')}</p>
      ) : (
        <>
          <div className="setting-row">
            <div>
              <label htmlFor="current-jdk">{tr('java.active')}</label>
              <small>{tr('java.activeHint')}</small>
            </div>
            <select
              id="current-jdk"
              value={settings.active ?? ''}
              disabled={busy || !settings.entries.length}
              onChange={(e) => void configure({ kind: 'use', home: e.target.value || null })}
            >
              <option value="">
                {!settings.active && selected?.info
                  ? tr('java.autoVersion', { version: selected.info.major })
                  : tr('java.auto')}
              </option>
              {settings.entries.map((item) => (
                <option key={item.home} value={item.home} disabled={!item.info} title={item.home}>
                  {item.info ? label(item) : tr('java.unavailable', { name: label(item) })}
                </option>
              ))}
            </select>
          </div>
          <div className="setting-row">
            <div>
              <label htmlFor="java-standard">{tr('java.level')}</label>
              <small>{tr('java.levelHint')}</small>
            </div>
            <JavaStandardPicker
              major={selected?.info?.major}
              value={selected?.release ?? null}
              releases={settings.releases}
              busy={busy}
              onChange={(release) =>
                selected && void configure({ kind: 'standard', home: selected.home, release })
              }
            />
          </div>
          <div className="prefs-row jdk-toolbar">
            <strong>{tr('java.local')}</strong>
            <span>{settings.entries.length}</span>
            <span role="status">{notice}</span>
            <div className="spacer" />
            <button
              className="prefs-link"
              disabled={busy}
              onClick={() => void configure({ kind: 'scan' })}
            >
              <ScanSearch size={15} /> {tr('java.scan')}
            </button>
            <button className="jdk-add" disabled={busy} onClick={() => void configure({ kind: 'add' })}>
              <Plus size={15} /> {tr('java.add')}
            </button>
          </div>
          {!selected && <p>{settings.active ? tr('java.missing') : tr('java.noJdks')}</p>}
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
          <div className="jdk-download">
            <select
              disabled={busy}
              aria-label="Temurin"
              value={version}
              onChange={(e) => setVersion(Number(e.target.value))}
            >
              {[11, 17, 21, 25].map((n) => (
                <option key={n} value={n}>
                  Temurin {n}
                </option>
              ))}
            </select>
            <button disabled={busy} onClick={() => void configure({ kind: 'download', version })}>
              {tr('java.download')}
            </button>
          </div>
          <MavenSettings entries={settings.entries} changed={changed} />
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
        info.sources ? tr('java.sources') : tr('java.noSources'),
      ]
        .filter(Boolean)
        .join(' · ')
    : tr('java.noDirectory')
  return (
    <li className="jdk-item">
      <span className="plugin-symbol">{info?.major ?? '–'}</span>
      <div className="jdk-details">
        <div className="prefs-row">
          {action?.kind === 'rename' ? (
            <input
              autoFocus
              aria-label={tr('java.name')}
              maxLength={64}
              placeholder={tr('java.nameHint')}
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
              {active && <span className="jdk-active">{tr('java.inUse')}</span>}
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
          <Tool
            icon={Check}
            label={tr('java.saveName')}
            size={15}
            disabled={busy}
            onClick={() => apply(action)}
          />
          <Tool
            icon={X}
            label={tr('java.cancelRename')}
            size={15}
            disabled={busy}
            onClick={() => edit()}
          />
        </>
      ) : action?.kind === 'remove' ? (
        <div className="jdk-confirm">
          <small>{tr('java.removeHint')}</small>
          <button className="prefs-link" disabled={busy} onClick={() => edit()}>
            {tr('action.cancel')}
          </button>
          <button disabled={busy} onClick={() => apply(action)}>
            {tr('java.confirmRemove')}
          </button>
        </div>
      ) : (
        <>
          <Tool
            icon={Pencil}
            label={tr('action.rename') + ' ' + name}
            size={15}
            disabled={busy}
            onClick={() => edit({ kind: 'rename', home, name })}
          />
          <Tool
            icon={Trash2}
            label={tr('action.remove') + ' ' + name}
            size={15}
            disabled={busy}
            onClick={() => edit({ kind: 'remove', home })}
          />
        </>
      )}
    </li>
  )
}
