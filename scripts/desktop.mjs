import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, delimiter } from 'node:path'
import { spawnSync } from 'node:child_process'

// Prefer the user's toolchain. Also support a project-local development cache on macOS.
const tools = join(homedir(), 'Library', 'Caches', 'feather-tools')
const cargo = join(tools, 'cargo')
if (
  process.platform === 'darwin' &&
  existsSync(join(cargo, 'bin', 'cargo')) &&
  spawnSync('cargo', ['--version'], { stdio: 'ignore' }).error?.code === 'ENOENT'
) {
  process.env.CARGO_HOME = cargo
  process.env.RUSTUP_HOME = join(tools, 'rustup')
  process.env.PATH = join(cargo, 'bin') + delimiter + process.env.PATH
}
const { default: cli } = await import('@tauri-apps/cli')
try {
  await cli.run(process.argv.slice(2), 'npm run tauri --')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
