// A request is owned by one session. Failure, timeout and disposal settle
// pending requests, including requests waiting for a diagnostics notification.
type Pending = { resolve: (value: never) => void; reject: (err: Error) => void }
export class WorkerRpc {
  private next = 0
  private pending = new Map<number | string, Pending>()
  private workers = new Set<Worker>()
  private failure?: Error
  constructor(private worker: Worker) {
    this.track(worker)
    worker.onmessage = ({ data }) => {
      if (data.method || data.type) {
        this.notification(data)
        if (data.method && data.id != null) this.send({ jsonrpc: '2.0', id: data.id, result: null })
      } else this.finish(data.id, data.result, data.error?.message)
    }
  }
  notification: (data: {
    method?: string
    type?: string
    params: unknown
    port: MessagePort
    initialData: unknown
  }) => void = () => {}
  track(worker: Worker) {
    this.workers.add(worker)
    worker.onerror = (e) => {
      e.preventDefault()
      this.dispose(Error(e.message || 'Worker failed'))
    }
    worker.onmessageerror = () => this.dispose(Error('Worker communication failed'))
  }
  send(data: object) {
    if (this.failure) throw this.failure
    this.worker.postMessage(data)
  }
  notify(method: string, params: unknown) {
    this.send({ jsonrpc: '2.0', method, params })
  }
  request<T>(method: string, params: unknown) {
    return this.wait<T>(++this.next, { jsonrpc: '2.0', id: this.next, method, params })
  }
  wait<T>(key: string | number, data?: object) {
    return new Promise<T>((resolve, reject) => {
      if (this.failure) return reject(this.failure)
      if (data) this.send(data)
      const timer = setTimeout(() => this.dispose(Error('Language server timed out')), 20000)
      this.pending.set(key, {
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        },
      })
    })
  }
  finish(key: string | number, result?: unknown, error?: string) {
    const entry = this.pending.get(key)
    if (!entry) return
    this.pending.delete(key)
    if (error) entry.reject(Error(error))
    else entry.resolve(result as never)
  }
  dispose(error = Error('Session closed')) {
    this.failure = error
    for (const w of this.workers) w.terminate()
    this.workers.clear()
    for (const entry of this.pending.values()) entry.reject(error)
    this.pending.clear()
  }
}
