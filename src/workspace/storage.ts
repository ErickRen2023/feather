import { browserTypes } from './scriptTypes'
import { MAX_ENTRIES, MAX_SIZE, ignored } from './filePolicy'
import { tr } from '../i18n'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { fileName, parent } from '../language/model'

export const desktop = isTauri()
export const mac = /mac/i.test(navigator.platform)
export type Entry = {
  path: string
  folder: boolean
  size: number
  readOnly?: boolean
  stamp?: string
}
export type Listing = { entries: Entry[]; truncated?: boolean; branch?: string }
type NativeProject = Listing & {
  name: string
  id: number
  single: boolean
  bookmark_id: string
  root: string | null
}
export type FileChanges = { paths: string[]; full: boolean; git: boolean }
export type WebSource =
  FileSystemDirectoryHandle | FileSystemFileHandle | Map<string, File | string | null>
export type Storage = Listing & {
  webSource?: WebSource
  changes?: () => Promise<FileChanges>
  stat?: (paths: string[]) => Promise<Entry[]>
  nativeId?: number
  root?: string | null
  bookmarkId?: string
  git?: (request: import('./git').GitRequest) => Promise<unknown>
  name: string
  mode: 'example' | 'disk' | 'import'
  single?: boolean
  read: (path: string) => Promise<string>
  typeFiles?: (names: string[]) => Promise<Record<string, string>>
  readImage?: (path: string) => Promise<Blob>
  write: (path: string, text: string, original?: string) => Promise<void>
  mkdir: (path: string) => Promise<void>
  list: () => Promise<Listing>
}
export { MAX_SIZE }
const example = import.meta.glob(['/examples/nimbus/**/*', '!/examples/nimbus/**/target/**'], {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>
const entry = (path: string, text: string | null): Entry => ({
  path,
  folder: text === null,
  size: text?.length ?? 0,
})
export const mainFile = 'src/services/forecast.ts'
export const firstTabs = ['src/main.ts', mainFile, 'src/types.ts', 'tools/analyze.py']

function exampleChanges() {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem('feather.example') ?? '[]')
    if (!Array.isArray(rows)) return
    const changes = new Map<string, string | null>()
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 2) return
      const [path, text] = row
      if (typeof path !== 'string' || !path || (typeof text !== 'string' && text !== null)) return
      if (text === null && firstTabs.includes(path)) return
      changes.set(path, text)
    }
    return changes
  } catch {
    // Keep an unreadable snapshot intact. The bundled example can still open.
    return
  }
}

function exampleFiles() {
  const files = new Map<string, string | null>()
  for (const [full, text] of Object.entries(example)) {
    const path = full.slice('/examples/nimbus/'.length)
    files.set(path, text)
    for (let dir = parent(path); dir; dir = parent(dir)) files.set(dir, null)
  }
  return files
}

// Serialize each read/compare/write transaction across same-origin windows.
// A file can be opened on its own or under different project roots, so only
// its basename is common to all views. Unrelated names can still save in parallel.
async function withWriteLock(name: string, write: () => void | Promise<void>) {
  if (navigator.locks) await navigator.locks.request(name, write)
  else await write()
}

export function exampleStorage(): Storage {
  const bundled = exampleFiles()
  const files = new Map([...bundled, ...(exampleChanges() ?? [])])
  async function set(path: string, text: string | null, original?: string) {
    // Merge against the latest snapshot inside the lock, including saves from other tabs.
    function persist() {
      const changes = exampleChanges()
      if (!changes) throw Error(tr('file.exampleUnreadable'))
      const current = changes.has(path) ? changes.get(path) : bundled.get(path)
      if (current !== original)
        throw Error(tr(original === undefined ? 'file.existsAny' : 'file.changed'))
      changes.set(path, text)
      localStorage.setItem('feather.example', JSON.stringify([...changes]))
      files.set(path, text)
    }
    await withWriteLock('feather.example', persist)
  }
  const list = () => ({ entries: [...files].map(([path, text]) => entry(path, text)) })
  return {
    ...list(),
    name: 'nimbus',
    bookmarkId: 'example',
    mode: 'example',
    webSource: files,
    list: async () => list(),
    async read(path) {
      const text = files.get(path)
      if (text == null) throw Error(tr('file.missing'))
      return text
    },
    write: set,
    async mkdir(path) {
      await set(path, null)
    },
  }
}

