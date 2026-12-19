import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { BookOpen, Box, Coffee, FileCode2, Library, Package } from 'lucide-react'
import { library, type LibraryEntry } from '../language/java'
import type { Workbench } from '../workspace/workbench'
import { Branch } from './TreeBranch'
import { tr } from '../i18n'

function Entries({ wb, context, path = '' }: { wb: Workbench; context: string; path?: string }) {
  const [entries, setEntries] = useState<LibraryEntry[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    library(wb.project.nativeId!, context, path ? 'children' : 'roots', path).then(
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
  }, [context, path, wb])
  async function open(entry: LibraryEntry) {
    const project = wb.project,
      revision = wb.libraryRevision
    try {
      const result = await library(project.nativeId!, context, 'open', entry.path)
      if (project !== wb.project || revision !== wb.libraryRevision) return
      if (result?.target) await wb.openLibrary(result.target, context)
    } catch (e) {
      wb.alert(e)
    }
  }
  if (error) return <div className="side-note error">{error}</div>
  if (!entries) return <div className="side-note">{tr('libraries.loading')}</div>
  if (!entries.length) return <div className="side-note">{tr('libraries.empty')}</div>
  return entries.map((e) =>
    e.folder ? (
      <Branch
        title={e.name}
        key={e.path}
        icon={
          path ? <Package size={14} /> : e.path === 'jdk:/' ? <Coffee size={15} /> : <Box size={15} />
        }
        action={
          !path && (
            <BookOpen
              size={14}
              aria-label={tr(e.sources ? 'libraries.attached' : 'libraries.binary')}
              className={e.sources ? 'attached' : 'unattached'}
            >
              <title>{tr(e.sources ? 'libraries.attached' : 'libraries.binary')}</title>
            </BookOpen>
          )
        }
      >
        <Entries wb={wb} context={context} path={e.path} />
      </Branch>
    ) : (
      <button
        key={e.path}
        role="treeitem"
        title={e.name}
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
  if (!modules) return null
  return (
    <Branch title={tr('libraries.title')} icon={<Library size={16} />} key={project.nativeId}>
      <div key={wb.libraryRevision}>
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
    </Branch>
  )
}
