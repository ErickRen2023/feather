import { test, type Page } from '@playwright/test'
import { execFileSync, spawnSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve, join, delimiter } from 'node:path'

const root = resolve('src-tauri')
const bridge = join(
  root,
  'target/debug/examples/desktop_bridge' + (process.platform === 'win32' ? '.exe' : ''),
)
export function buildBridge() {
  test.setTimeout(240000)
  const caches = join(homedir(), 'Library/Caches/feather-tools')
  const env = { ...process.env }
  if (spawnSync('cargo', ['--version']).error && existsSync(join(caches, 'cargo/bin/cargo'))) {
    env.CARGO_HOME = join(caches, 'cargo')
    env.RUSTUP_HOME = join(caches, 'rustup')
    env.PATH = join(caches, 'cargo/bin') + delimiter + env.PATH
  }
  execFileSync('cargo', ['build', '--quiet', '--example', 'desktop_bridge'], {
    cwd: root,
    env,
    timeout: 240000,
  })
}

export function nativeSession(dir: string, config?: string, env: NodeJS.ProcessEnv = process.env) {
  const child = spawn(process.env.FEATHER_BENCH_BRIDGE ?? bridge, config ? [dir, config] : [dir], {
    env,
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  let ticket = 0
  createInterface({ input: child.stdout }).on('line', (line) => {
    const response = JSON.parse(line)
    const request = pending.get(response.ticket)
    if (!request) return
    pending.delete(response.ticket)
    if (response.error) request.reject(Error(response.error))
    else request.resolve(response.data)
  })
  child.on('exit', () => {
    for (const request of pending.values()) request.reject(Error('Desktop bridge exited'))
    pending.clear()
  })
  function request<T>(cmd: string, args: object) {
    return new Promise<T>((resolve, reject) => {
      pending.set(++ticket, { resolve: (v) => resolve(v as T), reject })
      child.stdin.write(JSON.stringify({ ticket, cmd, ...args }) + '\n')
    })
  }
  return { pid: child.pid, request, close: () => child.stdin.end() }
}

export async function connectDesktop(
  p: Page,
  dir: string,
  example = false,
  config?: string,
  confirmGo?: () => Promise<boolean>,
) {
  p.on('pageerror', (error) => {
    throw error
  })
  // Replace only desktop transport and windowing. All project I/O, Git and JDK requests
  // run through the Rust implementation against an isolated on-disk repository.
  const native = nativeSession(dir, config)
  p.on('close', () => native.close())
  let locale = 'en'
  await p.exposeFunction('requestFromDesktop', async (cmd: string, args: unknown) => {
    if (cmd === 'set_language') locale = (args as { locale: string }).locale
    if (example && cmd === 'choose_project') return null
    if (cmd === 'titlebar_metrics') return [26, 64]
    if (cmd.startsWith('plugin:')) return cmd.endsWith('is_fullscreen') ? false : 1
    if (
      confirmGo &&
      cmd === 'go_action' &&
      (args as { request: { kind: string } }).request.kind === 'trust'
    ) {
      return native.request(cmd, { locale, ...(args as object), goTrust: await confirmGo() })
    }
    return native.request(cmd, { locale, ...(args as object) })
  })
  await p.addInitScript(() => {
    const w = window as unknown as {
      requestFromDesktop: Function
      isTauri: boolean
      __TAURI_INTERNALS__: unknown
    }
    w.isTauri = true
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      invoke: w.requestFromDesktop,
      transformCallback: () => 1,
      unregisterCallback: () => {},
    }
  })
  return native
}
