// The Workspace keeps his place in each file: a document's scroll and a video's time come back when
// he switches files and back; a video's time also when he closes the Workspace and opens it again.
import { execFileSync } from 'node:child_process'
import { AttachmentBuilder, type ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let work: ThreadChannel
const report = ['# Sample report', '', ...Array.from({ length: 120 }, (_, i) => `- sample line ${i + 1}: checked against the old output`)].join('\n')
function webm(): Buffer | null {
  try {
    return execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15', '-t', '4', '-c:v', 'libvpx', '-b:v', '200k', '-f', 'webm', 'pipe:1'], { timeout: 30_000 })
  } catch { return null }
}
const clip = webm()
// Not in WebKit: its Linux build here crashes the page as a WebM loads.
const enabled = ready && !!clip && engine !== 'webkit'

beforeAll(async () => {
  if (!enabled) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Sample place thread' })
  await work.send({ content: 'A clip.', files: [new AttachmentBuilder(clip!, { name: 'sample-clip.webm' })] })
  await work.send({ content: 'The report.', files: [new AttachmentBuilder(Buffer.from(report), { name: 'sample-report.md' })] })
  await work.send('Done.\n-# *kimaki ⋅ main ⋅ 1m 02s ⋅ 3% ⋅ claude-opus-5-5*')
  await f.hub.sessions.recompute(work.id)
}, 120_000)
afterAll(async () => { if (enabled) await f.stop() })

const pop = (p: Page) => p.locator('.workspace-pop')
const body = (p: Page) => pop(p).locator('.look-body')
const pick = async (p: Page, name: string) => {
  await pop(p).locator('.wsp-title').click()
  await p.locator('.sheet-item', { hasText: name }).first().click()
}
const openWorkspace = async (p: Page) => {
  await p.locator('.app > .chat .chat-header').getByRole('button', { name: /^Workspace/ }).click()
  await pop(p).locator('.look-doc h1', { hasText: 'Sample report' }).waitFor()
}

test.skipIf(!enabled)('a document\'s scroll and a video\'s time come back across a file switch and a close', async () => {
  const p = await f.page({ width: 1440, height: 900 })
  try {
    await f.go(p, `#/c/${work.id}`)
    await p.locator('.message', { hasText: 'Done.' }).waitFor()
    await openWorkspace(p)
    await body(p).evaluate((el) => { el.scrollTop = 400 })
    await p.waitForTimeout(150)
    await pick(p, 'sample-clip.webm')
    const video = pop(p).locator('video')
    await video.evaluate(async (el) => {
      const v = el as HTMLVideoElement
      if (v.readyState < 1) await new Promise((r) => v.addEventListener('loadedmetadata', r, { once: true }))
      v.currentTime = 2.5
      await new Promise((r) => v.addEventListener('seeked', r, { once: true }))
    })
    await pick(p, 'sample-report.md')
    await pop(p).locator('.look-doc h1', { hasText: 'Sample report' }).waitFor()
    await expect.poll(() => body(p).evaluate((el) => Math.round(el.scrollTop))).toBe(400)
    await pick(p, 'sample-clip.webm')
    await expect.poll(() => pop(p).locator('video').evaluate((el) => Math.round((el as HTMLVideoElement).currentTime * 10) / 10)).toBe(2.5)
    await pick(p, 'sample-report.md')
    await pop(p).getByRole('button', { name: 'Close', exact: true }).click()
    await pop(p).waitFor({ state: 'detached' })
    // Opened again, a document starts at its top (a phone's sheet is pulled from there); a video keeps its time.
    await openWorkspace(p)
    await p.waitForTimeout(150)
    expect(await body(p).evaluate((el) => Math.round(el.scrollTop))).toBe(0)
    await pick(p, 'sample-clip.webm')
    await expect.poll(() => pop(p).locator('video').evaluate((el) => Math.round((el as HTMLVideoElement).currentTime * 10) / 10)).toBe(2.5)
  } finally { await p.context().close() }
}, 60_000)
