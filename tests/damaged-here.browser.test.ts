// A voice note or file of which an older build left one byte on his device (kept-bytes-restart) says so where it
// waits, and can only be deleted. It went out like any other: a note with nothing to hear, a picture that is none,
// and nobody told.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold, site: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
  site = f.demo.website.id
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

/** Nothing is played here. WebKit without its sound libraries ends the page as soon as an <audio> has a source: there it gets none. */
const open = async (size: 'phone' | 'desktop') => {
  const p = await f.page(size)
  if (engine === 'webkit') await p.addInitScript(() => {
    const set = Element.prototype.setAttribute
    HTMLAudioElement.prototype.setAttribute = function (name, value) { if (name !== 'src') set.call(this, name, value) }
    Object.defineProperty(HTMLAudioElement.prototype, 'src', { get: () => '', set: () => {} })
  })
  return p
}
const posts = (p: Page) => {
  const sent: string[] = []
  p.on('request', (r) => { if (r.method() === 'POST' && /\/client\/(uploads|channels\/\d+\/messages)$/.test(r.url())) sent.push(r.url()) })
  return sent
}
/** What such a build leaves in this chat: a note sent and waiting, or a picture in the message box. `cut`: a recording
 *  in the box without its beginning (voiceDraft.ts, wholeTake). */
const leave = (p: Page, what: 'note' | 'file' | 'cut') => p.evaluate(async ([what, channel, asBytes]) => {
  const state = await (await fetch('/client/state')).json(), hub = `${state.bot.id}.${state.input_guild_id}`
  const db = await new Promise<IDBDatabase>((done) => { const r = indexedDB.open('vocorum-voice-drafts'); r.onsuccess = () => done(r.result) })
  const type = what === 'file' ? 'image/png' : 'audio/mp4'
  // A WebKit window with no profile on disk keeps no Blob, only bytes (idb-blobs.ts).
  const blob = asBytes ? { bytes: new TextEncoder().encode('?').buffer, type } : new Blob(['?'], { type })
  await new Promise<unknown>((done, fail) => {
    const tx = db.transaction(['drafts', 'files', 'bytes'], 'readwrite')
    if (what === 'cut') tx.objectStore('drafts').put({ key: `${hub}:${state.me.id}:${channel}`, nonce: '123456789012345678', name: 'voice-message.m4a', blob, reason: 'This voice note was damaged on this device.', final: true })
    else if (what === 'note') {
      const nonce = '123456789012345678'
      tx.objectStore('drafts').put({ key: `${hub}:${state.me.id}:${channel}:${nonce}`, nonce, name: 'voice-message.m4a', blob, wanted: true, meta: { durationSecs: 7, waveform: '' }, revision: { id: 'r1', blob, size: 1, type } })
    } else {
      const key = `draft:${hub}:${state.me.id}:${channel}`
      tx.objectStore('files').put({ key, files: [{ key: 'f1', name: 'plan.png', description: '', spoiler: false, file: { name: 'plan.png', type, lastModified: 1 }, ref: 'b1' }] })
      tx.objectStore('bytes').put(blob, [key, 'b1'])
    }
    tx.oncomplete = done; tx.onabort = () => fail(tx.error)
  })
  db.close()
}, [what, site, engine === 'webkit'] as const)

test.skipIf(!behaviour).each(['phone', 'desktop'] as const)('a note says it was damaged here, is not sent, and has only Delete: %s', async (size) => {
  const p = await open(size)
  try {
    await f.go(p, `#/c/${site}`)
    await leave(p, 'note')
    const sent = posts(p)
    await p.reload()
    const row = p.locator('.message:has(.send-failed)')
    if (size === 'desktop') {
      await row.getByText('Can’t be sent: It was damaged on this device.').waitFor()
      expect(await row.locator('.send-failed-note').getByRole('button').allInnerTexts()).toEqual(['Delete'])
      await row.getByRole('button', { name: 'Delete' }).click()
    } else {
      await row.locator('.failed-mark').click()
      const sheet = p.locator('.sheet')
      await sheet.getByText('It was damaged on this device.').waitFor()
      expect(await sheet.getByText('Retry').count() + await sheet.getByText('Save audio').count()).toBe(0)
      await sheet.getByText('Delete').click()
    }
    await expect.poll(() => p.locator('.message:has(.send-failed)').count()).toBe(0)
    await p.reload()
    await p.locator('.composer textarea').waitFor()
    await p.waitForTimeout(800)
    expect([await p.locator('.message:has(.send-failed)').count(), sent]).toEqual([0, []])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour).each(['phone', 'desktop'] as const)('a recording without its beginning can be saved and discarded, not sent: %s', async (size) => {
  const p = await open(size)
  try {
    await f.go(p, `#/c/${site}`)
    await leave(p, 'cut')
    const sent = posts(p)
    await p.reload()
    const note = p.locator('.voice-recovery-note')
    await note.getByText('Voice note not sent: It was damaged on this device.').waitFor()
    await note.getByRole('link', { name: 'Save audio' }).waitFor()
    expect(await note.getByRole('button').allInnerTexts()).toEqual(['Discard'])
    expect(sent).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour).each(['phone', 'desktop'] as const)('a file in the message box says it was damaged here, is not sent, and has no Retry: %s', async (size) => {
  const p = await open(size)
  try {
    await f.go(p, `#/c/${site}`)
    await leave(p, 'file')
    const sent = posts(p)
    await p.reload()
    await p.getByText('This file was damaged on this device and can’t be sent.').first().waitFor()
    expect(await p.getByText('Retry').count()).toBe(0)
    if (size === 'phone') {
      // A tap on it asks what to do with it, and trying again is not offered.
      await p.locator('.upload-thumb-open').click()
      const sheet = p.locator('.sheet')
      await sheet.getByText('Remove file').waitFor()
      expect(await sheet.getByText('Retry upload').count()).toBe(0)
      await sheet.getByText('Remove file').click()
    } else await p.getByRole('button', { name: 'Remove Attachment' }).click()
    await expect.poll(() => p.locator('.upload-thumb:not(.leaving), .upload-tile').count()).toBe(0)
    expect(sent).toEqual([])
  } finally { await p.context().close() }
}, 60_000)
