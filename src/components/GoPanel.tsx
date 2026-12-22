import { useState } from 'react'
import {
  Box,
  Braces,
  ClipboardCheck,
  Download,
  FileCode2,
  Hammer,
  History,
  Layers,
  Minus,
  Play,
  RefreshCw,
  RotateCw,
  Settings2,
  ShieldOff,
  Sparkles,
  Square,
  Terminal,
} from 'lucide-react'
import { tr } from '../i18n'
import type { GoAction, GoSession } from '../workspace/go'
import { activeGoModule, goCommand, goLabel, type GoTarget } from '../workspace/goActions'
import type { Workbench } from '../workspace/workbench'
import { Tool } from './Icons'
import { Goal, TaskOutput } from './ToolControls'
import { Branch } from './TreeBranch'
import './go.css'

type Props = { wb: Workbench; session: GoSession; settings: (run?: boolean) => void }

function Welcome({ wb, session: s }: Props) {
  const paths = [...s.works, ...s.dirs.map((dir) => (dir ? dir + '/go.mod' : 'go.mod'))]
  return (
    <div className="maven-welcome scroll">
      <strong>{tr('go.ui.detected')}</strong>
      <div className="maven-poms scroll">
        {paths.map((path) => (
          <button key={path} title={path} onClick={() => void wb.open(path)}>
            <FileCode2 size={14} />
            <span className="truncate">{path}</span>
          </button>
        ))}
      </div>
      <p>{tr('go.ui.trustHint', { name: wb.project.name })}</p>
      <button className="trust-maven" disabled={s.busy || s.trustPending} onClick={() => void s.trust()}>
        {tr('go.ui.trust')}
      </button>
    </div>
  )
}

type Previous = GoSession['history'][number]
function rerun(s: GoSession, previous: Previous) {
  if (!s.busy) void s.execute(previous.action, previous.path, previous.args)
}

