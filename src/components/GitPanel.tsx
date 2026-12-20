import { tr } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import {
  GitBranch,
  GitCommitHorizontal,
  History,
  RefreshCw,
  Check,
  Plus,
  Minus,
  FolderOpen,
  AlertTriangle,
  FileDiff,
  Settings,
  ChevronLeft,
  PanelLeft,
  ChevronDown,
} from 'lucide-react'
import type { Workbench } from '../workspace/workbench'
import { desktop } from '../workspace/storage'
import {
  type BranchAction,
  type AutoMode,
  changeLabel,
  type DiffMode,
  type GitRequest,
  type Diff,
  type Commit,
  staged,
  working,
} from '../workspace/git'
import { Comparison, ConflictEditor } from './GitCompare'
import { FileIcon, Tool } from './Icons'
import { Modal } from './Dialogs'
import './git.css'

type Props = { wb: Workbench; close: () => void; choose: () => void }
export default function GitPanel({ wb, close, choose }: Props) {
  const labels = {
    working: [tr('git.index'), tr('git.workingTree')],
    staged: ['HEAD', tr('git.index')],
    all: ['HEAD', tr('git.workingTree')],
    revision: [tr('git.parent'), tr('git.selected')],
  }
  const git = wb.git
  const status = git.status
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [path, setPath] = useState(wb.active?.path ?? '')
  const [checked, setChecked] = useState<string[]>([])
  const [mode, setMode] = useState<DiffMode>('all')
  const [diff, setDiff] = useState<Diff>()
  const [diffError, setDiffError] = useState('')
  const [message, setMessage] = useState(git.draft)
  const [amend, setAmend] = useState(false)
  const [indexOnly, setIndexOnly] = useState(false)
  const [log, setLog] = useState<Commit[]>()
  const [revision, setRevision] = useState<Commit>()
  const [files, setFiles] = useState<string[]>([])
  const [question, ask] = useState<{ message: string; accept: () => void }>()
  const [options, showOptions] = useState(false)
  const [branches, setBranches] = useState<string[]>()
  const [other, setOther] = useState('')
  const [hideList, setHideList] = useState(window.innerWidth < 1040)
  useEffect(() => {
    const narrow = window.matchMedia('(max-width:1039px)')
    const resize = () => setHideList(narrow.matches)
    narrow.addEventListener('change', resize)
    return () => narrow.removeEventListener('change', resize)
  }, [])
  const [newBranch, setNewBranch] = useState('')
  const dirty = useRef(false)
  const mounted = useRef(true)
  const changes = status?.changes ?? []
  const conflicts = changes.filter((c) => c.conflict)
  const file = changes.find((c) => c.path === path)
  const stagedFiles = changes.filter(staged)
  const canSelect = changes.filter((c) => !c.conflict)
  const isConflict = !log && !!file?.conflict
  const names = indexOnly ? stagedFiles.map((c) => c.path) : checked
  const merge = status?.operation === 'merge'
  const locked = !!status?.operation && !merge
  const canCommit =
    !!message.trim() &&
    (names.length > 0 || amend || merge) &&
    !conflicts.length &&
    !busy &&
    !locked &&
    !log
  function guard(next: () => void) {
    if (busy) return
    if (!dirty.current) return next()
    ask({
      message: tr('merge.discard'),
      accept: () => {
        dirty.current = git.dirty = false
        next()
      },
    })
  }
  function leave() {
    if (question) {
      ask(undefined)
      return
    }
    guard(close)
  }
  git.dismiss = leave
  function select(next: string, nextMode: DiffMode = 'all') {
    if (next === path && nextMode === mode) return
    setPath(next)
    setMode(nextMode)
    setDiff(undefined)
    setDiffError('')
  }
  function reset() {
    const repo = git.status
    if (!repo) return
    const items = repo.changes
    const selected = items.find((c) => c.conflict) ?? items.find((c) => c.path === path) ?? items[0]
    const stagedOnly = repo.operation === 'merge' || items.some(staged)
    setIndexOnly(stagedOnly)
    setChecked(items.filter((c) => !c.conflict && (stagedOnly ? staged(c) : true)).map((c) => c.path))
    setPath(selected?.path ?? '')
    setMode(
      selected?.conflict ? 'conflict' : selected && stagedOnly && staged(selected) ? 'staged' : 'all',
    )
    setBranches(undefined)
    setLog(undefined)
    setRevision(undefined)
    setFiles([])
    if (repo.operation) setAmend(false)
    setReady(true)
  }
  async function execute(task: () => Promise<void>) {
    if (git.busy) return
    git.busy = true
    setBusy(true)
    setError('')
    git.message = ''
    try {
      await task()
    } catch (e) {
      setError(String(e))
    } finally {
      git.busy = false
      setBusy(false)
      wb.notify()
    }
  }
  async function reload() {
    await git.refresh()
    if (mounted.current) reset()
  }
  useEffect(() => {
    mounted.current = true
    if (git.available)
      void execute(async () => {
        await wb.flushAutoSave()
        await git.flush()
        git.manual = true
        await reload()
      })
    return () => {
      mounted.current = false
      git.manual = false
      git.dismiss = undefined
      git.dirty = false
    }
  }, [git])
  useEffect(() => {
    setDiff(undefined)
    setDiffError('')
    if (!path || !ready || !status?.initialized) return
    let live = true
    const selectedMode = isConflict ? 'conflict' : mode
    git
      .request<Diff>({ kind: 'diff', path, mode: selectedMode, revision: revision?.hash })
      .then((data) => {
        if (live) setDiff(data)
      })
      .catch((e) => {
        if (live) setDiffError(String(e))
      })
    return () => {
      live = false
    }
  }, [git, isConflict, mode, path, ready, status, revision])
  async function apply(request: GitRequest) {
    await execute(async () => {
      if (request.kind === 'commit' || request.kind === 'stage' || request.kind === 'resolve') {
        const paths = request.kind === 'resolve' ? [request.path] : request.paths
        if (wb.tabs.some((b) => paths.includes(b.path) && wb.needsSave(b)))
          throw Error(tr('git.unsaved'))
      }
      if (request.kind === 'branch' && wb.tabs.some((b) => wb.needsSave(b)))
        throw Error(tr('git.saveFirst'))
      const result = await git.request<string>(request)
      if (request.kind === 'branch') {
        setNewBranch('')
        setAmend(false)
        if (request.action !== 'create') await wb.refresh(true)
        git.message =
          request.action === 'merge'
            ? result === 'conflict'
              ? ''
              : tr('git.merged', { name: request.name })
            : tr('git.switched', { name: request.name })
      }
      if (request.kind === 'resolve') {
        dirty.current = git.dirty = false
        await wb.resolved(request.path, request.result)
        git.message = tr('git.resolved') + ' ' + request.path
      }
      if (request.kind === 'commit') {
        git.message = tr(request.amend ? 'git.amended' : 'git.committed', { hash: result.slice(0, 8) })
        setMessage('')
        git.draft = ''
        setAmend(false)
      }
      await reload()
    })
  }
  function changeBranch(action: BranchAction) {
    if (!status) return
    const name = action === 'create' ? newBranch.trim() : other
    const request: GitRequest = {
      kind: 'branch',
      action,
      name,
      head: status.head,
      current: status.branch,
    }
    if (action === 'merge') {
      ask({
        message: tr('git.confirmMerge', { name, branch: status.branch }),
        accept: () => void apply(request),
      })
    } else void apply(request)
  }
  async function showBranches() {
    const refs = await git.request<string[]>({ kind: 'branches' })
    const choices = refs.filter((name) => name !== status?.branch)
    setOther(choices[0] ?? '')
    setBranches(choices)
    showOptions(false)
  }
  function commit() {
    if (!canCommit || !status) return
    const request: GitRequest = {
      kind: 'commit',
      message,
      amend,
      staged: indexOnly,
      paths: names,
      head: status.head,
    }
    if (amend)
      ask({
        message: tr('git.confirmAmend', { hash: status.head.slice(0, 8) }),
        accept: () => void apply(request),
      })
    else void apply(request)
  }
  function toggleAmend() {
    const enabled = !amend
    setAmend(enabled)
    if (enabled && !message.trim()) setMessage(status?.last ?? '')
    if (!enabled && message === status?.last) setMessage(git.draft)
  }
  async function inspect(entry: Commit) {
    const paths = await git.request<string[]>({ kind: 'files', revision: entry.hash })
    setFiles(paths)
    setRevision(entry)
    select(paths[0] ?? '', 'revision')
  }
  async function history() {
    const rows = await git.request<Commit[]>({ kind: 'log' })
    setLog(rows)
    if (rows.length) await inspect(rows[0])
    else select('')
  }
  const selectedChanged = () => setIndexOnly(false)
  const canResolve = isConflict && diff && mode === 'conflict'
  const empty = !git.available || !status?.initialized
  const unstored = wb.tabs.filter((b) => wb.needsSave(b)).length
  return (
    <Modal title={'Git  ·  ' + wb.project.name} variant="git" close={leave}>
      {empty ? (
        <div className="git-empty">
          <GitBranch size={32} />
          <strong>
            {!git.available ? tr('git.open') : !ready ? tr('git.checking') : tr('git.noRepo')}
          </strong>
          {error ? <p role="alert">{error}</p> : <p>{!desktop ? tr('git.desktop') : tr('git.root')}</p>}
          <div>
            {git.available && ready && !error && (
              <button className="primary" disabled={busy} onClick={() => void apply({ kind: 'init' })}>
                {tr('git.init')}
              </button>
            )}
            {desktop && (
              <button onClick={choose} disabled={busy}>
                <FolderOpen size={16} />
                {tr('file.openProjectDialog')}
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="git-toolbar">
            <button
              className={'branch-select' + (branches ? ' chosen' : '')}
              title={status.head ? tr('git.manage') : tr('git.firstCommit')}
              aria-label={tr('git.manage')}
              disabled={busy || !status.head || !!status.operation || !!conflicts.length}
              onClick={() => (branches ? setBranches(undefined) : void execute(showBranches))}
            >
              <GitBranch size={15} />
              <strong className="truncate">{status.branch}</strong>
              <ChevronDown size={13} />
            </button>
            {status.operation && <span>{merge ? tr('git.merging') : status.operation}</span>}
            <span className="git-separator" />
            <button
              className={!log ? 'chosen' : ''}
              onClick={() => {
                if (log) reset()
                else if (isConflict) setHideList(false)
              }}
            >
              {tr('git.changes')} {changes.length}
            </button>
            <button
              className={log ? 'chosen' : ''}
              disabled={busy}
              onClick={() => guard(() => void execute(history))}
            >
              <History size={14} />
              {tr('git.history')}
            </button>
            <div className="spacer" />
            <button
              onClick={() => {
                setBranches(undefined)
                showOptions(!options)
              }}
              className={options ? 'chosen' : ''}
            >
              <Settings size={14} />
              {git.mode === 'off'
                ? tr('git.automation')
                : git.mode === 'commit'
                  ? tr('git.autoCommitOn')
                  : tr('git.autoStageOn')}
            </button>
            <Tool
              icon={RefreshCw}
              label={tr('git.refresh')}
              disabled={busy}
              onClick={() => guard(() => void execute(reload))}
            />
          </div>
          {branches && (
            <div className="git-auto git-branches">
              {branches.length > 0 && (
                <>
                  <select
                    aria-label={tr('git.branches')}
                    value={other}
                    disabled={busy}
                    onChange={(e) => setOther(e.target.value)}
                  >
                    {branches.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                  <button disabled={busy || !!unstored} onClick={() => changeBranch('switch')}>
                    {tr('git.switch')}
                  </button>
                  <button disabled={busy || !!unstored} onClick={() => changeBranch('merge')}>
                    {tr('git.merge')}
                  </button>
                  <span className="git-separator" />
                </>
              )}
              <input
                value={newBranch}
                aria-label={tr('git.branchName')}
                placeholder={tr('git.branchName')}
                onChange={(e) => setNewBranch(e.target.value)}
                disabled={busy}
              />
              <button
                disabled={busy || !!unstored || !newBranch.trim()}
                onClick={() => changeBranch('create')}
              >
                <Plus size={14} />
                {tr('git.createBranch')}
              </button>
            </div>
          )}
          {options && (
            <div className="git-auto">
              <label>
                {tr('git.afterSave')}
                <select
                  aria-label={tr('git.onSave')}
                  value={git.mode}
                  onChange={(e) => git.setMode(e.target.value as AutoMode)}
                  disabled={busy}
                >
                  <option value="off">{tr('git.noAction')}</option>
                  <option value="stage">{tr('git.autoStage')}</option>
                  <option value="commit">{tr('git.stageCommit')}</option>
                </select>
              </label>
              <small>{tr('git.autoHint')}</small>
            </div>
          )}
          {unstored > 0 && (
            <div className="git-note">
              {tr('git.unsavedCount', { count: unstored })}
              <button
                disabled={busy}
                onClick={() =>
                  guard(
                    () =>
                      void execute(async () => {
                        if (!(await wb.saveAll())) throw Error(tr('git.saveFailed'))
                        await reload()
                      }),
                  )
                }
              >
                {tr('git.saveRefresh')}
              </button>
            </div>
          )}
          {error && (
            <div className="git-note error" role="alert">
              <AlertTriangle size={15} />
              {error}
            </div>
          )}
          {git.message && (
            <div className="git-note success" role="status">
              <Check size={16} />
              {git.message}
            </div>
          )}
          <div className={'git-body' + (isConflict ? ' resolving' : '')}>
            <aside className="git-list" style={isConflict && hideList ? { display: 'none' } : undefined}>
              {log ? (
                <>
                  <div className="git-summary">
                    <button onClick={() => reset()}>
                      <ChevronLeft size={14} />
                      {tr('git.back')}
                    </button>
                    <small>{tr('git.recent', { count: log.length })}</small>
                  </div>
                  <div className="scroll git-log">
                    {log.map((row) => (
                      <button
                        key={row.hash}
                        className={revision === row ? 'selected' : ''}
                        disabled={busy}
                        onClick={() => void execute(() => inspect(row))}
                      >
                        <span className="truncate">{row.subject}</span>
                        <small className="truncate">
                          {row.hash.slice(0, 8)} · {row.author} · {row.time}
                        </small>
                      </button>
                    ))}
                  </div>
                  <div className="git-summary">{tr('git.files', { count: files.length })}</div>
                  <div className="scroll">
                    {files.map((name) => (
                      <button
                        className={'git-file ' + (name === path ? 'selected' : '')}
                        key={name}
                        title={name}
                        onClick={() => select(name, 'revision')}
                      >
                        <FileIcon path={name} />
                        <span className="truncate">{name}</span>
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <div className="git-summary">
                    <span>
                      {conflicts.length
                        ? tr('git.unresolved') + ' ' + conflicts.length
                        : tr('git.local')}
                    </span>
                    <small>
                      {tr('git.staged')} {stagedFiles.length}
                    </small>
                    <div className="spacer" />
                    <Tool
                      icon={Plus}
                      size={15}
                      label={tr('git.stageAll')}
                      disabled={busy || !canSelect.length || !!conflicts.length}
                      onClick={() => void apply({ kind: 'stage', paths: canSelect.map((c) => c.path) })}
                    />
                    <Tool
                      icon={Minus}
                      size={15}
                      label={tr('git.unstageAll')}
                      disabled={busy || !stagedFiles.length || !!conflicts.length}
                      onClick={() =>
                        void apply({ kind: 'unstage', paths: stagedFiles.map((c) => c.path) })
                      }
                    />
                  </div>
                  <div className="scroll git-files">
                    {changes.map((c) => (
                      <div key={c.path} className={'git-file ' + (c.path === path ? 'selected' : '')}>
                        {!c.conflict && !merge && (
                          <input
                            type="checkbox"
                            aria-label={tr('git.commit') + ' ' + c.path}
                            checked={names.includes(c.path)}
                            onChange={() => {
                              selectedChanged()
                              setChecked(
                                names.includes(c.path)
                                  ? names.filter((n) => n !== c.path)
                                  : [...names, c.path],
                              )
                            }}
                          />
                        )}
                        <button
                          className="git-file-name"
                          title={c.path}
                          onClick={() => {
                            if (path !== c.path || !isConflict)
                              guard(() =>
                                select(
                                  c.path,
                                  c.conflict ? 'conflict' : indexOnly && staged(c) ? 'staged' : 'all',
                                ),
                              )
                          }}
                        >
                          <FileIcon path={c.path} />
                          <span className="truncate">{c.path}</span>
                          <small className={c.conflict ? 'danger' : staged(c) ? 'added' : ''}>
                            {c.conflict
                              ? tr('git.conflicts')
                              : staged(c)
                                ? working(c)
                                  ? tr('git.partial')
                                  : tr('git.staged')
                                : changeLabel(c)}
                          </small>
                        </button>
                        {!c.conflict && working(c) && (
                          <Tool
                            icon={Plus}
                            size={14}
                            label={tr('git.stage') + ' ' + c.path}
                            disabled={busy}
                            onClick={() => guard(() => void apply({ kind: 'stage', paths: [c.path] }))}
                          />
                        )}
                        {staged(c) && !merge && (
                          <Tool
                            icon={Minus}
                            size={14}
                            label={tr('git.unstage') + ' ' + c.path}
                            disabled={busy}
                            onClick={() => guard(() => void apply({ kind: 'unstage', paths: [c.path] }))}
                          />
                        )}
                      </div>
                    ))}
                    {!changes.length && (
                      <div className="git-quiet">
                        <Check size={16} />
                        {tr('git.clean')}
                      </div>
                    )}
                  </div>
                  <div className="git-commit">
                    <div className="git-options">
                      <label title={tr('git.onlyHint')}>
                        <input
                          type="checkbox"
                          checked={indexOnly}
                          disabled={merge}
                          onChange={() => {
                            setIndexOnly(!indexOnly)
                            setChecked((indexOnly ? canSelect : stagedFiles).map((c) => c.path))
                          }}
                        />
                        {tr('git.only')}
                      </label>
                      <label title={status.last}>
                        <input
                          type="checkbox"
                          checked={amend}
                          disabled={busy || !status.head || !!status.operation}
                          onChange={toggleAmend}
                        />
                        {tr('git.amendLast')}
                      </label>
                    </div>
                    <textarea
                      aria-label={tr('git.message')}
                      value={message}
                      onChange={(e) => {
                        setMessage(e.target.value)
                        git.draft = e.target.value
                      }}
                      placeholder={tr('git.message')}
                      onKeyDown={(e) => {
                        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing)
                          commit()
                      }}
                    />
                    <small>
                      {locked
                        ? tr('git.terminal', { operation: status.operation })
                        : conflicts.length
                          ? tr('git.resolveFirst')
                          : indexOnly
                            ? tr('git.commitStaged')
                            : tr('git.commitSelected')}
                    </small>
                    <button className="primary" disabled={!canCommit} onClick={commit}>
                      <GitCommitHorizontal size={16} />
                      {amend ? tr('git.amend') : merge ? tr('git.finish') : tr('git.commit')}
                      {names.length ? ' (' + names.length + ')' : ''}
                    </button>
                  </div>
                </>
              )}
            </aside>
            <section className="git-preview">
              {!path ? (
                <div className="git-empty">
                  <FileDiff size={30} />
                  {log ? tr('git.empty') : tr('git.noDiff')}
                </div>
              ) : (
                <>
                  <div className="git-tools git-path">
                    {isConflict && (
                      <Tool
                        icon={PanelLeft}
                        label={hideList ? tr('git.show') : tr('git.hide')}
                        size={16}
                        onClick={() => setHideList(!hideList)}
                      />
                    )}
                    {isConflict && hideList && (
                      <small>
                        {tr('git.unresolved')} {conflicts.length}
                      </small>
                    )}
                    <FileIcon path={path} />
                    <strong className="truncate" title={path}>
                      {path}
                    </strong>
                    <div className="spacer" />
                    {!isConflict &&
                      !log &&
                      file &&
                      (['all', 'staged', 'working'] as const).map((m, i) => (
                        <button
                          key={m}
                          className={mode === m ? 'chosen' : ''}
                          onClick={() => select(path, m)}
                          disabled={
                            (m === 'staged' && !staged(file)) || (m === 'working' && !working(file))
                          }
                        >
                          {[tr('filter.all'), tr('git.staged'), tr('git.unstaged')][i]}
                        </button>
                      ))}
                    {revision && <kbd>{revision.hash.slice(0, 8)}</kbd>}
                  </div>
                  {diffError ? (
                    <div className="git-empty">{diffError}</div>
                  ) : !diff ? (
                    <div className="git-empty">{tr('git.reading')}</div>
                  ) : canResolve ? (
                    <ConflictEditor
                      key={path}
                      diff={diff}
                      path={wb.pluginEnabled(path) ? path : ''}
                      busy={busy}
                      dirty={(value) => {
                        git.dirty = dirty.current = value
                      }}
                      apply={(result) =>
                        void apply({
                          kind: 'resolve',
                          path,
                          result,
                          original: diff.work,
                          stages: diff.stages,
                        })
                      }
                    />
                  ) : (
                    mode !== 'conflict' && (
                      <Comparison
                        diff={diff}
                        path={wb.pluginEnabled(path) ? path : ''}
                        labels={labels[mode]}
                      />
                    )
                  )}
                </>
              )}
            </section>
          </div>
        </>
      )}
      {question && (
        <div className="git-confirm">
          <div role="alertdialog">
            <strong>{question.message}</strong>
            <footer>
              <button onClick={() => ask(undefined)}>{tr('action.cancel')}</button>
              <button
                className="primary"
                onClick={() => {
                  ask(undefined)
                  question.accept()
                }}
              >
                {tr('action.confirm')}
              </button>
            </footer>
          </div>
        </div>
      )}
    </Modal>
  )
}
