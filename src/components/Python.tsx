import { useEffect, useRef, useState } from 'react'
import { BookOpen, FileCode2, Package, Square, X } from 'lucide-react'
import { declaredDependencies } from '../language/pythonConfig'
import { tr } from '../i18n'
import type { Workbench } from '../workspace/workbench'
import type { PythonSession } from '../workspace/python'
import { Branch } from './TreeBranch'
import { Toggle } from './ToolControls'
import { Tool } from './Icons'
import { Modal } from './Dialogs'

export function PythonSettings({ wb, py }: { wb: Workbench; py: PythonSession }) {
  const [custom, setCustom] = useState<string>()
  const { settings: s, runtime, projectVenv: venv } = py
  const interpreter = custom ?? py.selected
  const locked = py.busy || py.status === 'running'
  useEffect(() => {
    void py.discover()
  }, [py])
  const selectInterpreter = async (path: string, create = false) => {
    if (await py.manage(create ? 'create' : 'activate', path.trim())) setCustom(undefined)
  }
  const unavailable = locked || !interpreter.trim() || (py.missing && interpreter === py.selected)
  const projectPython = venv?.interpreter
  const hasPip = runtime?.packages.some(([name]) => name.toLowerCase() === 'pip')
  return (
    <>
      <h3>
        {tr('py.settings')}
        {py.module && ' · ' + py.module}
      </h3>
      <p>{wb.project.name} · BasedPyright · Ruff</p>
      <label className="setting-row">
        {tr('settings.indent')}
        <select
          aria-label={tr('settings.indent')}
          value={s.indent}
          onChange={(e) => py.configure({ indent: Number(e.target.value) })}
        >
          {[2, 4, 8].map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
      </label>
      <div className="setting-row">
        {tr('py.format')}
        <Toggle
          label={tr('py.format')}
          checked={s.format}
          toggle={() => py.configure({ format: !s.format })}
        />
      </div>
      <h4>{tr('py.interpreter')}</h4>
      {py.native ? (
        <div className="python-settings">
          <select
            aria-label={tr('py.discovered')}
            disabled={locked}
            value={py.candidates.some((c) => c.path === interpreter) ? interpreter : ''}
            onChange={(e) => setCustom(e.target.value)}
          >
            <option value="" disabled>
              {tr('py.discovered')}
            </option>
            {py.candidates.map(({ path, kind, version }) => (
              <option key={path} value={path} title={path}>
                {projectPython === path
                  ? tr('py.venv')
                  : kind === 'venv'
                    ? 'venv'
                    : kind === 'conda'
                      ? 'Conda'
                      : 'Python'}{' '}
                {version}
                {projectPython !== path && ' · ' + path}
              </option>
            ))}
          </select>
          <input
            aria-label={tr('py.path')}
            disabled={locked}
            title={tr('py.pathOrFolder')}
            placeholder={tr('py.pathOrFolder')}
            value={interpreter}
            onChange={(e) => setCustom(e.target.value)}
          />
          <div className="prefs-row">
            {runtime?.interpreter === interpreter ? (
              <button disabled={locked} onClick={() => void py.manage('refresh')}>
                {tr('py.refresh')}
              </button>
            ) : (
              <button
                className={venv?.exists ? 'primary' : undefined}
                disabled={unavailable}
                onClick={() => void selectInterpreter(interpreter)}
              >
                {tr('py.activate')}
              </button>
            )}
            {runtime && (
              <button disabled={locked} onClick={() => void py.deactivate()}>
                {tr('py.disconnect')}
              </button>
            )}
            <button disabled={locked} onClick={() => void py.discover()}>
              {tr('py.scan')}
            </button>
          </div>
          {py.missing && (
            <div className="prefs-row">
              <span className="error">{tr('py.missing')}</span>
              <button
                disabled={locked}
                onClick={() => {
                  py.forget()
                  setCustom(undefined)
                }}
              >
                {tr('py.forget')}
              </button>
            </div>
          )}
          {py.operation && (
            <div className="prefs-row">
              <small>
                {tr(
                  py.operation === 'install' || py.operation === 'bootstrapPip'
                    ? 'py.installing'
                    : py.operation === 'create'
                      ? 'py.creating'
                      : 'libraries.loading',
                )}
              </small>
              <button onClick={() => py.stop()}>{tr('maven.stop')}</button>
            </div>
          )}
          {py.error && (
            <span className="error" role="alert">
              {py.error}
            </span>
          )}
          {runtime ? (
            <span role="status">
              {py.label} · {runtime.interpreter}
            </span>
          ) : (
            <small>{tr('py.local')}</small>
          )}
          {venv && (
            <section className="python-venv">
              <strong title={venv.path}>{tr('py.venv')}</strong>
              {!venv.exists && <small>{venv.path}</small>}
              {!venv.exists ? (
                <>
                  <small>{tr('py.newVenv')}</small>
                  <div className="prefs-row">
                    <button
                      className="primary"
                      disabled={unavailable}
                      onClick={() => void selectInterpreter(interpreter, true)}
                    >
                      {tr('py.create')}
                    </button>
                  </div>
                </>
              ) : !projectPython ? (
                <span className="error">{tr('py.invalidVenv')}</span>
              ) : py.usingProjectVenv ? (
                <>
                  <span>{tr('py.venvActive')}</span>
                  {venv.linked && <small>{tr('py.linked')}</small>}
                  {!venv.linked && !hasPip && (
                    <div className="prefs-row">
                      <small>{tr('py.noPip')}</small>
                      <button disabled={locked} onClick={() => void py.manage('bootstrapPip')}>
                        {tr('py.bootstrapPip')}
                      </button>
                    </div>
                  )}
                  {!venv.linked &&
                    hasPip &&
                    py.manifests.some((e) => e.path === py.prefix + 'requirements.txt') && (
                      <div className="prefs-row">
                        <button disabled={locked} onClick={() => void py.manage('install')}>
                          {tr('py.install')}
                        </button>
                      </div>
                    )}
                </>
              ) : interpreter === projectPython ? (
                <small>{tr('py.venvFound')}</small>
              ) : (
                <div className="prefs-row">
                  <button disabled={locked} onClick={() => void selectInterpreter(projectPython)}>
                    {tr('py.useVenv')}
                  </button>
                </div>
              )}
            </section>
          )}
          {runtime && (
            <details>
              <summary>
                {tr('py.packages')} ({runtime.packages.length})
              </summary>
              {runtime.packages.map(([name, version]) => (
                <div key={name + version}>
                  {name} · {version}
                </div>
              ))}
            </details>
          )}
          <h4>{tr('go.ui.config')}</h4>
          <label>
            {tr('go.ui.args')}
            <input value={s.args} onChange={(e) => py.configure({ args: e.target.value })} />
          </label>
          <label>
            {tr('go.ui.cwd')}
            <input
              value={s.cwd}
              placeholder={tr('py.relative')}
              onChange={(e) => py.configure({ cwd: e.target.value })}
            />
          </label>
          <label>
            {tr('py.env')}
            <textarea
              rows={3}
              value={py.env}
              placeholder="NAME=value"
              onChange={(e) => {
                py.env = e.target.value
                wb.notify()
              }}
            />
          </label>
        </div>
      ) : (
        <p>{tr('py.web')}</p>
      )}
      {!!py.manifests.length && (
        <>
          <h4>{tr('py.files')}</h4>
          {py.manifests.map((e) => (
            <div key={e.path}>
              {e.path}
              {declaredDependencies(e.path, wb.documents.get(e.path) ?? '')
                .slice(0, 100)
                .map((dep, i) => (
                  <div key={i}>
                    <small>{dep}</small>
                  </div>
                ))}
            </div>
          ))}
        </>
      )}
    </>
  )
}

function PythonEntries({ path, py, wb }: { path: string; py: PythonSession; wb: Workbench }) {
  const [entries, set] = useState<Awaited<ReturnType<PythonSession['children']>>>()
  const [error, fail] = useState('')
  useEffect(() => {
    let live = true
    set(undefined)
    fail('')
    py.children(path).then(
      (v) => {
        if (live) set(v)
      },
      (e) => {
        if (live) fail(String(e))
      },
    )
    return () => {
      live = false
    }
  }, [path, py, py.runtime])
  if (error) return <div className="side-note error">{error}</div>
  if (!entries?.length)
    return <div className="side-note">{tr(entries ? 'libraries.empty' : 'libraries.loading')}</div>
  return entries.map((e) =>
    e.folder ? (
      <Branch key={e.path} title={e.name} icon={<Package size={14} />}>
        <PythonEntries wb={wb} path={e.path} py={py} />
      </Branch>
    ) : (
      <button
        className="tree-row java-leaf"
        role="treeitem"
        key={e.path}
        onClick={() => void wb.open(py.path('py:/runtime/' + e.path))}
      >
        <FileCode2 size={14} />
        <span className="truncate">{e.name}</span>
      </button>
    ),
  )
}
export function PythonLibraries({ wb, py }: { wb: Workbench; py: PythonSession }) {
  return py.runtime?.roots.map((root, i) => (
    <Branch
      key={root}
      detail={root}
      title={py.label + ' · ' + (i ? 'site-packages' : 'stdlib')}
      icon={<BookOpen size={14} />}
    >
      <PythonEntries wb={wb} path={String(i)} py={py} />
    </Branch>
  ))
}

export function PythonOutput({ wb, py }: { wb: Workbench; py: PythonSession }) {
  const output = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight
  }, [py.log])
  return (
    <section className="results">
      <div className="results-heading">
        <strong>{py.label}</strong>
        <span role="status">
          {py.status !== 'idle' && tr(`maven.${py.status}`)}{' '}
          {py.code != null && tr('go.ui.exit', { code: py.code })}
        </span>
        <div className="spacer" />
        {py.status === 'running' && (
          <Tool icon={Square} label={tr('maven.stop')} onClick={() => py.stop()} />
        )}
        <Tool icon={X} label={tr('panel.close')} onClick={() => wb.showResults(null)} />
      </div>
      <div className="scroll python-log" role="log" ref={output}>
        {py.log.map((line, i) => {
          const jump = py.frame(line)
          return jump ? (
            <button key={i} onClick={() => void jump().catch((e) => wb.alert(e))}>
              {line}
            </button>
          ) : (
            <div key={i}>{line || ' '}</div>
          )
        })}
      </div>
    </section>
  )
}

export function PythonRename({ wb, pos, close }: { wb: Workbench; pos: number; close: () => void }) {
  const state = wb.editor?.state,
    word = state?.wordAt(pos)
  const [name, set] = useState(state && word ? state.sliceDoc(word.from, word.to) : '')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  return (
    <Modal title={tr('py.rename')} close={close}>
      <form
        className="python-settings"
        onSubmit={(e) => {
          e.preventDefault()
          wait(true)
          void wb.rename(pos, name).then(close, (e) => {
            fail(String(e))
            wait(false)
          })
        }}
      >
        <input
          aria-label={tr('py.name')}
          autoFocus
          onFocus={(e) => e.target.select()}
          value={name}
          onChange={(e) => set(e.target.value)}
        />
        {error && (
          <span role="alert" className="error">
            {error}
          </span>
        )}
        <button disabled={busy || !name} className="primary">
          {tr('py.rename')}
        </button>
      </form>
    </Modal>
  )
}
