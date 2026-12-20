import {
  Braces,
  ClipboardCheck,
  Download,
  Hammer,
  Layers,
  ListOrdered,
  PackageCheck,
  Play,
  RefreshCw,
  Sparkles,
  Terminal,
  type LucideIcon,
} from 'lucide-react'
import { tr } from '../i18n'
import { fileName, parent } from '../language/model'
import type { GoAction, GoSession, Module, Package } from './go'
import type { Workbench } from './workbench'

export type GoTarget = {
  module: Module
  pkg?: Package
  file?: string
}

export function activeGoModule(wb: Workbench, s: GoSession) {
  const tab = wb.active
  const path = tab?.path.startsWith('go:/') ? tab.context : tab?.path
  return s.owner(path ?? '') ?? s.modules[0]
}

type Scope = 'project' | 'module' | 'work' | 'file' | 'package' | 'main' | 'build'

// Keep toolbar, editor and project tree actions on the same targets. In particular,
// inspecting a file passes the package directory to Go, never a single .go file.
const commands = {
  reload: ['project', RefreshCw, () => tr('go.ui.reload')],
  download: ['module', Download, () => 'Go Mod Download'],
  tidy: ['module', ListOrdered, () => 'Go Mod Tidy'],
  verify: ['module', PackageCheck, () => 'Go Mod Verify'],
  vendor: ['module', Layers, () => 'Go Mod Vendor'],
  syncWork: ['work', RefreshCw, () => 'Go Work Sync'],
  fmtFile: ['file', Braces, () => tr('go.ui.fmtFile')],
  fmtPackage: ['package', Braces, () => tr('go.ui.fmtPackage')],
  fmtModule: ['module', Braces, () => tr('go.ui.fmtModule')],
  imports: ['file', ListOrdered, () => tr('go.ui.imports')],
  vetPackage: ['package', ClipboardCheck, () => tr('go.ui.vetPackage')],
  vetModule: ['module', ClipboardCheck, () => tr('go.ui.vetModule')],
  build: ['build', Hammer, () => 'Go Build'],
  run: ['main', Play, () => 'Go Run'],
  generateFile: ['file', Sparkles, () => tr('go.ui.generateFile')],
  generatePackage: ['package', Sparkles, () => tr('go.ui.generatePackage')],
  generateModule: ['module', Sparkles, () => tr('go.ui.generateModule')],
  version: ['project', Terminal, () => 'Go Version'],
  env: ['project', Terminal, () => 'Go Env'],
  custom: ['project', Terminal, () => tr('go.ui.custom')],
} satisfies Record<GoAction, [Scope, LucideIcon, () => string]>

export const goLabel = (action: GoAction) => commands[action][2]()

export function goCommand(s: GoSession, action: GoAction, { module, pkg, file }: GoTarget) {
  const [scope, icon, title] = commands[action]
  let path = module.dir
  let hint: string | undefined
  if (scope === 'file') {
    if (file) path = file
    else hint = tr('go.ui.noFile')
  } else if (scope === 'package' || scope === 'main' || scope === 'build') {
    if (pkg) path = pkg.dir
    else if (scope !== 'build' || !module.hasMod) hint = tr('go.ui.noPackage')
    if (scope === 'main' && !pkg?.main) hint = tr('go.ui.noMain')
    if (pkg && !pkg.files.length) hint = tr('go.inactive')
  } else if (scope === 'module' && !module.hasMod) hint = tr('go.ui.noMod')
  else if (scope === 'work' && !module.work) hint = tr('go.noWork')
  if (action !== 'reload' && !module.version) hint = tr('go.sdkUnavailable')
  const disabled = !s.trusted || s.busy || !!hint
  const run = () => {
    if (!disabled) void s.execute(action, path)
  }
  return { label: title(), icon, path, run, disabled, hint }
}

export function goActions(wb: Workbench, path: string, origin: 'entry' | 'code') {
  const s = wb.go
  if (!s?.detected || !s.trusted || wb.isReadOnly(path)) return []
  const module = s.owner(path)
  if (!module) return []
  const pkg = s.pkg(path)
  const actions: GoAction[] = []
  const file = path.endsWith('.go') ? path : undefined
  if (file) {
    actions.push('fmtFile', 'imports', 'vetPackage', 'generateFile')
  } else if (fileName(path) === 'go.mod' && parent(path) === module.dir) {
    actions.push('download', 'tidy', 'reload')
  } else if (origin === 'entry') {
    if (module.dir === path && module.hasMod)
      actions.push('fmtModule', 'vetModule', 'download', 'tidy', 'reload')
    if (pkg?.dir === path) actions.push('fmtPackage', 'vetPackage', 'generatePackage')
  }
  if ((file && pkg) || (origin === 'entry' && (pkg?.dir === path || module.dir === path))) {
    actions.push('build')
    if (pkg?.main) actions.push('run')
  }
  return actions
    .map((action) => goCommand(s, action, { module, pkg, file }))
    .filter((command) => !command.hint)
}
