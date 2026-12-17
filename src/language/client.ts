import { tr } from '../i18n'
import type { Action, RequestMap, Request } from './model'
import LanguageWorker from './worker?worker'

type Waiting = { request: Request; resolve: (value: never) => void; reject: (err: Error) => void }
export class LanguageClient {
  private worker = new LanguageWorker()
  private ready = false
  private failure?: Error
  private lastId = 0
  private pending = new Map<number, Waiting>()
  private versions = new Map<string, string>()
  private timeout = setTimeout(() => this.cancel(new Error(tr('language.timeout'))), 15000)
  constructor() {
    this.worker.onmessage = ({ data }) => {
      // WKWebView can drop early messages while a module worker is loading.
      // Flush the latest snapshots before allowing any dependent requests.
      if (data.ready) {
        clearTimeout(this.timeout)
        this.failure = undefined
        this.ready = true
        for (const [path, text] of this.versions) this.worker.postMessage({ path, text })
        for (const { request } of this.pending.values()) this.worker.postMessage(request)
        return
      }
      const wait = this.pending.get(data.id)
      if (data.error) wait?.reject(new Error(data.error))
      else wait?.resolve(data.result as never)
      this.pending.delete(data.id)
    }
    this.worker.onerror = (e) => this.cancel(new Error(e.message || tr('language.failed')))
  }
  update(path: string, text: string) {
    if (this.versions.get(path) === text) return
    this.versions.set(path, text)
    if (this.ready) this.worker.postMessage({ path, text })
  }
  ask<T extends Action>(action: T, path: string, pos = 0, query?: string) {
    return new Promise<RequestMap[T]>((resolve, reject) => {
      if (this.failure) {
        reject(this.failure)
        return
      }
      const id = ++this.lastId
      const request = { id, action, path, pos, query }
      this.pending.set(id, { request, resolve, reject })
      if (this.ready) this.worker.postMessage(request)
    })
  }
  private cancel(err: Error) {
    clearTimeout(this.timeout)
    this.failure = err
    for (const entry of this.pending.values()) entry.reject(err)
    this.pending.clear()
  }
  dispose() {
    this.worker.terminate()
    this.cancel(new Error(tr('project.closed')))
  }
}
