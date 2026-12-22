// A spoilered file of any kind is covered in the chat until he asks for it, as Discord's (Navigation's
// find, 19 Dec): a picture and a video already were; a document, a text file, audio and a file no
// longer available showed their names at once (in the row, its title, its Download's label and link),
// and a text file was fetched and shown. Covered, nothing of the file is in the page: not its name, in
// words or in an attribute, nor its address; a text file is not fetched. A tap shows it as any file.
// A phone and a desktop.
import fs from 'node:fs'
import path from 'node:path'
import { AttachmentBuilder } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

const PICTURE = fs.readFileSync(path.resolve(import.meta.dirname, '../docs/images', 'overview.png'))

let f: Fold
let message = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  message = (await f.demo.kimaki.send('The files for the review')).id
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const NAMES = ['SPOILER_budget-2027.pdf', 'SPOILER_notes-on-robin.txt', 'SPOILER_call-with-lawyer.mp3', 'SPOILER_old-contract.zip']
// The audio file is in the message in Chromium only: the test WebKit on this machine loses its page
// the moment a player is drawn (the page's `crash` event, for audio as for video, 19 Dec), so its
// cover could be checked there but never opened. The cover is the same one for every kind.
const AUDIO = engine === 'chromium'
const SECRET = /budget|robin|lawyer|contract/i
const TEXT = 'Robin is not to know yet.'

for (const size of ['phone', 'desktop'] as const) {
  test.skipIf(!behaviour)(`${size}: a spoilered file of any kind is covered until tapped, its name nowhere in the page`, async () => {
    const channel = f.demo.kimaki.id
    const p = await f.page(size, { theme: 'dark' })
    const fetched: string[] = []
    try {
      const at = (id: string, name: string) => `/attachments/${channel}/${id}/${name}`
      await p.route(`**/client/channels/${channel}/messages?*`, async (r) => {
        const response = await r.fetch(), body = await response.json()
        const m = body.messages?.find((m: { id: string }) => m.id === message)
        if (m) m.attachments = [
          { id: '601', filename: NAMES[0], content_type: 'application/pdf', size: 48_213, url: at('601', NAMES[0]!) },
          { id: '602', filename: NAMES[1], content_type: 'text/plain', size: TEXT.length, url: at('602', NAMES[1]!) },
          ...(AUDIO ? [{ id: '603', filename: NAMES[2], content_type: 'audio/mpeg', size: 90_000, url: at('603', NAMES[2]!) }] : []),
          { id: '604', filename: NAMES[3], content_type: 'application/zip', size: 12, url: '', missing: true },
          // One that is no spoiler, as it was.
          { id: '605', filename: 'agenda.pdf', content_type: 'application/pdf', size: 1_024, url: at('605', 'agenda.pdf') },
        ]
        await r.fulfill({ response, json: body })
      })
      await p.route('**/attachments/**', (r) => { fetched.push(new URL(r.request().url()).pathname); return r.fulfill({ contentType: 'text/plain', body: TEXT }) })
      await f.go(p, `#/c/${channel}`)
      const files = p.locator(`#m-${message} .attachments`)
      await files.waitFor()
      await files.getByText('agenda.pdf').first().waitFor()
      // Covered: a cover each that says only "Spoiler", and nothing of them in the page.
      const covers = files.getByRole('button', { name: 'Show spoiler' })
      expect.soft(await covers.count(), 'covers').toBe(AUDIO ? 4 : 3)
      const html = await files.evaluate((el) => el.outerHTML)
      expect.soft(SECRET.test(html), `a name in the page: ${SECRET.exec(html)?.[0]}`).toBe(false)
      expect.soft(SECRET.test(await p.locator(`#m-${message}`).innerText()), 'a name in the message as read').toBe(false)
      expect.soft(fetched.filter((u) => SECRET.test(u)), 'fetched while covered').toEqual([])
      for (const words of await covers.allInnerTexts()) expect.soft(words.trim()).toMatch(/^spoiler$/i)
      // A cover is a card wherever it stands: outside a message nothing says a card's colours, and
      // it was a glyph and two bars on bare ground there (Navigation's find in the Workspace, 19 Dec).
      const bare = await p.evaluate(() => {
        const cover = document.createElement('button')
        cover.className = 'spoiler-file'
        document.body.append(cover)
        const { backgroundColor, boxShadow } = getComputedStyle(cover)
        cover.remove()
        return { ground: backgroundColor, line: boxShadow }
      })
      expect.soft(bare.ground, 'a cover outside a message has a ground').not.toBe('rgba(0, 0, 0, 0)')
      expect.soft(bare.line, 'a cover outside a message has a line').not.toBe('none')
      // The one that is no spoiler is as it was.
      expect(await files.getByRole('link', { name: 'Download agenda.pdf' }).count()).toBe(1)
      // Asked for, each is the file it is.
      for (let left = await covers.count(); left > 0; left--) await covers.first().click()
      await expect.poll(() => covers.count()).toBe(0)
      await files.getByRole('link', { name: `Download ${NAMES[0]}` }).waitFor()
      await files.locator('.text-file', { hasText: TEXT }).waitFor()
      expect(await files.locator('.file-box.audio').count()).toBe(AUDIO ? 1 : 0)
      await files.locator('.missing-file', { hasText: NAMES[3]! }).waitFor()
      expect(fetched.filter((u) => u.includes('notes-on-robin')).length).toBe(1)
    } finally { await p.context().close() }
  }, 60_000)
}

