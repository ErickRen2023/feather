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

const labels = {
  working: ['暂存区', '工作区'],
  staged: ['HEAD', '暂存区'],
  all: ['HEAD', '工作区'],
  revision: ['父提交', '所选提交'],
}
type Props = { wb: Workbench; close: () => void; choose: () => void }
export default function GitPanel({ wb, close, choose }: Props) {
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
      message: '尚有未保存的合并编辑，确定放弃这些编辑吗？',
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
          throw Error('文件有尚未保存的编辑，请返回编辑器保存后再操作。')
      }
      if (request.kind === 'branch' && wb.tabs.some((b) => wb.needsSave(b)))
        throw Error('请先保存所有文件')
      const result = await git.request<string>(request)
      if (request.kind === 'branch') {
        setNewBranch('')
        setAmend(false)
        if (request.action !== 'create') await wb.refresh(true)
        git.message =
          request.action === 'merge'
            ? result === 'conflict'
              ? ''
              : '已合并 ' + request.name
            : '已切换到 ' + request.name
      }
      if (request.kind === 'resolve') {
        dirty.current = git.dirty = false
        await wb.resolved(request.path, request.result)
        git.message = '已解决并暂存 ' + request.path
      }
      if (request.kind === 'commit') {
        git.message = (request.amend ? '已修订 ' : '已提交 ') + result.slice(0, 8)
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
        message: '将 ' + name + ' 合并到 ' + status.branch + '？无冲突时 Git 将直接完成合并。',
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
        message: '修订将替换最近一次提交 ' + status.head.slice(0, 8) + '，确定继续吗？',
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
            {!git.available ? '打开本地 Git 仓库' : !ready ? '正在检查 Git…' : '当前项目还没有 Git 仓库'}
          </strong>
          {error ? (
            <p role="alert">{error}</p>
          ) : (
            <p>
              {!desktop
                ? '版本控制需要在 Feather 桌面版中打开本地项目。'
                : '请选择仓库根目录。所有提交都保留在本机。'}
            </p>
          )}
          <div>
            {git.available && ready && !error && (
              <button className="primary" disabled={busy} onClick={() => void apply({ kind: 'init' })}>
                初始化 Git 仓库
              </button>
            )}
            {desktop && (
              <button onClick={choose} disabled={busy}>
                <FolderOpen size={16} />
                打开项目…
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="git-toolbar">
            <button
              className={'branch-select' + (branches ? ' chosen' : '')}
              title={status.head ? '管理本地分支' : '首次提交后可管理分支'}
              aria-label="管理本地分支"
              disabled={busy || !status.head || !!status.operation || !!conflicts.length}
              onClick={() => (branches ? setBranches(undefined) : void execute(showBranches))}
            >
              <GitBranch size={15} />
              <strong className="truncate">{status.branch}</strong>
              <ChevronDown size={13} />
            </button>
            {status.operation && <span>{merge ? '合并中' : status.operation}</span>}
            <span className="git-separator" />
            <button
              className={!log ? 'chosen' : ''}
              onClick={() => {
                if (log) reset()
                else if (isConflict) setHideList(false)
              }}
            >
              更改 {changes.length}
            </button>
            <button
              className={log ? 'chosen' : ''}
              disabled={busy}
              onClick={() => guard(() => void execute(history))}
            >
              <History size={14} />
              历史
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
                ? '自动操作'
                : git.mode === 'commit'
                  ? '自动提交已开启'
                  : '自动暂存已开启'}
            </button>
            <Tool
              icon={RefreshCw}
              label="刷新 Git"
              disabled={busy}
              onClick={() => guard(() => void execute(reload))}
            />
          </div>
          {branches && (
            <div className="git-auto git-branches">
              {branches.length > 0 && (
                <>
                  <select
                    aria-label="本地分支"
                    value={other}
                    disabled={busy}
                    onChange={(e) => setOther(e.target.value)}
                  >
                    {branches.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                  <button disabled={busy || !!unstored} onClick={() => changeBranch('switch')}>
                    切换
                  </button>
                  <button disabled={busy || !!unstored} onClick={() => changeBranch('merge')}>
                    合并到当前分支
                  </button>
                  <span className="git-separator" />
                </>
              )}
              <input
                value={newBranch}
                aria-label="新分支名"
                placeholder="新分支名"
                onChange={(e) => setNewBranch(e.target.value)}
                disabled={busy}
              />
              <button
                disabled={busy || !!unstored || !newBranch.trim()}
                onClick={() => changeBranch('create')}
              >
                <Plus size={14} />
                新建并切换
              </button>
            </div>
          )}
          {options && (
            <div className="git-auto">
              <label>
                本仓库保存后
                <select
                  aria-label="保存后自动 Git 操作"
                  value={git.mode}
                  onChange={(e) => git.setMode(e.target.value as AutoMode)}
                  disabled={busy}
                >
                  <option value="off">不执行 Git 操作</option>
                  <option value="stage">自动暂存</option>
                  <option value="commit">自动暂存并提交</option>
                </select>
              </label>
              <small>仅处理 Feather 写入的文件。自动提交会合并 2.5 秒内的保存，遇到冲突时暂停。</small>
            </div>
          )}
          {unstored > 0 && (
            <div className="git-note">
              {unstored} 个文件未保存，对比使用磁盘内容。
              <button
                disabled={busy}
                onClick={() =>
                  guard(
                    () =>
                      void execute(async () => {
                        if (!(await wb.saveAll())) throw Error('文件未能保存，请检查编辑器提示')
                        await reload()
                      }),
                  )
                }
              >
                全部保存并刷新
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
                      返回更改
                    </button>
                    <small>最近 {log.length} 次提交</small>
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
                  <div className="git-summary">提交中的文件 · {files.length}</div>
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
                    <span>{conflicts.length ? '待解决 ' + conflicts.length : '本地更改'}</span>
                    <small>已暂存 {stagedFiles.length}</small>
                    <div className="spacer" />
                    <Tool
                      icon={Plus}
                      size={15}
                      label="全部暂存"
                      disabled={busy || !canSelect.length || !!conflicts.length}
                      onClick={() => void apply({ kind: 'stage', paths: canSelect.map((c) => c.path) })}
                    />
                    <Tool
                      icon={Minus}
                      size={15}
                      label="全部取消暂存"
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
                            aria-label={'提交 ' + c.path}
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
                              ? '冲突'
                              : staged(c)
                                ? working(c)
                                  ? '部分暂存'
                                  : '已暂存'
                                : changeLabel(c)}
                          </small>
                        </button>
                        {!c.conflict && working(c) && (
                          <Tool
                            icon={Plus}
                            size={14}
                            label={'暂存 ' + c.path}
                            disabled={busy}
                            onClick={() => guard(() => void apply({ kind: 'stage', paths: [c.path] }))}
                          />
                        )}
                        {staged(c) && !merge && (
                          <Tool
                            icon={Minus}
                            size={14}
                            label={'取消暂存 ' + c.path}
                            disabled={busy}
                            onClick={() => guard(() => void apply({ kind: 'unstage', paths: [c.path] }))}
                          />
                        )}
                      </div>
                    ))}
                    {!changes.length && (
                      <div className="git-quiet">
                        <Check size={16} />
                        工作区干净
                      </div>
                    )}
                  </div>
                  <div className="git-commit">
                    <div className="git-options">
                      <label title="仅提交已暂存内容，保留未暂存修改">
                        <input
                          type="checkbox"
                          checked={indexOnly}
                          disabled={merge}
                          onChange={() => {
                            setIndexOnly(!indexOnly)
                            setChecked((indexOnly ? canSelect : stagedFiles).map((c) => c.path))
                          }}
                        />
                        仅暂存区
                      </label>
                      <label title={status.last}>
                        <input
                          type="checkbox"
                          checked={amend}
                          disabled={!status.head || !!status.operation}
                          onChange={toggleAmend}
                        />
                        修订上次提交
                      </label>
                    </div>
                    <textarea
                      aria-label="提交说明"
                      value={message}
                      onChange={(e) => {
                        setMessage(e.target.value)
                        git.draft = e.target.value
                      }}
                      placeholder="提交说明"
                      onKeyDown={(e) => {
                        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing)
                          commit()
                      }}
                    />
                    <small>
                      {locked
                        ? '请在终端完成 ' + status.operation
                        : conflicts.length
                          ? '先解决全部冲突'
                          : indexOnly
                            ? '提交暂存区内容'
                            : '自动暂存并提交勾选文件的全部更改'}
                    </small>
                    <button className="primary" disabled={!canCommit} onClick={commit}>
                      <GitCommitHorizontal size={16} />
                      {amend ? '修订提交' : merge ? '完成合并' : '提交'}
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
                  {log ? '暂无提交' : '没有待比较的文件'}
                </div>
              ) : (
                <>
                  <div className="git-tools git-path">
                    {isConflict && (
                      <Tool
                        icon={PanelLeft}
                        label={hideList ? '显示更改列表' : '隐藏更改列表'}
                        size={16}
                        onClick={() => setHideList(!hideList)}
                      />
                    )}
                    {isConflict && hideList && <small>待解决 {conflicts.length}</small>}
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
                          {['全部', '已暂存', '未暂存'][i]}
                        </button>
                      ))}
                    {revision && <kbd>{revision.hash.slice(0, 8)}</kbd>}
                  </div>
                  {diffError ? (
                    <div className="git-empty">{diffError}</div>
                  ) : !diff ? (
                    <div className="git-empty">正在读取版本…</div>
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
              <button onClick={() => ask(undefined)}>取消</button>
              <button
                className="primary"
                onClick={() => {
                  ask(undefined)
                  question.accept()
                }}
              >
                确认
              </button>
            </footer>
          </div>
        </div>
      )}
    </Modal>
  )
}
