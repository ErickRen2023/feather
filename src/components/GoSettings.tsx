import { useEffect, useState } from 'react'
import { Download, RefreshCw, Square } from 'lucide-react'
import { tr } from '../i18n'
import type { Config, GoSession } from '../workspace/go'
import { activeGoModule } from '../workspace/goActions'
import type { Workbench } from '../workspace/workbench'
import { Tool } from './Icons'
import { Toggle } from './ToolControls'
import './go.css'

const environment = [
  'GOPROXY',
  'GOPRIVATE',
  'GONOPROXY',
  'GOSUMDB',
  'GONOSUMDB',
  'GOPATH',
  'GOMODCACHE',
  'GOTOOLCHAIN',
  'GOWORK',
]

function ProjectSettings({ wb, s, run }: { wb: Workbench; s: GoSession; run: boolean }) {
  const [draft, edit] = useState<Config>()
  const [manual, setManual] = useState(false)
  const [version, setVersion] = useState('')
  const [pending, setPending] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const cfg = draft ?? s.config
  const module = activeGoModule(wb, s)
  const effective = module?.env ?? s.sdk?.env
  const sdks = s.sdk?.sdks ?? []
  const custom = manual || (!!cfg.sdk && !sdks.some((sdk) => sdk.home === cfg.sdk))
  const busy = pending || s.busy

  useEffect(() => {
    if (!s.sdk) void s.refreshSdk()
  }, [s])

  function change(patch: Partial<Config>) {
    edit({ ...cfg, ...patch })
    setSaved(false)
  }

  async function perform(task: () => Promise<void>) {
    setPending(true)
    setSaved(false)
    setError('')
    try {
      await task()
    } catch (e) {
      setError(String(e))
    } finally {
      setPending(false)
    }
  }

  async function apply() {
    const previous = s.config
    await s.configure(cfg)
    if (s.config !== previous) {
      // Keep edits made while the project model was refreshing.
      edit((latest) => (latest === cfg ? undefined : latest))
      setSaved(true)
    }
  }

  function toggle(key: 'formatOnSave' | 'importsOnSave' | 'autoDownload', title: string, hint?: string) {
    return (
      <div className="setting-row">
        <div>
          {title}
          {hint && <small>{hint}</small>}
        </div>
        <Toggle label={title} checked={cfg[key]} toggle={() => change({ [key]: !cfg[key] })} />
      </div>
    )
  }

  function envField(name: string, options?: string[]) {
    const inherited = effective?.[name] ?? ''
    const props = {
      'aria-label': name,
      value: cfg.env[name] ?? '',
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const env = { ...cfg.env }
        if (e.target.value) env[name] = e.target.value
        else delete env[name]
        change({ env })
      },
    }
    return (
      <label className="setting-row" key={name}>
        {name}
        {options?.length ? (
          <select {...props}>
            <option value="">
              {tr('go.ui.automatic')}
              {inherited && ' · ' + inherited}
            </option>
            {Array.from(new Set([...options, props.value].filter(Boolean))).map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        ) : (
          <input {...props} autoComplete="off" spellCheck={false} placeholder={inherited} />
        )}
      </label>
    )
  }

  const runSettings = (
    <>
      <h4>{tr('go.ui.config')}</h4>
      <p>{tr('go.ui.runHint')}</p>
      {(['cwd', 'toolArgs', 'args', 'output'] as const).map((key) => {
        const label = tr(key === 'output' ? 'go.ui.outputPath' : `go.ui.${key}`)
        return (
          <label className="setting-row" key={key}>
            {label}
            <input
              aria-label={label}
              spellCheck={false}
              autoComplete="off"
              value={cfg.run[key]}
              onChange={(e) => change({ run: { ...cfg.run, [key]: e.target.value } })}
            />
          </label>
        )
      })}
      <label className="setting-row">
        {tr('go.ui.runEnv')}
        <textarea
          aria-label={tr('go.ui.runEnv')}
          spellCheck={false}
          autoComplete="off"
          rows={3}
          value={cfg.run.env}
          placeholder={tr('go.ui.runEnvHint')}
          onChange={(e) => change({ run: { ...cfg.run, env: e.target.value } })}
        />
      </label>
    </>
  )

  return (
    <section className="go-settings" aria-label={tr('go.ui.settings')}>
      <div className="go-settings-bar prefs-row">
        <h3>{tr('go.ui.settings')}</h3>
        <div className="spacer" />
        {busy && s.busy && <Tool icon={Square} label={tr('maven.stop')} onClick={() => s.stop()} />}
        {!draft && saved && <small role="status">{tr('maven.saved')}</small>}
        <button className="prefs-link" disabled={busy || !draft} onClick={() => void perform(apply)}>
          {tr('go.ui.apply')}
        </button>
      </div>
      <p>{tr('go.ui.project', { name: wb.project.name })}</p>
      {(error || (saved && s.status === 'failed')) && <p role="alert">{error || s.log.at(-1)}</p>}
      {busy && <p role="status">{s.log.at(-1) || tr('maven.running')}</p>}
      {run && runSettings}
      <div className="setting-row">
        <label htmlFor="go-sdk">Go SDK</label>
        <div className="prefs-row">
          <select
            id="go-sdk"
            value={custom ? 'custom' : cfg.sdk}
            title={cfg.sdk || s.sdk?.env.GOROOT}
            onChange={(e) => {
              const next = e.target.value
              setManual(next === 'custom')
              if (next !== 'custom') change({ sdk: next })
            }}
          >
            <option value="">
              {tr('go.ui.automatic')}
              {s.sdk?.env.GOVERSION && ' · ' + s.sdk.env.GOVERSION}
            </option>
            {sdks.map((sdk) => (
              <option key={sdk.home} value={sdk.home}>
                {sdk.version} · {sdk.home}
              </option>
            ))}
            <option value="custom">{tr('go.ui.sdkPath')}</option>
          </select>
          <Tool
            icon={RefreshCw}
            label={tr('maven.scan')}
            disabled={busy}
            onClick={() => void perform(() => s.refreshSdk())}
          />
        </div>
      </div>
      {custom && (
        <label className="setting-row">
          {tr('go.ui.sdkPath')}
          <input
            aria-label={tr('go.ui.sdkPath')}
            placeholder={tr('go.ui.sdkHint')}
            value={cfg.sdk}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => change({ sdk: e.target.value })}
          />
        </label>
      )}
      {s.sdk && !sdks.length && <p>{tr('go.ui.noSdk')}</p>}
      {s.modules.map((m) => (
        <div className="setting-row" key={m.dir}>
          <div>
            {tr('go.ui.toolchain')}
            <small>{m.path || m.dir || wb.project.name}</small>
          </div>
          <div className="go-effective">
            {m.version || tr('go.ui.missing')}
            <small>{m.env.GOROOT}</small>
            {(m.goVersion || m.toolchain) && (
              <small>
                {[m.goVersion && 'go ' + m.goVersion, m.toolchain && 'toolchain ' + m.toolchain]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            )}
          </div>
        </div>
      ))}
      <div className="setting-row">
        <label htmlFor="go-sdk-version">{tr('go.ui.sdkVersion')}</label>
        <div className="prefs-row">
          <input
            id="go-sdk-version"
            autoComplete="off"
            placeholder={tr('go.ui.latest')}
            value={version}
            onChange={(e) => setVersion(e.target.value)}
          />
          <button
            className="prefs-link"
            disabled={busy}
            onClick={() => void perform(() => s.install('sdk', version.trim()))}
          >
            <Download size={14} /> {tr('go.ui.downloadSdk')}
          </button>
        </div>
      </div>
      {(['gopls', 'goimports'] as const).map((tool) => (
        <div key={tool} className="setting-row">
          {tool}
          {s.sdk?.[tool] ? (
            <span className="truncate" title={s.sdk[tool]}>
              {s.sdk[tool]}
            </span>
          ) : (
            <button
              className="prefs-link"
              disabled={busy}
              onClick={() => void perform(() => s.install(tool))}
            >
              <Download size={14} /> {tr('go.ui.install', { tool })}
            </button>
          )}
        </div>
      ))}
      <h4>{tr('go.ui.modules')}</h4>
      {toggle('autoDownload', tr('go.ui.autoDownload'))}
      <h4>{tr('go.ui.actions')}</h4>
      {toggle('formatOnSave', tr('go.ui.onSave'))}
      {toggle('importsOnSave', tr('go.ui.importsOnSave'), tr('go.ui.importsHint'))}
      <h4>{tr('go.ui.environment')}</h4>
      <p>{tr('go.ui.envHint')}</p>
      {environment.map((name) => envField(name))}
      <h4>{tr('go.ui.buildTags')}</h4>
      {envField('GOOS', s.sdk?.targets.map((pair) => pair.split('/')[0]).sort())}
      {envField('GOARCH', s.sdk?.targets.map((pair) => pair.split('/')[1]).sort())}
      {envField('CGO_ENABLED', ['0', '1'])}
      <label className="setting-row">
        {tr('go.ui.buildTags')}
        <input
          aria-label={tr('go.ui.buildTags')}
          spellCheck={false}
          placeholder={tr('go.ui.tagsHint')}
          value={cfg.tags}
          onChange={(e) => change({ tags: e.target.value })}
        />
      </label>
      {!run && runSettings}
    </section>
  )
}

export function GoSettings({ wb, run }: { wb: Workbench; run: boolean }) {
  return wb.go ? (
    <ProjectSettings wb={wb} s={wb.go} run={run} />
  ) : (
    <>
      <h3>{tr('go.ui.settings')}</h3>
      <p>{tr('go.ui.web')}</p>
    </>
  )
}
