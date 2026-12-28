// Save audio in the iPhone and iPad app, the way to rescue a recording that was not sent: a `blob:` download went into
// the app's own folder, where he finds it nowhere and nothing was said. It goes to the share sheet, as every other file.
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

const SOUND = 'recorded '.repeat(400)
type Shared = { name: string; type: string; text: string; tapped: boolean }
declare global { interface Window { shared: Shared[] } }

/** Leaves a recording on this device: in the message box, cut short by the microphone, or sent and refused by the hub. */
const leave = (p: Page, where: 'box' | 'chat') => p.evaluate(async ([where, channel, sound, asBytes]) => {
  const state = await (await fetch('/client/state')).json(), key = `${state.bot.id}.${state.input_guild_id}:${state.me.id}:${channel}`
  const db = await new Promise<IDBDatabase>((done) => { const r = indexedDB.open('vocorum-voice-drafts'); r.onsuccess = () => done(r.result) })
  const type = 'audio/mp4;codecs=mp4a.40.2', nonce = '123456789012345678'
  const blob = asBytes ? { bytes: new TextEncoder().encode(sound as string).buffer, type } : new Blob([sound as string], { type })
  await new Promise<unknown>((done, fail) => {
    const tx = db.transaction('drafts', 'readwrite')
    tx.objectStore('drafts').put(where === 'box'
      ? { key, nonce, name: 'voice-message.m4a', blob, reason: 'The microphone stopped.' }
      : { key: `${key}:${nonce}`, nonce, name: 'voice-message.m4a', blob, failed: 'Bad multipart body', meta: { durationSecs: 7, waveform: '' }, revision: { id: 'r1', size: (sound as string).length, type } })
    tx.oncomplete = done; tx.onabort = () => fail(tx.error)
  })
  db.close()
}, [where, site, SOUND, engine === 'webkit'] as const)

test.skipIf(!behaviour).each([['phone', 'box'], ['phone', 'chat'], ['tablet', 'box'], ['tablet', 'chat']] as const)('the app on a %s, a recording in the %s: Save audio opens the share sheet with it', async (device, where) => {
  const p = await f.page(device === 'phone' ? 'phone' : { width: 1180, height: 820 }, {}, { ios: true, touch: true })
  try {
    await p.addInitScript(() => {
      window.shared = []
      Object.assign(Navigator.prototype, {
        canShare: () => true,
        share: async ({ files }: { files: File[] }) => { const tapped = navigator.userActivation?.isActive ?? true; for (const file of files) window.shared.push({ name: file.name, type: file.type, text: await file.text(), tapped }) },
      })
    })
    await f.go(p, `#/c/${site}`)
    await leave(p, where)
    const saved: string[] = []
    p.on('download', (d) => saved.push(d.suggestedFilename()))
    await p.reload()
    if (where === 'box') await p.locator('.voice-recovery-note').getByRole('link', { name: 'Save audio' }).tap()
    else if (device === 'tablet') await p.locator('.message.unsent').getByRole('button', { name: 'Save audio' }).tap()
    else {
      await p.locator('.message.unsent .error-row-text').tap()
      await p.locator('.sheet').getByText('Save audio').tap()
    }
    await expect.poll(() => p.evaluate(() => window.shared)).toEqual([{ name: 'voice-message.m4a', type: 'audio/mp4', text: SOUND, tapped: true }])
    await p.waitForTimeout(500)
    expect(saved).toEqual([])
    expect(await p.locator('.copy-notice[role=alert], .snackbar').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
