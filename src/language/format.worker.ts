import type { FormatRequest } from './format'

// Keep parser initialization and large format operations off the editor thread.
async function format({ language, text }: FormatRequest) {
  if (language === 'Go') {
    const go = await import('@wasm-fmt/gofmt/web')
    await go.default()
    return go.format(text)
  }
  const [prettier, java] = await Promise.all([
    import('prettier/standalone'),
    import('prettier-plugin-java'),
  ])
  return prettier.format(text, {
    parser: 'java',
    plugins: [java.default],
    tabWidth: 4,
    printWidth: 100,
    endOfLine: 'lf',
  })
}

self.onmessage = async ({ data }: MessageEvent<FormatRequest>) => {
  try {
    self.postMessage({ formatted: await format(data) })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
self.postMessage({ ready: true })
