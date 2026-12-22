// A picked file is only a way to its bytes until they have gone. One moved, deleted or written to since (a
// screenshot dragged from its corner, a log an agent still writes), and a folder, cannot be read any more. The
// request then fails as if the hub were away: "Waiting for connection" for good, and the message with it.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-unreadable-'))
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
}, 60_000)
afterAll(async () => { if (f) await f.stop(); fs.rmSync(dir, { recursive: true, force: true }) })
const onDisk = (name: string, words: string) => { const at = path.join(dir, name); fs.writeFileSync(at, words); return at }

async function open() {
  const p = await f.page('desktop'), hub = { away: false, asked: 0 }
  // What each try sends, as the request is given it: WebKit does not show a file's bytes to a test's route.
  await p.addInitScript(() => {
    const sent: string[] = ((window as unknown as { sent: string[] }).sent = []), send = XMLHttpRequest.prototype.send
    XMLHttpRequest.prototype.send = function (body) { if (body instanceof Blob) void body.text().then((t) => sent.push(t), () => {}); send.call(this, body) }
  })
  await p.route('**/client/uploads**', (r) => { hub.asked++; return hub.away ? r.abort() : r.fallback() })
  await f.go(p, `#/c/${f.demo.website.id}`)
  return { p, hub, box: p.locator('.composer textarea'), pick: p.locator('.composer input[type=file]').last(), tile: (name: string) => p.locator('.upload-tile', { hasText: name }) }
}

test.skipIf(!behaviour)('a file deleted before the hub was back goes as it was picked, with its message', async () => {
  const { p, hub, box, pick, tile } = await open()
  try {
    hub.away = true
    const at = onDisk('shot.txt', 'as it was picked')
    await pick.setInputFiles(at)
    await tile('shot.txt').and(p.locator('.waiting')).waitFor()
    // A person takes longer than this to throw a file away.
    await p.waitForTimeout(500)
    fs.rmSync(at)
    hub.away = false
    await box.fill('zz-gone caption')
    await box.press('Enter')
    const row = p.locator('.messages .message', { hasText: 'zz-gone caption' })
    await expect.poll(() => row.count(), { timeout: 15_000 }).toBe(1)
    expect(await p.evaluate(() => (window as unknown as { sent: string[] }).sent.at(-1))).toBe('as it was picked')
    expect(await p.locator('.upload-tile').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('one too big to copy says so at once, and never that it waits for the hub', async () => {
  const { p, hub, pick, tile } = await open()
  try {
    hub.away = true
    const at = onDisk('log.txt', 'x'.repeat(10 * 1024 * 1024 + 1))
    await pick.setInputFiles(at)
    await tile('log.txt').and(p.locator('.waiting')).waitFor()
    fs.rmSync(at)
    hub.away = false
    const asked = hub.asked
    await tile('log.txt').getByRole('button', { name: 'Retry' }).click()
    await expect.poll(() => tile('log.txt').innerText()).toContain('The file has changed or is gone. Add it again.')
    expect(await tile('log.txt').and(p.locator('.waiting')).count()).toBe(0)
    expect(await tile('log.txt').getByRole('button', { name: 'Retry' }).count()).toBe(0)
    expect(hub.asked).toBe(asked)
  } finally { await p.context().close() }
}, 60_000)

// Only Chromium lets a test drag real files in.
test.skipIf(!behaviour || engine !== 'chromium')('a folder dropped is left out and said; the file beside it is attached', async () => {
  const { p } = await open()
  try {
    fs.mkdirSync(path.join(dir, 'my-project'), { recursive: true })
    const files = [path.join(dir, 'my-project'), onDisk('notes.txt', 'words')]
    const drag = await p.context().newCDPSession(p)
    const drop = async (selector: string) => {
      const at = (await p.locator(selector).first().boundingBox())!
      for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await drag.send('Input.dispatchDragEvent', { type, x: at.x + at.width / 2, y: at.y + at.height / 2, data: { items: [], files, dragOperationsMask: 1 } })
    }
    const names = () => p.locator('.upload-tile').evaluateAll((all) => all.map((e) => e.getAttribute('aria-label')))
    await drop('.app > .chat .messages')
    await expect.poll(names).toEqual(['notes.txt'])
    await p.getByText('A folder can’t be attached. Zip it, or add its files.').waitFor()
    await drop('.composer')
    await expect.poll(names).toEqual(['notes.txt', 'notes.txt'])
  } finally { await p.context().close() }
}, 60_000)
