import { useEffect, useRef, useState } from 'react'
import {
  Box,
  ChevronRight,
  Download,
  FileCode2,
  Layers,
  Minus,
  Package,
  Play,
  Plug,
  RefreshCw,
  ShieldOff,
  Square,
  Terminal,
  Workflow,
} from 'lucide-react'
import { tr } from '../i18n'
import { mavenLabel, type Build, type MavenSession, type Module } from '../workspace/maven'
import type { Workbench } from '../workspace/workbench'
import { Branch } from './TreeBranch'
import { Tool } from './Icons'
import './java.css'

const phases = [
  'pre-clean clean post-clean',
  'validate initialize generate-sources process-sources generate-resources process-resources compile process-classes generate-test-sources process-test-sources generate-test-resources process-test-resources test-compile process-test-classes test prepare-package package pre-integration-test integration-test post-integration-test verify install deploy',
  'pre-site site post-site site-deploy',
].flatMap((group) => group.split(' '))

function Goal({
  goal,
  label,
  run,
  disabled,
}: {
  goal: string
  label: string
  run: (goal: string) => void
  disabled: boolean
}) {
  const [menu, setMenu] = useState(false)
  return (
    <div className="goal">
      <button
        role="treeitem"
        className="tree-row java-leaf"
        title={tr('maven.double', { goal })}
        disabled={disabled}
        onDoubleClick={() => run(goal)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') run(goal)
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          setMenu(true)
        }}
      >
        <Play size={12} />
        <span className="truncate">{label}</span>
      </button>
      {menu && (
        <button
          role="menuitem"
          className="run-goal"
          autoFocus
          onMouseDown={(e) => e.preventDefault()}
          onBlur={() => setMenu(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setMenu(false)
          }}
          onClick={() => {
            setMenu(false)
            run(goal)
          }}
        >
          <Play size={13} />
          {tr('maven.run')} {label}
        </button>
      )}
    </div>
  )
}

type ProjectProps = {
  wb: Workbench
  session: MavenSession
  build: Build
  module: Module
  ancestors: string[]
}
function Project({ wb, session, build, module: m, ancestors }: ProjectProps) {
  const run = (goals: string) => void session.execute({ kind: 'run', pom: m.pom, goals })
  const children = build.modules.filter(
    (c) => m.children.includes(c.pom) && !ancestors.includes(c.pom) && c !== m,
  )
  return (
    <Branch
      initial={!ancestors.length}
      title={m.name}
      detail={m.id + ' · ' + m.pom}
      icon={<Box size={15} />}
      action={<Tool label={m.pom} icon={FileCode2} size={14} onClick={() => void wb.open(m.pom)} />}
    >
      <Branch title={tr('maven.lifecycle')} icon={<Workflow size={15} />}>
        {phases.map((phase) => (
          <Goal key={phase} label={phase} goal={phase} run={run} disabled={session.busy} />
        ))}
      </Branch>
      <Branch title={tr('maven.plugins')} icon={<Plug size={15} />}>
        {m.plugins.map((p) => (
          <Branch
            title={[p.id.split(':').at(-1), p.version].join(' ')}
            detail={p.id}
            key={p.id}
            icon={<Plug size={14} />}
          >
            {p.goals.map((g) => (
              <Goal
                key={g}
                label={g}
                goal={[p.id, p.version, g].filter(Boolean).join(':')}
                run={run}
                disabled={session.busy}
              />
            ))}
          </Branch>
        ))}
      </Branch>
      <Branch
        title={tr('maven.dependencies') + ' · ' + m.dependencies.length}
        icon={<Package size={15} />}
      >
        {m.dependencies.map((d, i) => {
          const name = [d.id, d.version, d.classifier].filter(Boolean).join(':')
          return (
            <button
              className={'tree-row java-leaf' + (!d.module && !d.binary ? ' error' : '')}
              role="treeitem"
              key={i}
              style={{ paddingLeft: 17 + Math.min(d.depth, 6) * 10 }}
              title={name + ' · ' + d.scope + ' · ' + (d.module ?? d.binary ?? '')}
              onClick={() => void wb.open(d.module ?? m.pom)}
            >
              <Box size={13} />
              <span className="truncate">{name}</span>
              <small>{d.scope}</small>
            </button>
          )
        })}
      </Branch>
      {!!children.length && (
        <Branch title={tr('maven.modules')} icon={<Layers size={15} />} initial>
          {children.map((child) => (
            <Project
              key={child.pom}
              wb={wb}
              session={session}
              build={build}
              module={child}
              ancestors={[...ancestors, m.pom]}
            />
          ))}
        </Branch>
      )}
      {!!m.profiles.length && (
        <Branch title={tr('maven.profiles')} icon={<Layers size={14} />}>
          {m.profiles.map((id) => (
            <div className="maven-value" key={id}>
              {m.active.includes(id) ? '✓ ' : ''}
              {id}
            </div>
          ))}
        </Branch>
      )}
      <Branch title={tr('maven.effective')} icon={<Terminal size={14} />}>
        {Object.entries({
          Maven: build.home,
          JDK: build.jdk,
          '--release': m.release,
          '-s': build.settings,
          '-gs': build.globalSettings,
          [tr('maven.repository')]: build.repository,
        }).map(
          ([key, v]) =>
            v && (
              <div className="maven-value" key={key}>
                <strong>{key}</strong> {v}
              </div>
            ),
        )}
        {build.mirrors?.map((mirror) => (
          <div className="maven-value" key={mirror.id}>
            mirrorOf {mirror.of} → {mirror.id}
          </div>
        ))}
        {build.proxies?.map((p, i) => (
          <div className="maven-value" key={i}>
            Proxy · {p}
          </div>
        ))}
        {(['repositories', 'pluginRepositories'] as const).map((key) => (
          <div className="maven-value" key={key}>
            <strong>{key}</strong> {m[key].map((r) => [...r.original, r.id].join(' → ')).join(', ')}
          </div>
        ))}
      </Branch>
    </Branch>
  )
}

