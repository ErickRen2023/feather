import { libraryGroups, type LibraryModule } from '../workspace/libraries'
import { scriptLanguage } from '../workspace/projects'
import { fileName } from '../language/model'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  Archive,
  ArrowRightLeft,
  BookOpen,
  Box,
  Coffee,
  FileCode2,
  FolderSymlink,
  HardDrive,
  Library,
  Package,
} from 'lucide-react'
import { library, type LibraryEntry } from '../language/java'
import type { Dependency, GoSession } from '../workspace/go'
import type { Workbench } from '../workspace/workbench'
import { PythonLibraries } from './Python'
import { Branch } from './TreeBranch'
import { tr } from '../i18n'

type Entry = Omit<LibraryEntry, 'sources'> & { sources?: boolean; detail?: string }

function SourceIcon({ source }: { source?: Dependency }) {
  if (!source) return null
  const [Icon, name] = source.vendor
    ? [Archive, 'vendor']
    : source.replace
      ? [ArrowRightLeft, 'replace']
      : source.local
        ? [FolderSymlink, 'go.work']
        : [HardDrive, 'GOMODCACHE']
  return (
    <Icon size={14} aria-label={name}>
      <title>
        {name} · {source.dir}
      </title>
    </Icon>
  )
}

function Entries({
  wb,
  context,
  path = '',
  go,
}: {
  wb: Workbench
  context: string
  path?: string
  go?: GoSession
}) {
  const [entries, setEntries] = useState<Entry[]>()
  const [error, setError] = useState('')
  const dependencies = path === 'go:/modules' ? go?.owner(context)?.dependencies : undefined
  const sources = useMemo(
    () => dependencies && new Map(dependencies.map((d) => [d.dir, d])),
    [dependencies],
  )
  useEffect(() => {
    let live = true
    const result = go
      ? go.query({ operation: 'children', context, path })
      : library(wb.project.nativeId!, context, path ? 'children' : 'roots', path)
    result.then(
      (result) => {
        if (live) setEntries(result?.entries ?? [])
      },
      (e) => {
        if (live) setError(String(e))
      },
    )
    return () => {
      live = false
    }
  }, [context, path, wb, go])
  async function open(entry: Entry) {
    const project = wb.project,
      revision = wb.libraryRevision
    try {
      if (go) return await go.openSource(entry.path, context)
      const result = await library(project.nativeId!, context, 'open', entry.path)
      if (project !== wb.project || revision !== wb.libraryRevision) return
      if (result?.target) await wb.openLibrary(result.target, context)
    } catch (e) {
      wb.alert(e)
    }
  }
  if (error) return <div className="side-note error">{error}</div>
  if (!entries) return <div className="side-note">{tr('libraries.loading')}</div>
  if (!entries.length)
    return <div className="side-note">{tr(go ? 'go.ui.empty' : 'libraries.empty')}</div>
  return entries.map((e) =>
    e.folder ? (
      <Branch
        title={e.name}
        detail={e.detail && e.name + '\n' + e.detail}
        key={e.path}
        icon={
          path ? <Package size={14} /> : e.path === 'jdk:/' ? <Coffee size={15} /> : <Box size={15} />
        }
        action={
          go ? (
            <SourceIcon source={sources?.get(e.detail ?? '')} />
          ) : (
            !path && (
              <BookOpen
                size={14}
                aria-label={tr(e.sources ? 'libraries.attached' : 'libraries.binary')}
                className={e.sources ? 'attached' : 'unattached'}
              >
                <title>{tr(e.sources ? 'libraries.attached' : 'libraries.binary')}</title>
              </BookOpen>
            )
          )
        }
      >
        <Entries wb={wb} context={context} path={e.path} go={go} />
      </Branch>
    ) : (
      <button
        key={e.path}
        role="treeitem"
        title={e.detail ?? e.name}
        className="tree-row java-leaf"
        onClick={() => void open(e)}
      >
        <FileCode2 size={14} />
        <span className="truncate">{e.name}</span>
      </button>
    ),
  )
}

