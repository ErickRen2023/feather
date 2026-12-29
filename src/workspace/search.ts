import { invoke } from '@tauri-apps/api/core'
import { tr } from '../i18n'
import WebSearch from './search.worker?worker'
import type { Storage } from './storage'
import { empty, type Batch, type Request } from './searchModel'

// At most two queued native batches and one outstanding IPC read. Termination
// is also the escape hatch for expensive JavaScript regexes in Web mode.
let token = Date.now()
export async function search(
  project: Storage,
  request: Request,
  signal: AbortSignal,
  receive: (batch: Batch) => void,
) {
  if (signal.aborted) return
  const id = project.nativeId
  if (id !== undefined) {
    const ticket = ++token
    const cancel = () => void invoke('cancel_search', { id, token: ticket }).catch(() => {})
    signal.addEventListener('abort', cancel, { once: true })
    try {
      let initial = true
      while (!signal.aborted) {
        const batch: Batch = await invoke('search_project', {
          id,
          token: ticket,
          request: initial ? request : null,
        })
        if (signal.aborted) return
        receive(batch)
        if (batch.done) break
        initial = false
      }
    } catch (error) {
      cancel()
      if (!signal.aborted) throw error
    } finally {
      signal.removeEventListener('abort', cancel)
    }
    return
  }
  if (!project.webSource) throw Error(tr('file.missing'))
  const worker = new WebSearch()
  let stop: () => void
  try {
    await new Promise<void>((resolve, reject) => {
      stop = resolve
      signal.addEventListener('abort', stop, { once: true })
      worker.onerror = (e) => reject(Error(e.message))
      worker.onmessage = ({ data }) => {
        if (signal.aborted) return
        if (data.ready) {
          try {
            worker.postMessage({ request, source: request.open ? new Map() : project.webSource })
          } catch (e) {
            reject(e)
          }
        } else if (data.error) reject(Error(data.error))
        else {
          receive(data)
          if (data.done) resolve()
        }
      }
    })
  } finally {
    worker.terminate()
    signal.removeEventListener('abort', stop!)
  }
}

export function accumulate(all: Batch, batch: Batch) {
  all.files.push(...batch.files)
  all.binary += batch.binary
  all.large += batch.large
  all.scanned += batch.scanned
  all.failed += batch.failed
  all.errors.push(...batch.errors.slice(0, 5 - all.errors.length))
  all.done = batch.done
}

export async function readPage(project: Storage, request: Request, signal: AbortSignal) {
  const page = empty()
  await search(project, request, signal, (b) => accumulate(page, b))
  if (page.failed || page.large || page.binary || page.files.length !== request.targets?.length)
    throw Error(tr('search.stale'))
  return page.files
}