export type OpenSource = 'project' | 'file' | 'drop' | 'startup'
async function chooseNative(source: OpenSource): Promise<Storage | null> {
  let info = await invoke<NativeProject | null>('choose_project', {
    single: source === 'file',
    external: source === 'drop' || source === 'startup',
  })
  const example = source === 'startup' && !info
  if (example) {
    // A real, editable project gives the built-in examples stable filesystem locations.
    info = await invoke<NativeProject>('open_example', {
      files: [...new Map([...exampleFiles(), ...(exampleChanges() ?? [])])],
    })
  }
  if (!info) return null
  const { id } = info
  return {
    ...info,
    nativeId: id,
    changes: () => invoke('project_changes', { id }),
    stat: (paths) => invoke('project_entries', { id, paths }),
    bookmarkId: example ? 'example' : info.bookmark_id,
    git: example || info.single ? undefined : (request) => invoke('git_action', { id, request }),
    mode: example ? 'example' : 'disk',
    typeFiles: (paths) => invoke('script_types', { id, paths }),
    read: (path) => invoke('read_file', { id, path }),
    async readImage(path) {
      const bytes = await invoke<ArrayBuffer>('read_image', { id, path })
      const format = path.split('.').pop()!.toLowerCase()
      return new Blob([new Uint8Array(bytes)], { type: 'image/' + (format === 'jpg' ? 'jpeg' : format) })
    },
    write: (path, text, original) =>
      invoke('write_file', { id, path, text, original: original ?? null }),
    mkdir: (path) => invoke('create_folder', { id, path }),
    list: () => invoke('list_project', { id }),
  }
}

export async function download(path: string, text: string) {
  if (desktop) return invoke<boolean>('export_file', { name: fileName(path), text })
  const a = document.createElement('a')
  a.download = fileName(path)
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}

async function readWebFile(file: File) {
  if (file.size > MAX_SIZE) throw Error(tr('file.maxSize'))
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    await file.arrayBuffer(),
  )
  if (text.includes('\0')) throw Error(tr('file.binary'))
  return text
}

async function chooseBrowser(single: boolean): Promise<Storage> {
  const root = single
    ? (await window.showOpenFilePicker())[0]
    : await window.showDirectoryPicker({ mode: 'readwrite' })
  if (single) await root.requestPermission?.({ mode: 'readwrite' })
  const dirs = new Map<string, FileSystemDirectoryHandle>(),
    handles = new Map<string, FileSystemFileHandle>()
  async function list() {
    const entries: Entry[] = []
    let truncated = false
    async function visit(handle: FileSystemHandle, path: string) {
      // Match the native walker. A plain env/ can contain application code.
      if (path && handle.kind === 'directory' && handle.name === 'env') {
        for await (const child of (handle as FileSystemDirectoryHandle).values()) {
          if (child.kind === 'file' && child.name === 'pyvenv.cfg') return
          if (child.kind === 'directory' && child.name === 'conda-meta') return
        }
      }
      if (entries.length >= MAX_ENTRIES) {
        truncated = true
        return
      }
      if (handle.kind === 'file') {
        handles.set(path, handle as FileSystemFileHandle)
        entries.push(entry(path, ''))
      } else {
        const dir = handle as FileSystemDirectoryHandle
        dirs.set(path, dir)
        if (path) entries.push(entry(path, null))
        for await (const child of dir.values()) {
          if (truncated) break
          if (!ignored.has(child.name)) await visit(child, [path, child.name].filter(Boolean).join('/'))
        }
      }
    }
    await visit(root, single ? root.name : '')
    return { entries, truncated }
  }
  // Search can discover a file beyond the initial tree window. Resolve it
  // through the granted handle, including after external atomic replacement.
  async function lookup(path: string) {
    if (root.kind === 'file') {
      if (path !== root.name) throw Error(tr('file.invalidPath'))
      return root
    }
    if (!root.getFileHandle && handles.has(path)) return handles.get(path)!
    const parts = path.split('/')
    if (parts.some((p) => !p || p === '.' || p === '..' || p === '.git'))
      throw Error(tr('file.invalidPath'))
    let dir = root
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part)
    const handle = await dir.getFileHandle(parts.at(-1)!)
    handles.set(path, handle)
    return handle
  }
  const read = async (path: string) => readWebFile(await (await lookup(path)).getFile())
  return {
    ...(await list()),
    mode: 'disk',
    webSource: root,
    single,
    name: root.name,
    typeFiles: root.kind === 'directory' ? (names) => browserTypes(root, names) : undefined,
    readImage: async (path) => (await lookup(path)).getFile(),
    read,
    list,
    async write(path, text, original) {
      await withWriteLock('feather.file.' + fileName(path), async () => {
        let handle = handles.get(path)
        if (original === undefined) {
          const dir = dirs.get(parent(path))!
          const existing = await dir.getFileHandle(fileName(path)).catch((e) => {
            if (e.name !== 'NotFoundError') throw e
          })
          if (existing) throw Error(tr('file.exists'))
          handle = await dir.getFileHandle(fileName(path), { create: true })
          handles.set(path, handle)
        } else {
          if ((await read(path)) !== original) throw Error(tr('file.changed'))
          handle = handles.get(path)
        }
        const stream = await handle!.createWritable()
        await stream.write(text)
        await stream.close()
      })
    },
    async mkdir(path) {
      dirs.set(path, await dirs.get(parent(path))!.getDirectoryHandle(fileName(path), { create: true }))
    },
  }
}