const demoPom = 'maven-lombok/pom.xml'
const demoPaths = [
  'maven-lombok/src/main/java/nimbus/LombokDemo.java',
  'maven-lombok/src/main/java/nimbus/WeatherReading.java',
  'maven-lombok/src/test/java/nimbus/WeatherReadingTest.java',
]

function Sample({ wb, session }: { wb: Workbench; session: MavenSession }) {
  if (wb.project.mode !== 'example' || !session.poms.includes(demoPom)) return null
  return (
    <section className="maven-demo">
      <strong>{tr('maven.demo')}</strong>
      {demoPaths.map(
        (path) =>
          wb.project.entries.some((e) => e.path === path) && (
            <button
              key={path}
              onClick={() => {
                if (window.innerWidth <= 960) session.setOpen(false)
                void wb.open(path)
              }}
            >
              <FileCode2 size={14} /> {path.split('/').at(-1)}
            </button>
          ),
      )}
      <small>{tr('maven.demoHelp')}</small>
      {session.trusted && session.modules.some((m) => m.pom === demoPom) && (
        <button
          className="demo-run"
          disabled={session.busy}
          onClick={() => void session.execute({ kind: 'run', pom: demoPom, goals: 'test' })}
        >
          <Play size={14} /> {tr('maven.demoTest')}
        </button>
      )}
    </section>
  )
}

