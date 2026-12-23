import { browserTypes } from './scriptTypes'
import { tr } from '../i18n'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { fileName, parent } from '../language/model'

export const desktop = isTauri()
export const mac = /mac/i.test(navigator.platform)
export type Entry = { path: string; folder: boolean; size: number; readOnly?: boolean }
type Listing = { entries: Entry[]; truncated?: boolean; branch?: string }
type NativeProject = Listing & {
  name: string
  id: number
  single: boolean
  bookmark_id: string
  root: string | null
}
export type Storage = Listing & {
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
export const MAX_SIZE = 5 * 1024 * 1024
const ignored = new Set([
  '.git',
  '.hg',
  '.svn',
  '.idea',
  '.gradle',
  '.venv',
  '.conda',
  'venv',
  '.DS_Store',
  'node_modules',
  'dist',
  'build',
  '__pycache__',
  '.pytest_cache',
  '.ruff_cache',
  '.mypy_cache',
  '.next',
  'target',
])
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

function exampleFiles() {
  const changes = new Map<string, string | null>(
    JSON.parse(localStorage.getItem('feather.example') ?? '[]'),
  )
  const files = new Map<string, string | null>()
  for (const [full, text] of Object.entries(example)) {
    const path = full.slice('/examples/nimbus/'.length)
    files.set(path, text)
    for (let dir = parent(path); dir; dir = parent(dir)) files.set(dir, null)
  }
  for (const [path, text] of changes) files.set(path, text)
  return { files, changes }
}

export function exampleStorage(): Storage {
  const { files, changes } = exampleFiles()
  function set(path: string, text: string | null) {
    changes.set(path, text)
    localStorage.setItem('feather.example', JSON.stringify([...changes]))
    files.set(path, text)
  }
  const list = () => ({ entries: [...files].map(([path, text]) => entry(path, text)) })
  return {
    ...list(),
    name: 'nimbus',
    bookmarkId: 'example',
    mode: 'example',
    list: async () => list(),
    async read(path) {
      const text = files.get(path)
      if (text == null) throw Error(tr('file.missing'))
      return text
    },
    async write(path, text) {
      set(path, text)
    },
    async mkdir(path) {
      set(path, null)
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
    info = await invoke<NativeProject>('open_example', { files: [...exampleFiles().files] })
  }
  if (!info) return null
  const { id } = info
  return {
    ...info,
    nativeId: id,
    bookmarkId: example ? 'example' : info.bookmark_id,
    git: example || info.single ? undefined : (request) => invoke('git_action', { id, request }),
    mode: example ? 'example' : 'disk',
    typeFiles: (packages) => invoke('script_types', { id, packages }),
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
    async function visit(handle: FileSystemHandle, path: string) {
      if (handle.kind === 'file') {
        handles.set(path, handle as FileSystemFileHandle)
        entries.push(entry(path, ''))
      } else {
        const dir = handle as FileSystemDirectoryHandle
        dirs.set(path, dir)
        if (path) entries.push(entry(path, null))
        for await (const child of dir.values()) {
          if (entries.length >= 30000) break
          if (!ignored.has(child.name)) await visit(child, [path, child.name].filter(Boolean).join('/'))
        }
      }
    }
    await visit(root, single ? root.name : '')
    return { entries, truncated: entries.length >= 30000 }
  }
  const read = async (path: string) => readWebFile(await handles.get(path)!.getFile())
  return {
    ...(await list()),
    mode: 'disk',
    single,
    name: root.name,
    typeFiles: root.kind === 'directory' ? (names) => browserTypes(root, names) : undefined,
    readImage: (path) => handles.get(path)!.getFile(),
    read,
    list,
    async write(path, text, original) {
      let handle = handles.get(path)
      if (original === undefined) {
        const dir = dirs.get(parent(path))!
        const existing = await dir.getFileHandle(fileName(path)).catch((e) => {
          if (e.name !== 'NotFoundError') throw e
        })
        if (existing) throw Error(tr('file.exists'))
        handle = await dir.getFileHandle(fileName(path), { create: true })
        handles.set(path, handle)
      } else if ((await read(path)) !== original) throw Error(tr('file.changed'))
      const stream = await handle!.createWritable()
      await stream.write(text)
      await stream.close()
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
      for (const file of imported) {
        const path = single ? file.name : file.webkitRelativePath.slice(name.length + 1)
        if (path.split('/').some((p) => ignored.has(p))) continue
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
