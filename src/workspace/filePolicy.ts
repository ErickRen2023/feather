export const MAX_SIZE = 5 * 1024 * 1024
// Keep the browser listing and incremental updates in sync with Root::list.
export const MAX_ENTRIES = 30_000
export const ignored = new Set([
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