function Panel({ wb, session: s }: { wb: Workbench; session: MavenSession }) {
  const [goals, setGoals] = useState('')
  const [selected, select] = useState('')
  const output = useRef<HTMLPreElement>(null)
  const choices = Array.from(
    new Set(s.projects.flatMap((p) => [p.root, ...p.modules.map((m) => m.pom)])),
  )
  const pom = choices.includes(selected) ? selected : choices[0]
  const root = s.projects.find((p) => p.root === pom || p.modules.some((m) => m.pom === pom))
  const wrapper = s.wrappers.includes(root?.root ?? s.poms[0])
  const actions = ['clean', 'build', 'test', 'package', 'install', 'clean package', 'clean install']
  const run = (v: string) => void s.execute({ kind: 'run', pom, goals: v === 'build' ? 'package' : v })
  const profiles = [...new Set(s.modules.flatMap((m) => m.profiles))]
  useEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight
  }, [s.log])
  return (
    <aside className="sidebar maven" aria-label="Maven">
      <header className="side-heading">
        <strong>Maven</strong>
        <div className="spacer" />
        {s.trusted && (
          <>
            <Tool
              icon={RefreshCw}
              label={tr('maven.reload')}
              disabled={s.busy}
              onClick={() => void s.execute({ kind: 'sync' })}
            />
            <Tool
              icon={Download}
              label={tr('maven.sources')}
              disabled={s.busy}
              onClick={() => void s.execute({ kind: 'sources' })}
            />
            <Tool icon={Square} label={tr('maven.stop')} disabled={!s.busy} onClick={() => s.stop()} />
            <Tool
              icon={ShieldOff}
              label={tr('maven.revoke')}
              disabled={s.busy}
              onClick={() => void s.trust()}
            />
          </>
        )}
        <Tool icon={Minus} label={tr('panel.hide')} onClick={() => s.setOpen(false)} />
      </header>
      {s.installation && (
        <div
          className="maven-detected"
          title={root?.home ?? (wrapper ? undefined : s.installation.path)}
        >
          {wrapper ? tr('maven.detect.wrapper') : mavenLabel(s.installation)}
        </div>
      )}
      {!s.trusted ? (
        <div className="maven-welcome scroll">
          <strong>{tr('maven.detected')}</strong>
          <div className="maven-poms scroll">
            {s.poms.map((path) => (
              <button key={path} title={path} onClick={() => void wb.open(path)}>
                <FileCode2 size={14} />
                <span className="truncate">{path}</span>
              </button>
            ))}
          </div>
          <p>{tr('maven.trustHint', { path: wb.project.name })}</p>
          <button className="trust-maven" onClick={() => void s.trust()}>
            {tr('maven.trust')}
          </button>
          <Sample wb={wb} session={s} />
        </div>
      ) : (
        <>
          {!!pom && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (goals.trim() && !s.busy) run(goals)
              }}
            >
              <select
                aria-label={tr('maven.target')}
                value={pom}
                onChange={(e) => select(e.target.value)}
              >
                {choices.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <select
                aria-label={tr('maven.actions')}
                value=""
                disabled={s.busy}
                onChange={(e) => {
                  if (e.target.value) run(e.target.value)
                }}
              >
                <option value="" disabled>
                  {tr('maven.actions')}
                </option>
                {actions.map((a) => (
                  <option key={a} value={a}>
                    {a === 'build' ? 'Build · package' : a}
                  </option>
                ))}
              </select>
              <div className="goals-input">
                <Terminal size={15} />
                <input
                  aria-label={tr('maven.execute')}
                  autoComplete="off"
                  spellCheck={false}
                  value={goals}
                  placeholder="clean install -DskipTests"
                  onChange={(e) => setGoals(e.target.value)}
                />
                <button
                  type="submit"
                  disabled={s.busy || !goals.trim()}
                  title={tr('maven.execute')}
                  aria-label={tr('maven.execute')}
                >
                  <Play size={14} />
                </button>
              </div>
            </form>
          )}
          <div className="tree scroll" role="tree" aria-label="Maven">
            <Sample wb={wb} session={s} />
            {!!profiles.length && (
              <Branch title={tr('maven.profiles')} icon={<Layers size={15} />}>
                {profiles.map((id) => (
                  <div className="maven-value" key={id}>
                    {s.modules.some((m) => m.active.includes(id)) ? '✓ ' : ''}
                    {id}
                  </div>
                ))}
              </Branch>
            )}
            {s.projects.map((build) => {
              const top = build.modules.filter(
                (m) => m.pom === build.root || !build.modules.some((p) => p.children.includes(m.pom)),
              )
              return top.length ? (
                top.map((m) => (
                  <Project key={m.pom} wb={wb} session={s} build={build} module={m} ancestors={[]} />
                ))
              ) : (
                <button
                  key={build.root}
                  className="tree-row error"
                  onClick={() => void wb.open(build.root)}
                >
                  <FileCode2 size={15} />
                  {build.root}
                </button>
              )
            })}
            {!s.projects.length &&
              s.poms.map((p) => (
                <button className="tree-row" key={p} onClick={() => void wb.open(p)}>
                  <ChevronRight size={13} />
                  {p}
                </button>
              ))}
          </div>
        </>
      )}
      {s.status !== 'idle' && (
        <div className={'maven-status ' + s.status} role="status">
          {tr(`maven.${s.status}`)}
        </div>
      )}
      {!!s.log.length && (
        <pre ref={output} className="scroll" role="log" aria-label={tr('maven.output')}>
          {s.log.join('\n')}
        </pre>
      )}
    </aside>
  )
}

export function MavenPanel({ wb }: { wb: Workbench }) {
  const s = wb.maven
  if (!s?.poms.length) return null
  return (
    <>
      {s.open && <Panel wb={wb} session={s} key={wb.project.nativeId} />}
      <nav className="rail maven-rail">
        <Tool label="Maven" active={s.open} onClick={() => s.setOpen(!s.open)}>
          <span className={'maven-icon ' + s.status}>Maven</span>
        </Tool>
      </nav>
    </>
  )
}
