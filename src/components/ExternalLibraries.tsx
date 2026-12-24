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

export function ExternalLibraries({ wb }: { wb: Workbench }) {
  useSyncExternalStore(wb.subscribe, wb.snapshot)
  const project = wb.project
  const modules = useMemo(
    () => wb.libraryContexts(),
    [wb, project, project.entries, wb.libraryRevision, wb.pluginEnabled('Main.java')],
  )
  const go = wb.go?.trusted && wb.go.modules.length ? wb.go : undefined
  if (!modules && !go && !wb.python?.runtime) return null
  return (
    <Branch title={tr('libraries.title')} icon={<Library size={16} />} key={project.nativeId}>
      {wb.python?.runtime && <PythonLibraries wb={wb} py={wb.python} />}
      {modules && (
        <div key={'java-' + wb.libraryRevision}>
          {modules.length > 1 ? (
            modules.map((m) => (
              <Branch key={m.context} title={m.name} detail={m.context} icon={<Box size={15} />}>
                <Entries wb={wb} context={m.context} />
              </Branch>
            ))
          ) : (
            <Entries wb={wb} context={modules[0]?.context ?? ''} />
          )}
        </div>
      )}
      {go && (
        <div key={'go-' + go.revision}>
          {go.modules.map((module) => {
            const entries = <Entries wb={wb} go={go} context={module.dir} key={module.dir} />
            return go.modules.length > 1 ? (
              <Branch
                key={module.dir}
                title={'Go · ' + (module.path || module.dir || project.name)}
                detail={module.dir || '.'}
                icon={<Box size={15} />}
              >
                {entries}
              </Branch>
            ) : (
              entries
            )
          })}
        </div>
      )}
    </Branch>
  )
}
