// These are provider capabilities. Availability depends on the selected project,
// trust and tool status, independently of whether its grammar can be loaded.
export const operations = {
  definition: 'definition',
  references: 'references',
  implementation: 'implementation',
  hover: 'hover',
  documentSymbols: 'outline',
  workspaceSymbols: 'symbols',
  documentHighlight: 'highlight',
  signatureHelp: 'signature',
  completion: 'complete',
  diagnostics: 'inspect',
} as const
export type Operation = keyof typeof operations
export type Profile = {
  group: string
  markers: RegExp
  capabilities: readonly Operation[]
  server?: string
  sdk?: string
}
const all = Object.keys(operations) as Operation[]
const links: Operation[] = [
  'definition',
  'references',
  'documentSymbols',
  'workspaceSymbols',
  'hover',
  'documentHighlight',
]
const node =
  /^(?:(?:package|tsconfig|jsconfig)\.json|(?:package-lock\.json|pnpm-(?:workspace|lock)\.yaml|yarn\.lock)|(?:vite|vue)\.config\.[cm]?[jt]s)$/
const jvm = /^(?:pom\.xml|(?:build|settings)\.gradle(?:\.kts)?|gradlew|libs\.versions\.toml)$/
const profiles: Record<string, Profile> = {}
function register(ids: string[], markers: RegExp, sdk?: string, server?: string, group = ids[0]) {
  for (const id of ids) profiles[id] = { markers, sdk, server, group, capabilities: all }
}
register(
  ['JavaScript', 'TypeScript', 'TSX', 'JSX', 'Vue'],
  node,
  'node',
  undefined,
  'JavaScript / TypeScript',
)
register(['Rust'], /^(?:Cargo\.(?:toml|lock)|rust-toolchain(?:\.toml)?)$/, 'cargo', 'rust-analyzer')
register(
  ['C', 'C++'],
  /^(?:CMakeLists\.txt|compile_commands\.json|compile_flags\.txt|Makefile|vcpkg\.json|conanfile\.(?:txt|py))$/,
  'clang',
  'clangd',
  'C / C++',
)
register(['Go'], /^go\.(mod|work)$/, 'go')
register(['Java'], jvm, 'javac')
register(
  ['Python'],
  /^(?:pyproject\.toml|requirements[^/]*\.txt|Pipfile(?:\.lock)?|poetry\.lock|uv\.lock|pyrightconfig\.json|setup\.(?:py|cfg))$/,
  'python3',
)
register(['Kotlin'], jvm, 'java', 'kotlin-lsp')
register(['C#'], /\.(?:csproj|slnx?)$/i, 'dotnet', 'csharp-ls')
register(['Swift'], /^(?:Package\.(?:swift|resolved)|project\.pbxproj)$/, 'swift', 'sourcekit-lsp')
register(['PHP'], /^composer\.(?:json|lock)$/, 'php', 'phpactor')
register(['Ruby'], /^(?:Gemfile(?:\.lock)?|.*\.gemspec)$/, 'ruby', 'ruby-lsp')
register(['Lua'], /^(?:\.luarc\.jsonc?|.*\.rockspec)$/, 'lua', 'lua-language-server')
register(['Shell'], /^(?:\.bashrc|\.profile|\.zshrc)$/, 'bash', 'bash-language-server')
export const isDataLanguage = (id: string) => ['JSON', 'YAML', 'XML', 'SQL', 'MySQL'].includes(id)
export function profile(id: string): Profile {
  return (
    profiles[id] ?? {
      group: id,
      markers: /^(?!)$/,
      capabilities: isDataLanguage(id) ? [...links, 'diagnostics'] : links,
    }
  )
}
export const projectMarker = (name: string) => Object.values(profiles).some((p) => p.markers.test(name))
