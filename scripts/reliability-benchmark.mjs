// Run against a production preview and the matching desktop_bridge binary.
import { chromium } from '@playwright/test'
import { connectDesktop } from '../tests/desktop.ts'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

const url = process.argv[2] || 'http://127.0.0.1:4173'
const browser = await chromium.launch()
function usage(pid) {
  const [time, rss] = execFileSync('ps', ['-p', String(pid), '-o', 'time=,rss='], { encoding: 'utf8' })
    .trim()
    .split(/\s+/)
  const [m, s] = time.split(':').map(Number)
  return { cpu: Math.round((m * 60 + s) * 1000), rss: Number(rss) }
}
try {
  for (const n of process.argv.length > 3
    ? process.argv.slice(3).map(Number)
    : [800, 801, 5000, 30001]) {
    const repo = mkdtempSync(join(tmpdir(), 'feather bench '))
    const page = await browser.newPage({ locale: 'zh-CN' })
    try {
      const put = (i, text) =>
        writeFileSync(join(repo, i === 0 ? 'main.ts' : `set${i >> 8}/file ${i}.txt`), text)
      for (let i = 0; i < n; i++) {
        if (!(i % 256)) mkdirSync(join(repo, 'set' + (i >> 8)))
        put(
          i,
          '// FeatherNeedle ' +
            i +
            '\n' +
            (i === 0
              ? 'function benchToken() { return 1 }\nbenchToken()\n' + '// DenseNeedle\n'.repeat(10000)
              : ''),
        )
      }
      const { pid } = await connectDesktop(page, repo)
      const session = await page.context().newCDPSession(page)
      await session.send('Performance.enable')
      const metrics = async () =>
        Object.fromEntries(
          (await session.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]),
        )
      const start = performance.now()
      await page.goto(url)
      await page.waitForFunction(() =>
        document.querySelector('.editor .cm-line')?.textContent.includes('Needle'),
      )
      const boot = Math.round(performance.now() - start)
      await page.getByText('正在索引…', { exact: true }).waitFor({ state: 'hidden' })
      await page.waitForTimeout(500)
      await page.getByTitle(/全局搜索/).click()
      const input = page.getByPlaceholder('搜索项目内容')
      const old = !(await page.locator('.search-panel').count())
      const runs = []
      for (const keyword of ['FeatherNeedle', 'DenseNeedle', 'AbsentNeedle']) {
        await input.fill('')
        await page.locator('.result-hit').first().waitFor({ state: 'detached' })
        const before = await metrics(),
          init = usage(pid)
        let peak = init.rss
        const tick = setInterval(() => {
          peak = Math.max(peak, usage(pid).rss)
        }, 40)
        const elapsed = await page
          .evaluate(
            ({ keyword, old }) =>
              new Promise((resolve, reject) => {
                const el = document.querySelector('.side-input input')
                const clock = performance.now()
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(
                  el,
                  keyword,
                )
                el.dispatchEvent(new Event('input', { bubbles: true }))
                let first,
                  input,
                  previous = 0,
                  longestFrame = 0
                function check() {
                  const ms = Math.round(performance.now() - clock)
                  longestFrame = Math.max(longestFrame, ms - previous)
                  previous = ms
                  if (ms > 60000)
                    return reject(Error(document.querySelector('.sidebar').innerText.slice(0, 400)))
                  if (el.value === keyword) input ??= ms
                  if (document.querySelector('.result-hit')) first ??= ms
                  const completed = old
                    ? document.querySelector('.sidebar .side-note')?.textContent.includes('个匹配结果')
                    : document.querySelector('[data-search-state="done"]')
                  if (completed && (first !== undefined || keyword === 'AbsentNeedle'))
                    resolve({
                      first: first ?? null,
                      input,
                      longestFrame,
                      elapsed: ms,
                      count: old
                        ? document.querySelectorAll('.result-hit').length
                        : Number(document.querySelector('[data-search-total]').dataset.searchTotal),
                    })
                  else requestAnimationFrame(check)
                }
                requestAnimationFrame(check)
              }),
            { keyword, old },
          )
          .finally(() => clearInterval(tick))
        const end = usage(pid),
          after = await metrics()
        const frames = !elapsed.count
          ? null
          : await page.evaluate(async () => {
              const el = document.querySelector('.result-hit').closest('.scroll')
              if (el.scrollHeight <= el.clientHeight) throw Error('Missing scrollable results')
              const frames = []
              for (let i = 0; i < 32; i++) {
                el.scrollTop = ((el.scrollHeight - el.clientHeight) * i) / 31
                const start = performance.now()
                await new Promise(requestAnimationFrame)
                frames.push(Math.round(performance.now() - start))
              }
              return frames.sort((a, b) => a - b)[30]
            })
        runs.push({
          keyword,
          ...elapsed,
          scrollP95: frames,
          mainThreadMs: Math.round(1000 * (after.TaskDuration - before.TaskDuration)),
          heapKiB: Math.round(after.JSHeapUsedSize / 1024),
          nativeCpu: end.cpu - init.cpu,
          peakKiB: Math.max(peak, end.rss),
        })
      }
      await page
        .getByTitle(/^项目( |$)/)
        .first()
        .click()
      await page.waitForTimeout(500)
      const idleStart = usage(pid),
        idleMs = n > 30000 ? 10000 : 2000
      await page.waitForTimeout(idleMs)
      const idleCpu = usage(pid).cpu - idleStart.cpu
      const definition = []
      for (let i = 0; i < 2; i++) {
        await page.locator('.editor .cm-content').getByText('benchToken', { exact: true }).last().click()
        const time = performance.now()
        await page.keyboard.press('F12')
        await page.waitForFunction(
          () =>
            document
              .querySelector('.editor .cm-activeLine')
              ?.textContent.includes('function benchToken') &&
            getSelection().toString() === 'benchToken',
        )
        definition.push(Math.round(performance.now() - time))
      }
      async function change(label, count) {
        const t = performance.now()
        for (let i = 1; i < count; i++) put(i, '// ' + label + ' ' + i)
        put(0, '// ' + label + '\n')
        const finished = performance.now()
        if (old)
          await page
            .getByTitle(/刷新项目/)
            .first()
            .click({ timeout: 2000 })
        const seen = await page
          .waitForFunction(
            (label) => document.querySelector('.editor .cm-line')?.textContent.includes(label),
            label,
            { timeout: old ? 1500 : 10000 },
          )
          .then(
            () => true,
            () => false,
          )
        return {
          write: Math.round(finished - t),
          lag: seen ? Math.round(performance.now() - finished) : null,
        }
      }
      const single = await change('FirstChange', 1)
      const bulk = await change('BulkChange', Math.min(500, n))
      console.log(JSON.stringify({ n, old, boot, runs, idleMs, idleCpu, definition, single, bulk }))
    } finally {
      await page.close()
      rmSync(repo, { recursive: true, force: true })
    }
  }
} finally {
  await browser.close()
}
