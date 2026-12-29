import { useState } from 'react'
import { tr } from '../i18n'
import type { Workbench } from '../workspace/workbench'
import type { NativeProject } from '../workspace/native'
import { pluginFor } from '../language/plugins'

export function LanguageStatus({ wb, settings }: { wb: Workbench; settings: () => void }) {
  const b = wb.active
  if (!b || !wb.pluginEnabled(b.path)) return null
  if (wb.analysisPaused)
    return (
      <span className="reading-status" title={tr('language.large')} data-reading="reading.paused">
        {tr('reading.paused')}
      </span>
    )
  const service = wb.native.owner(b.path)
  const profile = pluginFor(b.path)?.profile
  const project = wb.registry.owner(b.path)
  let state = service?.state
  if (!state) {
    if (wb.scriptTypes.missing.has(b.path)) state = 'reading.missing'
    else if (profile?.group === 'JavaScript / TypeScript' && wb.scriptTypes.loading)
      state = 'reading.loading'
    else if (
      b.text.length > 500000 ||
      (wb.scriptTypes.partial && profile?.group === 'JavaScript / TypeScript')
    )
      state = 'reading.partial'
    else if (!profile) state = 'reading.basic'
    else if (pluginFor(b.path)?.engine === 'syntax' && !profile.server)
      state = wb.partial ? 'reading.partial' : 'reading.local'
    else if (wb.check === 'failed') state = 'reading.failed'
    else if (profile?.server && !service) state = 'reading.onlyDesktop'
    else if (wb.check === 'partial') state = 'reading.partial'
    else state = wb.check === 'checking' ? 'reading.loading' : 'reading.ready'
  }
  const title = [
    project?.manager,
    project?.root || '.',
    service?.tools?.server,
    service?.error || tr(state),
  ]
    .filter(Boolean)
    .join(' · ')
  const gradle =
    wb.gradle?.builds.length && ['Java', 'Kotlin'].includes(pluginFor(b.path)?.id ?? '')
      ? wb.gradle
      : undefined
  if (gradle && !service) {
    const status = gradle.busy
      ? 'reading.loading'
      : gradle.error
        ? 'reading.partial'
        : gradle.projects.length
          ? 'reading.ready'
          : 'reading.trust'
    return (
      <button
        className="reading-status"
        data-reading={status}
        title={gradle.error || tr('gradle.import')}
        onClick={settings}
      >
        Gradle · {tr(status)}
      </button>
    )
  }
  if (!service)
    return (
      <span className="reading-status" title={title} data-reading={state}>
        {tr(state)}
      </span>
    )
  return (
    <button
      className="reading-status"
      title={title}
      aria-label={tr('reading.tools')}
      data-reading={state}
      onClick={settings}
    >
      <span className="truncate">
        {service.server} · {tr(state)}
      </span>
    </button>
  )
}
function Settings({ service: s }: { service: NativeProject }) {
  const [config, edit] = useState(s.config)
  const [features, setFeatures] = useState(config.features.join(', '))
  const [includes, setIncludes] = useState(config.includes.join('\n'))
  const value = {
    ...config,
    features: features
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean),
    includes: includes
      .split('\n')
      .map((v) => v.trim())
      .filter(Boolean),
  }
  return (
    <>
      <h3>
        {s.label} · {s.server}
      </h3>
      <p>
        {s.module || '.'} · {tr(s.state)}
      </p>
      {(['server', 'sdk'] as const).map((k) => (
        <label key={k}>
          {tr(k === 'sdk' ? 'reading.sdkPath' : 'reading.tool')}
          <input
            value={config[k]}
            placeholder={s.tools?.[k] || tr('reading.toolPath')}
            onChange={(e) => edit({ ...config, [k]: e.target.value })}
          />
        </label>
      ))}
      {s.language === 'rust' && (
        <label>
          {tr('reading.features')}
          <input value={features} onChange={(e) => setFeatures(e.target.value)} />
        </label>
      )}
      {['c', 'cpp'].includes(s.language) && (
        <label>
          {tr('reading.includes')}
          <textarea rows={3} value={includes} onChange={(e) => setIncludes(e.target.value)} />
        </label>
      )}
      <p>{tr('reading.confirm')}</p>
      <div className="prefs-row">
        <button className="button" disabled={s.pending} onClick={() => void s.probe(value)}>
          {tr('reading.rescan')}
        </button>
        {!s.trusted &&
          (s.language === 'rust' ||
            s.language === 'csharp' ||
            (s.language === 'shellscript' && !/^win/i.test(navigator.platform))) && (
            <button
              className="button"
              disabled={s.pending}
              onClick={async () => {
                if (await s.install())
                  edit({ ...config, sdk: s.language === 'rust' ? '' : config.sdk, server: '' })
              }}
            >
              {tr('reading.install')}
            </button>
          )}
        {(s.trusted || s.pending) && (
          <button className="button" onClick={() => s.stop()}>
            {tr(s.trusted ? 'reading.stop' : 'maven.stop')}
          </button>
        )}
        <button className="button primary" disabled={s.pending} onClick={() => void s.trust(value)}>
          {tr('reading.trustAction')}
        </button>
      </div>
      {s.error && <p className="error">{s.error}</p>}
    </>
  )
}
function Gradle({ session: g }: { session: import('../workspace/gradle').GradleSession }) {
  const [file, pick] = useState(g.builds[0])
  const [wrapper, useWrapper] = useState(false)
  const [online, allowOnline] = useState(false)
  const [executable, choose] = useState('')
  return (
    <>
      <h3>Gradle</h3>
      <select value={file} onChange={(e) => pick(e.target.value)}>
        {g.builds.map((p) => (
          <option key={p}>{p}</option>
        ))}
      </select>
      <label>
        <input type="checkbox" checked={wrapper} onChange={(e) => useWrapper(e.target.checked)} />
        {tr('gradle.wrapper')}
      </label>
      {!wrapper && (
        <label>
          {tr('gradle.path')}
          <input value={executable} onChange={(e) => choose(e.target.value)} />
        </label>
      )}
      <label>
        <input type="checkbox" checked={online} onChange={(e) => allowOnline(e.target.checked)} />
        {tr('gradle.online')}
      </label>
      <div className="prefs-row">
        <button
          className="button primary"
          disabled={g.busy}
          onClick={() => void g.load({ file, wrapper, online, executable })}
        >
          {tr('gradle.import')}
        </button>
        {g.busy ? (
          <button className="button" onClick={() => g.stop()}>
            {tr('maven.stop')}
          </button>
        ) : (
          g.projects.length > 0 && (
            <button className="button" onClick={() => g.clear()}>
              {tr('gradle.clear')}
            </button>
          )
        )}
      </div>
      {g.error && <p className="error">{g.error}</p>}
      {g.modules.length > 0 && (
        <p>
          {tr('gradle.modules')} · {g.modules.map((m) => m.name).join(', ')}
        </p>
      )}
    </>
  )
}
export function LanguageTools({ wb }: { wb: Workbench }) {
  const path = wb.active?.path ?? ''
  const service = wb.native.owner(path)
  return (
    <section className="reading-tools">
      {!!wb.gradle?.builds.length && <Gradle session={wb.gradle} />}
      {service ? (
        <Settings service={service} key={service.language + '-' + service.module} />
      ) : (
        <p>{tr(wb.project.nativeId === undefined ? 'reading.onlyDesktop' : 'reading.choose')}</p>
      )}
      <h3>{tr('reading.projects')}</h3>
      {wb.registry.projects
        .filter((p) => p.markers.length)
        .map((p) => (
          <div className="setting-row" key={p.language + p.root}>
            <div>
              {p.language} · {p.manager}
              <small>{p.markers.join(' · ')}</small>
            </div>
          </div>
        ))}
    </section>
  )
}
