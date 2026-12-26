// Run after building dist and desktop_bridge. Uses local, temporary projects.
import { execFileSync } from 'node:child_process'
import { chromium } from 'playwright'
import { preview } from 'vite'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { connectDesktop } from '../tests/desktop.ts'

const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } })
const browser = await chromium.launch({ args: ['--enable-precise-memory-info'] })
// Browser-reported process IDs avoid counting unrelated browsers or test runs.
// RSS includes the language worker and may count shared pages more than once.
const session = await browser.newBrowserCDPSession()
async function rendererRSS() {
  if (process.platform === 'win32') return null
  const { processInfo } = await session.send('SystemInfo.getProcessInfo')
  const ids = processInfo.filter((item) => item.type === 'renderer').map((item) => item.id)
  if (!ids.length) return null
  const usage = execFileSync('ps', ['-o', 'rss=', '-p', ids.join(',')], { encoding: 'utf8' })
  return (
    usage
      .trim()
      .split(/\s+/)
      .reduce((total, n) => total + Number(n), 0) / 1024
  )
}
const root = mkdtempSync(join(tmpdir(), 'feather-bench-'))
try {
  const files = Number(process.env.FILES || 700)
  writeFileSync(join(root, 'main.ts'), "import { readForecast } from './api'\nreadForecast()\n")
  writeFileSync(join(root, 'api.ts'), 'export function readForecast() { return 19 }\n')
  for (let i = 2; i < files; i++)
    writeFileSync(join(root, 'source' + i + '.ts'), 'export const sample' + i + ' = ' + i)
  for (let i = 0; i < Number(process.env.RUNS || 5); i++) {
    const page = await browser.newPage({ locale: 'en' })
    await connectDesktop(page, root)
    const start = performance.now()
    await page.goto(server.resolvedUrls.local[0])
    const editor = page.locator('.current .cm-content')
    await editor.waitFor()
    const startMs = performance.now() - start
    await page.waitForFunction(
      () => !document.querySelector('.status')?.textContent.includes('Indexing'),
    )
    const indexMs = performance.now() - start
    await page.locator('[data-check=ready]').first().waitFor()
    const readyMs = performance.now() - start
    const heapMiB = await page.evaluate(() => performance.memory.usedJSHeapSize / 1048576)
    const rendererMiB = await rendererRSS()
    await editor.click()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowRight')
    const time = performance.now()
    await page.keyboard.press('F12')
    await page.locator('.current .tab.active [role=tab][title="api.ts"]').waitFor()
    await page.waitForFunction(() => getSelection()?.toString() === 'readForecast')
    const jumpMs = performance.now() - time
    assert.match(await editor.innerText(), /^export function readForecast/)
    await page.locator('.status').getByText('Ln 1, Col 29', { exact: true }).waitFor()
    console.log(JSON.stringify({ files, startMs, indexMs, readyMs, heapMiB, rendererMiB, jumpMs }))
    await page.close()
  }
} finally {
  await browser.close()
  await server.close()
  rmSync(root, { recursive: true, force: true })
}
