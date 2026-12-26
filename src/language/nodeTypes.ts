// Offline fallback for projects without local @types/node. Loaded only on a
// Node builtin import. A project's installed version takes priority.
const types = import.meta.glob(
  [
    '/node_modules/@types/node/*.d.ts',
    '/node_modules/@types/node/*/*.d.ts',
    '!/node_modules/@types/node/ts*/**',
  ],
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>
export default types
