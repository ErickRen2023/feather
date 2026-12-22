import { test, type Page } from '@playwright/test'
import { join } from 'node:path'

// Only record the isolated fixtures when a walkthrough has been requested.
export async function goEvidence(page: Page, name: string) {
  const dir = process.env.FEATHER_GO_EVIDENCE
  if (dir) {
    await page.screenshot({
      path: join(dir, test.info().project.name, name + '.png'),
      animations: 'disabled',
    })
  }
}