function Tasks({ wb, session: s, settings }: Props) {
  const [args, setArgs] = useState('')
  const [choice, setChoice] = useState<{ active?: string; module: string; pkg?: string }>()
  const active = wb.active?.path
  // Follow the current editor until a different module or package is explicitly selected.
  const selected = choice?.active === active ? choice : undefined
  const module = s.modules.find((m) => m.dir === selected?.module) ?? activeGoModule(wb, s)
  if (!module)
    return (
      <div className="tree scroll">
        {!s.busy && (
          <>
            <div className="side-note">
              {tr(s.sdk && !s.sdk.sdks.length ? 'go.ui.noSdk' : 'go.ui.empty')}
            </div>
            <button className="tree-row go-install" onClick={() => settings()}>
              <Download size={14} />
              {tr('go.ui.downloadSdk')}
            </button>
          </>
        )}
      </div>
    )
  const activePackage = active ? s.pkg(active) : undefined
  const pkg =
    module.packages.find((p) => p.dir === selected?.pkg) ??
    module.packages.find((p) => p.dir === activePackage?.dir) ??
    module.packages.find((p) => p.main) ??
    module.packages[0]
  const file =
    active?.endsWith('.go') && !wb.isReadOnly(active) && activePackage === pkg ? active : undefined
  const target: GoTarget = { module, pkg, file }
  const work = module.work

  function task(action: GoAction, label?: string) {
    const command = goCommand(s, action, target)
    const name = label ?? command.label
    const scope = action === 'syncWork' ? work : command.path || '.'
    return (
      <Goal
        goal={name + ' · ' + scope}
        label={name}
        hint={command.hint}
        run={command.run}
        disabled={command.disabled}
      />
    )
  }

  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const command = args.trim().replace(/^go\s+/, '')
          if (command && !s.busy) void s.execute('custom', module.dir, command)
        }}
      >
        <select
          aria-label={tr('go.ui.module')}
          title={module.path + ' · ' + (module.dir || '.')}
          value={module.dir}
          onChange={(e) => setChoice({ active, module: e.target.value })}
        >
          {s.modules.map((m) => (
            <option key={m.dir} value={m.dir}>
              {m.path || m.dir || wb.project.name}
              {m.dir && m.dir !== m.path && ' · ' + m.dir}
            </option>
          ))}
        </select>
        <select
          aria-label={tr('go.ui.package')}
          value={pkg?.dir ?? ''}
          title={pkg?.import}
          disabled={!pkg}
          onChange={(e) => setChoice({ active, module: module.dir, pkg: e.target.value })}
        >
          {!pkg && <option value="">{tr('go.ui.noPackage')}</option>}
          {module.packages.map((p) => (
            <option key={p.dir} value={p.dir}>
              {p.main && '▶ '}
              {p.dir || module.path || wb.project.name} · {p.name}
            </option>
          ))}
        </select>
        <div className="goals-input">
          <Terminal size={15} />
          <span>go</span>
          <input
            aria-label={tr('go.ui.custom')}
            placeholder={tr('go.ui.custom')}
            autoComplete="off"
            spellCheck={false}
            value={args}
            onChange={(e) => setArgs(e.target.value)}
          />
          <button
            type="submit"
            disabled={s.busy || !args.trim()}
            title={tr('go.ui.custom')}
            aria-label={tr('go.ui.custom')}
          >
            <Play size={14} />
          </button>
        </div>
      </form>
      <div className="tree scroll" role="tree" aria-label="Go">
        {s.sdk &&
          (['gopls', 'goimports'] as const).map(
            (tool) =>
              !s.sdk?.[tool] && (
                <button
                  key={tool}
                  className="tree-row go-install"
                  disabled={s.busy}
                  onClick={() => void s.install(tool).catch((e) => wb.alert(e))}
                >
                  <Download size={14} />
                  {tr('go.ui.install', { tool })}
                </button>
              ),
          )}
        {module.hasMod && (
          <Branch title={tr('go.ui.modules')} icon={<Box size={15} />} initial>
            {task('reload')}
            {task('download')}
            {task('tidy')}
            {task('verify')}
            {task('vendor')}
          </Branch>
        )}
        {work && (
          <Branch title={tr('go.ui.workspace')} detail={work} icon={<Layers size={15} />}>
            {task('reload', tr('go.ui.reloadWork'))}
            {task('syncWork')}
            <div className="maven-value">{work}</div>
            {module.workUses.map((path) => (
              <div className="maven-value" key={path}>
                use {path}
              </div>
            ))}
            {module.workReplacements.map((line) => (
              <div className="maven-value" key={line}>
                replace {line}
              </div>
            ))}
          </Branch>
        )}
        <Branch title={tr('go.ui.format')} icon={<Braces size={15} />}>
          {task('fmtFile')}
          {task('fmtPackage')}
          {task('fmtModule')}
          {task('imports')}
        </Branch>
        <Branch title={tr('go.ui.inspect')} icon={<ClipboardCheck size={15} />}>
          {task('vetPackage')}
          {task('vetModule')}
        </Branch>
        <Branch
          title={tr('go.ui.buildRun')}
          icon={<Hammer size={15} />}
          initial
          action={
            <Tool icon={Settings2} label={tr('go.ui.config')} size={14} onClick={() => settings(true)} />
          }
        >
          {task('build')}
          {task('run')}
        </Branch>
        <Branch title={tr('go.ui.generate')} icon={<Sparkles size={15} />}>
          {task('generateFile')}
          {task('generatePackage')}
          {task('generateModule')}
        </Branch>
        <Branch title={tr('go.ui.environment')} detail={module.env.GOROOT} icon={<Terminal size={15} />}>
          {module.version && (
            <div className="maven-value">
              {module.version} · {module.env.GOROOT}
            </div>
          )}
          {task('version')}
          {task('env')}
        </Branch>
        {!!s.history.length && (
          <Branch title={tr('go.ui.history')} icon={<History size={15} />}>
            {s.history.map((entry, index) => {
              const label = goLabel(entry.action) + ' · ' + (entry.path || '.')
              return (
                <Goal
                  key={index}
                  label={label}
                  goal={label}
                  disabled={s.busy}
                  run={() => rerun(s, entry)}
                />
              )
            })}
          </Branch>
        )}
      </div>
    </>
  )
}

export function GoPanel(props: Props) {
  const { session: s, settings } = props
  const last = s.history[0]
  return (
    <aside className="sidebar tool-window go" aria-label="Go">
      <header className="side-heading">
        <strong>Go</strong>
        <div className="spacer" />
        {s.trusted && (
          <>
            <Tool
              icon={RefreshCw}
              label={tr('go.ui.reload')}
              disabled={s.busy}
              onClick={() => void s.execute('reload', '')}
            />
            <Tool
              icon={RotateCw}
              label={tr('go.ui.rerun')}
              disabled={s.busy || !last}
              onClick={() => rerun(s, last)}
            />
            <Tool icon={Square} label={tr('maven.stop')} disabled={!s.busy} onClick={() => s.stop()} />
            <Tool
              icon={ShieldOff}
              label={tr('maven.revoke')}
              disabled={s.busy || s.trustPending}
              onClick={() => void s.trust()}
            />
          </>
        )}
        <Tool icon={Settings2} label={tr('go.ui.settings')} onClick={() => settings()} />
        <Tool icon={Minus} label={tr('panel.hide')} onClick={() => s.setOpen(false)} />
      </header>
      {s.trusted ? <Tasks {...props} /> : <Welcome {...props} />}
      {s.trusted && !!s.problems.length && (
        <div className="go-problems scroll">
          {s.problems.map((p, index) => (
            <button
              key={index}
              title={p.message}
              className="tree-row error"
              onClick={() => void s.goTo(p).catch((e) => props.wb.alert(e))}
            >
              <FileCode2 size={14} />
              <span className="truncate">
                {p.path}:{p.line}:{p.column} · {p.message}
              </span>
            </button>
          ))}
        </div>
      )}
      <TaskOutput status={s.status} log={s.log} code={s.code} label={tr('go.ui.output')} />
    </aside>
  )
}
