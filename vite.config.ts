import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  // Keep each formatter's WebAssembly URLs relative to its package in dev, too.
  optimizeDeps: {
    include: [
      'typescript',
      'smol-toml',
      'jsonc-parser',
      'yaml',
      'fast-xml-parser',
      'node-sql-parser/build/mysql',
      'node-sql-parser/build/postgresql',
      '@lezer/markdown',
      '@lezer/python',
      '@lezer/java',
      '@lezer/cpp',
      '@lezer/rust',
      '@lezer/go',
      '@lezer/javascript',
      'prettier/standalone',
      'prettier',
      'prettier/doc',
    ],
    exclude: [
      'prettier-plugin-java',
      'web-tree-sitter',
      'browser-basedpyright',
      '@astral-sh/ruff-wasm-web',
      '@wasm-fmt/gofmt',
      '@wasm-fmt/clang-format',
    ],
  },
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  worker: { format: 'es' },
  build: { target: ['es2022', 'safari16'], reportCompressedSize: false },
  test: { include: ['tests/**/*.test.ts'] },
})