// A bot's components have a spoiler of their own: a box, a section's thumbnail and a file. All were shown at once.
test.skipIf(!behaviour)("a box, a thumbnail and a file a bot marks as a spoiler are covered, and a reply's line says only that", async () => {
  const pond = (name: string) => new AttachmentBuilder(PICTURE, { name })
  const say = (content: string) => ({ type: 10, content })
  const { id } = await f.demo.kimaki.send({ flags: 1 << 15, files: [pond('pond-a.png'), pond('pond-b.png'), pond('pond-c.png')], components: [
    { type: 17, spoiler: true, components: [say('The otter sleeps'), { type: 12, items: [{ media: { url: 'attachment://pond-a.png' } }] }] },
    { type: 9, components: [say('Beside it')], accessory: { type: 11, spoiler: true, media: { url: 'attachment://pond-b.png' }, description: 'an otter' } },
    { type: 13, spoiler: true, file: { url: 'attachment://pond-c.png' } },
  ] } as never)
  const box = await f.demo.kimaki.send({ flags: 1 << 15, components: [{ type: 17, spoiler: true, components: [say('Only the otter knows')] }] } as never)
  const answer = await box.reply('Read it when you like')
  const p = await f.page('desktop', { theme: 'dark' })
  const asked: string[] = []
  p.on('request', (r) => { if (/pond/.test(r.url())) asked.push(r.url()) })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const row = p.locator(`#m-${id}`), covers = row.getByRole('button', { name: 'Show spoiler' })
    await expect.poll(() => covers.count()).toBe(3)
    await p.locator(`#m-${answer.id}`).getByText('Spoiler').waitFor()
    const html = await p.evaluate(() => document.documentElement.outerHTML)
    expect(/otter|pond/i.exec(html)?.[0]).toBeUndefined()
    expect(asked).toEqual([])
    const thumb = (await covers.nth(1).boundingBox())!
    expect([thumb.width, thumb.height]).toEqual([85, 85])
    await covers.nth(1).click()
    await row.locator('img.thumbnail[alt="an otter"]').waitFor()
    await covers.last().click()
    await expect.poll(() => covers.count()).toBe(1)
    await covers.first().click()
    await row.getByText('The otter sleeps').waitFor()
    await expect.poll(() => row.getByRole('button', { name: /^Open .*pond-|^Open an/ }).count()).toBeGreaterThan(1)
    expect(await covers.count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
