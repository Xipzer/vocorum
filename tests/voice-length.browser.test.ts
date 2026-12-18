// A voice note shows the length it states (duration_secs, as Discord and its one-line preview do)
// once its file has loaded too: a converted file's measured length runs a little longer (encoder
// padding), and the clock rounds up, so reading that one made a note's length change as the hub's
// copy replaced the row (0:02, then 0:03). A note that states no length shows the file's.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 25_000)
afterAll(async () => { await f?.stop() })

// PCM WAV of the given length: what the browser measures.
const wav = (seconds: number) => {
  const samples = Math.round(seconds * 8000), sound = Buffer.alloc(44 + 2 * samples)
  sound.write('RIFF'); sound.writeUInt32LE(sound.length - 8, 4); sound.write('WAVEfmt ', 8); sound.writeUInt32LE(16, 16)
  sound.writeUInt16LE(1, 20); sound.writeUInt16LE(1, 22); sound.writeUInt32LE(8000, 24); sound.writeUInt32LE(16000, 28)
  sound.writeUInt16LE(2, 32); sound.writeUInt16LE(16, 34); sound.write('data', 36); sound.writeUInt32LE(sound.length - 44, 40)
  return sound
}

for (const stated of [1.98, null] as const) {
  // In WebKit the test page closes as this note's audio loads: Chromium only, as media-handoff's player cases.
  test.skipIf(!ready || engine === 'webkit')(`a note ${stated ? 'that states its length shows it' : 'with no stated length shows its file\'s'} after its file loads`, async () => {
    const channel = f.demo.website.id
    const source = (await f.demo.website.send(`Voice ${stated}`)).id
    const p = await f.page('desktop')
    const sound = wav(2.05)
    try {
      await p.route(`**/client/channels/${channel}/messages?*`, async r => {
        const json = await (await r.fetch()).json()
        for (const m of json.messages) if (m.id === source) Object.assign(m, { flags: 8192, content: '', ...(stated && { voice_note: { attachment_id: '71', duration_secs: stated } }), attachments: [
          { id: '71', filename: 'voice-message.ogg', content_type: 'audio/wav', size: sound.length, url: '/attachments/71/voice-message.ogg?ex=12&hm=ab', ...(stated && { duration_secs: stated }) },
        ] })
        await r.fulfill({ json })
      })
      await p.route('**/attachments/**', r => r.fulfill({ contentType: 'audio/wav', body: sound }))
      await f.go(p, `#/c/${channel}`)
      const player = p.locator(`#m-${source} .voice-message`)
      await player.waitFor()
      // The file's own length becomes known to the page, as a note played from this device's copy
      // has it at once: what the clock may read.
      await p.evaluate(id => { const a = document.querySelector<HTMLAudioElement>(`#m-${id} .voice-message audio`)!; a.preload = 'metadata'; a.load() }, source)
      await p.waitForFunction(id => {
        const a = document.querySelector<HTMLAudioElement>(`#m-${id} .voice-message audio`)
        return !!a && Number.isFinite(a.duration) && a.duration > 0
      }, source)
      await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      expect(await player.locator('.voice-time').innerText()).toBe(stated ? '0:02' : '0:03')
    } finally { await p.context().close() }
  }, 30_000)
}
