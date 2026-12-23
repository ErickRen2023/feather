// Classic worker bootstrap. Keep the prebuilt server out of the application
// bundle and reuse its exact typeshed snapshots for read-only navigation.
self.addEventListener('message', (event) => {
  const { type, url, id, path } = event.data
  if (type === 'feather/load') {
    importScripts(url)
    self.postMessage({ type: 'feather/ready' })
  } else if (type === 'feather/stub') {
    event.stopImmediatePropagation()
    const text =
      path.startsWith('/typeshed-fallback/') && path.endsWith('.pyi')
        ? self.app?._initialFiles?.[path]
        : undefined
    self.postMessage({ id, result: text })
  }
})
