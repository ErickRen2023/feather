import { test, type Page } from '@playwright/test'
import { execFileSync, spawnSync } from 'node:child_process'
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

export async function connectDesktop(p: Page, dir: string, example = false) {
  p.on('pageerror', (error) => {
    throw error
  })
  // Replace only desktop transport and windowing. All project I/O, Git and JDK requests
  // run through the Rust implementation against an isolated on-disk repository.
  let locale = 'en'
  await p.exposeFunction('requestFromDesktop', (cmd: string, args: unknown) => {
    if (cmd === 'set_language') locale = (args as { locale: string }).locale
    if (example && cmd === 'choose_project') return null
    if (cmd === 'titlebar_metrics') return [26, 64]
    if (cmd.startsWith('plugin:')) return cmd.endsWith('is_fullscreen') ? false : 1
    const result = JSON.parse(
      execFileSync(bridge, [dir], {
        encoding: 'utf8',
        input: JSON.stringify({ cmd, locale, ...(args as object) }),
        maxBuffer: 25600000,
      }),
    )
    if (result.error) throw Error(result.error)
    return result.data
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
}
