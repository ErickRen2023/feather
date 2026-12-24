import { parse as toml } from 'smol-toml'
import { parse as json } from 'jsonc-parser'

const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []

function manifest(text?: string) {
  if (text)
    try {
      return toml(text)
    } catch {
      /* Incomplete edits use the defaults. */
    }
  return {}
}

// Read only declarative settings the browser service can honor. Never load
// plugins, resolve arbitrary host paths, or run the project's build backend.
export function pythonConfig(files: Map<string, string>) {
  const tool = object(manifest(files.get('pyproject.toml')).tool)
  const config = files.get('pyrightconfig.json')
  const analysis = object(
    config ? json(config, [], { allowTrailingComma: true }) : (tool.basedpyright ?? tool.pyright),
  )
  const mode = analysis.typeCheckingMode
  const version = analysis.pythonVersion
  const ruff = object(tool.ruff)
  const width = ruff['line-length']
  const quote = object(ruff.format)['quote-style']
  const paths = strings(analysis.extraPaths).filter(
    (path) => path && !/^(?:[\\/]|[A-Za-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path),
  )
  return {
    analysis: {
      typeCheckingMode: mode === 'standard' || mode === 'strict' ? mode : 'basic',
      pythonVersion: typeof version === 'string' && /^3\.\d+$/.test(version) ? version : undefined,
      extraPaths: [...new Set(['./src', ...paths])],
    },
    ruff: {
      ...(typeof width === 'number' && Number.isInteger(width) && width >= 1 && width <= 320
        ? { 'line-length': width }
        : {}),
      ...(quote === 'single' || quote === 'preserve' || quote === 'double'
        ? { format: { 'quote-style': quote } }
        : {}),
    },
  }
}
export function declaredDependencies(path: string, text: string) {
  if (path.endsWith('.toml')) {
    const project = object(manifest(text).project)
    return strings(project.dependencies)
  }
  if (!/requirements[^/]*\.txt$/i.test(path)) return []
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^[\w.-]+/.test(l) && !l.startsWith('-'))
}