// WebKit without native filesystem APIs can still import and export files.
function importFiles(single: boolean): Promise<Storage | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.webkitdirectory = !single
    input.oncancel = () => resolve(null)
    input.onchange = () => {
      const imported = [...(input.files ?? [])]
      if (!imported.length) return resolve(null)
      const name = single ? imported[0].name : imported[0].webkitRelativePath.split('/')[0]
      const files = new Map<string, File | string | null>()
      // Directory uploads have no guaranteed order. Locate markers before
      // adding any files so a package listed before its marker stays hidden.
      const environments = new Set<string>()
      if (!single) {
        for (const file of imported) {
          const path = file.webkitRelativePath.slice(name.length + 1)
          const marker = path.match(/^((?:.*\/)?env)\/(?:pyvenv\.cfg$|conda-meta\/)/)
          if (marker) environments.add(marker[1])
        }
      }
      for (const file of imported) {
        const path = single ? file.name : file.webkitRelativePath.slice(name.length + 1)
        const parts = path.split('/')
        if (parts.some((p) => ignored.has(p))) continue
        if (parts.some((p, i) => p === 'env' && environments.has(parts.slice(0, i + 1).join('/'))))
          continue
        files.set(path, file)
        for (let dir = parent(path); dir; dir = parent(dir)) files.set(dir, null)
      }
      const list = async () => ({
        entries: [...files].map(([path, f]) =>
          f instanceof File ? { path, folder: false, size: f.size } : entry(path, f),
        ),
      })
      void list().then((data) =>
        resolve({
          ...data,
          name,
          mode: 'import',
          webSource: files,
          single,
          list,
          async readImage(path) {
            const file = files.get(path)
            if (!(file instanceof File)) throw Error(tr('file.imageMissing'))
            return file
          },
          async read(path) {
            const v = files.get(path)
            return v instanceof File ? readWebFile(v) : (v ?? '')
          },
          async write(path, text, original) {
            if (original !== undefined) await download(path, text)
            files.set(path, text)
          },
          async mkdir(path) {
            files.set(path, null)
          },
        }),
      )
    }
    input.click()
  })
}

export async function chooseStorage(source: OpenSource) {
  try {
    if (desktop) return await chooseNative(source)
    const single = source === 'file'
    if ('showDirectoryPicker' in window) return await chooseBrowser(single)
    return await importFiles(single)
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return null
    throw e
  }
}