function NativeEntries({ wb, path }: { wb: Workbench; path: string }) {
  const [entries, setEntries] = useState<import('../workspace/native').NativeEntry[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    wb.native
      .owner(path)
      ?.children(path)
      .then(
        (rows) => {
          if (live) setEntries(rows)
        },
        (e) => {
          if (live) setError(String(e))
        },
      )
    return () => {
      live = false
    }
  }, [wb, path])
  if (!entries) return <div className="side-note">{error || tr('libraries.loading')}</div>
  return entries.map((e) =>
    e.folder ? (
      <Branch title={e.name} key={e.path} icon={<Package size={14} />}>
        <NativeEntries wb={wb} path={e.path} />
      </Branch>
    ) : (
      <button
        key={e.path}
        role="treeitem"
        className="tree-row java-leaf"
        title={e.name}
        onClick={() => void wb.open(e.path)}
      >
        <FileCode2 size={14} />
        <span className="truncate">{e.name}</span>
      </button>
    ),
  )
}
function RegisteredLibraries({ wb, module }: { wb: Workbench; module: LibraryModule }) {
  return module.dependencies.map((dep, i) => {
    const suffix = dep.module && dep.module !== module.root ? '· ' + dep.module : ''
    const label = [dep.name, dep.version, suffix].filter(Boolean).join(' ')
    const detail = dep.reason || dep.directory || label
    if (dep.root)
      return (
        <Branch key={dep.root} title={label} detail={detail} icon={<BookOpen size={14} />}>
          <NativeEntries wb={wb} path={dep.root} />
        </Branch>
      )
    if (!dep.files?.length)
      return (
        <div key={i} className="tree-row" title={detail}>
          <Package size={14} />
          <span className="truncate">
            {label} · {dep.status === 'missing' ? tr('reading.missing') : detail}
          </span>
        </div>
      )
    return (
      <Branch key={dep.directory ?? i} title={label} detail={detail} icon={<Package size={14} />}>
        {dep.files.map((path) => (
          <button
            key={path}
            role="treeitem"
            className="tree-row java-leaf"
            title={path}
            onClick={() => void wb.open(path)}
          >
            <FileCode2 size={14} />
            <span className="truncate">
              {dep.directory && path.startsWith(dep.directory + '/')
                ? path.slice(dep.directory.length + 1)
                : fileName(path)}
            </span>
          </button>
        ))}
      </Branch>
    )
  })
}

function ModuleLibraries({ wb, module }: { wb: Workbench; module: LibraryModule }) {
  const { project, javaContext, go, python, dependencies } = module
  const script = project?.language === scriptLanguage ? project.source : undefined
  const [error, setError] = useState('')
  const loader = wb.scriptTypes
  // Use the existing bounded resolver, and only when this branch is expanded.
  useEffect(() => {
    if (!script || wb.indexing) return
    let live = true
    setError('')
    wb.loadScriptLibraries(script).catch((e) => {
      if (live) setError(String(e))
    })
    return () => {
      live = false
    }
  }, [wb, loader, script, wb.indexing])

  if (javaContext !== undefined || go || python || dependencies.length) {
    return (
      <>
        {javaContext !== undefined && (
          <Entries wb={wb} context={javaContext} key={'java-' + wb.libraryRevision + javaContext} />
        )}
        {go && <Entries wb={wb} go={go} context={module.root} key={'go-' + go.revision} />}
        {python && <PythonLibraries wb={wb} py={python} />}
        <RegisteredLibraries wb={wb} module={module} />
      </>
    )
  }
  if (error) return <div className="side-note error">{error}</div>
  if (script) return <div className="side-note">{tr('libraries.loading')}</div>
  if (project?.language === 'Go' && wb.go) {
    return (
      <button className="tree-row java-leaf" role="treeitem" onClick={() => wb.go?.setOpen(true)}>
        <Box size={14} />
        <span className="truncate">{tr(wb.go.busy ? 'reading.loading' : 'libraries.goPanel')}</span>
      </button>
    )
  }
  const path = project?.source ?? project?.markers[0]
  return (
    path && (
      <button
        className="tree-row java-leaf"
        role="treeitem"
        title={path}
        onClick={() => void wb.open(path)}
      >
        <FileCode2 size={14} />
        <span className="truncate">{tr('libraries.openProject', { path })}</span>
      </button>
    )
  )
}

export function ExternalLibraries({ wb }: { wb: Workbench }) {
  useSyncExternalStore(wb.subscribe, wb.snapshot)
  const groups = libraryGroups(wb)
  if (!groups.length) return null
  return (
    <Branch title={tr('libraries.title')} icon={<Library size={16} />} key={wb.project.nativeId}>
      {groups.map(({ language, modules }) => {
        const single = modules.length === 1
        const root = single ? modules[0].root : ''
        return (
          <Branch
            key={language}
            title={language}
            icon={null}
            initial={groups.length === 1}
            note={root}
            detail={root ? language + ' · ' + root : language}
          >
            {modules.map((module) => {
              const entries = <ModuleLibraries wb={wb} module={module} key={module.root} />
              if (single) return entries
              const title = module.name || module.root || wb.project.name
              return (
                <Branch
                  key={module.root}
                  title={title}
                  note={module.name && module.root !== title ? module.root : undefined}
                  detail={module.root || '.'}
                  icon={<Box size={14} />}
                >
                  {entries}
                </Branch>
              )
            })}
          </Branch>
        )
      })}
    </Branch>
  )
}
