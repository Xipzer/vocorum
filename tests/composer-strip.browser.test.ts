// The message box on a phone and an iPad (his iPhone, 19 Dec 13:09 to 13:16).
// A: attached files' thumbnails sit in a strip of the box's own, and the chat ends above the strip.
//    (The chat ran on behind the pictures and faded there: a message's words showed through and round
//    them.) In a thread, a channel and a direct message, in a browser and as the app, keyboard up and down.
// B: the box is as tall as what it shows, at once: after the words go (cleared, sent), while files are
//    in it, during a composition and after one that never got its end, and once a font that came after
//    the box was fitted is in (a start with a kept draft on a slow connection).
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { appKeyboard, behaviour, MODES, overlayOn, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold
let dm = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const owner = await pairedDevice(f.hub, 'strip-maker')
  const invite = await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })
  dm = (await owner.json('/client/dms', { method: 'POST', json: { user_id: invite.user.id } })).id
  // Enough in each chat for its list to run on under whatever stands over its end.
  const words = 'A line of the chat, long enough to wrap on a phone and to show through anything that lies over the list.\n'.repeat(3)
  for (let i = 0; i < 8; i++) {
    await owner.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: `${i} ${words}` } })
    await f.demo.kimaki.send(`${i} ${words}`)
    await f.demo.thread.send(`${i} ${words}`)
  }
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const attach = async (p: Page, n: number) => {
  await p.locator('.composer > input[type=file]').first().setInputFiles(Array.from({ length: n }, (_, i) => ({ name: `shot-${i}.png`, mimeType: 'image/png', buffer: png })))
  await expect.poll(() => p.locator('.upload-thumb:not(.busy):not(.failed):not(.leaving)').count()).toBe(n)
}
// Where the chat's list ends on the screen and where the strip's pictures begin, and whether any of the
// list is drawn under the strip (a point between two pictures, and one beside them).
const strip = (p: Page) => p.evaluate(() => {
  const list = document.querySelector<HTMLElement>('.app .chat > .chat-history')!
  const thumbs = [...document.querySelectorAll('.upload-thumb')].map((t) => t.getBoundingClientRect())
  const top = Math.min(...thumbs.map((t) => t.top)), bottom = Math.max(...thumbs.map((t) => t.bottom))
  const under = [[thumbs[0]!.right + 4, top + 30], [innerWidth - 40, top + 30], [innerWidth - 40, bottom - 4]].filter(([x, y]) => document.elementsFromPoint(x!, y!).some((el) => list.contains(el))).length
  const mask = getComputedStyle(list).maskImage || getComputedStyle(list).getPropertyValue('-webkit-mask-image')
  return { over: Math.round(list.getBoundingClientRect().bottom - top), under, masked: Boolean(mask && mask !== 'none'), box: Math.round(document.querySelector('.composer')!.getBoundingClientRect().top - bottom) }
})

for (const [mode, app] of MODES) for (const where of ['thread', 'channel', 'direct message'] as const) {
  test.skipIf(!behaviour)(`a phone, ${mode}, a ${where}: the files' thumbnails have a strip of their own, and the chat ends above it`, async () => {
    const p = await f.page('phone', { theme: 'dark' }, { ...app, touch: true })
    try {
      await f.go(p, `#/c/${where === 'thread' ? f.demo.thread.id : where === 'channel' ? f.demo.kimaki.id : dm}`)
      if (app.ios) await overlayOn(p)
      await p.locator('.message').last().waitFor()
      await attach(p, 2)
      for (const keyboard of app.ios ? [0, 336] : [0]) {
        if (keyboard) { await p.locator('.composer textarea').first().focus(); await appKeyboard(p, keyboard); await p.waitForTimeout(400) }
        // Scrolled up, so the list has rows where its end is, whatever lies there.
        await p.locator('.app .chat > .chat-history').evaluate((el) => { el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 140) })
        await p.waitForTimeout(100)
        const at = await strip(p)
        expect.soft(at.over, `keyboard ${keyboard}: how far the list runs past the pictures' top`).toBeLessThanOrEqual(0)
        expect.soft(at.under, `keyboard ${keyboard}: points of the strip with the chat drawn under them`).toBe(0)
        expect.soft(at.masked, `keyboard ${keyboard}: the list fades out at its end`).toBe(false)
        expect.soft(at.box, `keyboard ${keyboard}: the pictures stand clear above the box`).toBeGreaterThanOrEqual(8)
      }
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!behaviour)('an iPad, as the app: the files\' thumbnails have a strip of their own, and the chat ends above it', async () => {
  const p = await f.page({ width: 820, height: 1180 }, { theme: 'dark' }, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.locator('.message').last().waitFor()
    await attach(p, 2)
    await p.locator('.app .chat > .chat-history').evaluate((el) => { el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 140) })
    const at = await strip(p)
    expect(at).toMatchObject({ under: 0, masked: false })
    expect(at.over).toBeLessThanOrEqual(0)
  } finally { await p.context().close() }
}, 60_000)

// How tall the box is, and how tall its own text is now (the box's scroll height with no height of its own).
const fitted = (p: Page) => p.locator('.composer textarea').first().evaluate((el: HTMLTextAreaElement) => {
  const box = el.offsetHeight, was = el.style.height
  el.style.height = '0px'
  const text = el.scrollHeight
  el.style.height = was
  return { box, text, shown: el.value.length }
})
const DRAFT = 'A first paragraph of the draft, long enough to wrap over a few lines of the box on a phone.\n\nA second one, as long, so that the box is tall: eight lines or so in all.\n\nAnd a third to finish.'

for (const [mode, app] of MODES) {
  test.skipIf(!behaviour)(`a phone, ${mode}: the box is as tall as what it shows: typed, with files, cleared, sent, and through a composition`, async () => {
    const p = await f.page('phone', { theme: 'dark' }, { ...app, touch: true })
    try {
      await f.go(p, `#/c/${f.demo.thread.id}`)
      if (app.ios) await overlayOn(p)
      const box = p.locator('.composer textarea').first()
      await box.waitFor()
      await p.evaluate(() => document.fonts.ready)
      const empty = (await fitted(p)).box
      expect(empty).toBeLessThan(50)
      await box.fill(DRAFT)
      let at = await fitted(p)
      expect(at.box, 'typed: the box holds its text').toBe(at.text)
      expect(at.box).toBeGreaterThan(150)
      // Files in it: the box gives up room to their strip, and is never taller than its text.
      await attach(p, 3)
      at = await fitted(p)
      expect(at.box, 'with files').toBeLessThanOrEqual(at.text)
      // The words go: the box is one line at once, files or not.
      await box.fill('')
      await expect.poll(async () => (await fitted(p)).box, { message: 'cleared, with files', timeout: 2000 }).toBe(empty)
      for (let i = 0; i < 3; i++) await p.locator('.upload-thumb-remove').first().tap()
      await expect.poll(() => p.locator('.upload-thumb:not(.leaving)').count()).toBe(0)
      // A composition (an input method, dictation): the box follows its preview, growing and going.
      await box.fill('Short')
      await box.evaluate((el: HTMLTextAreaElement, text) => {
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
        const change = (value: string, composing: boolean) => { set.call(el, value); el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: composing, inputType: 'insertCompositionText' })) }
        el.focus()
        el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        change(text, true)
      }, DRAFT)
      at = await fitted(p)
      expect.soft(at.box, 'composing a long text: the box holds it').toBe(at.text)
      await box.evaluate((el: HTMLTextAreaElement) => {
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
        set.call(el, ''); el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, inputType: 'deleteCompositionText' }))
      })
      await expect.poll(async () => (await fitted(p)).box, { message: 'the composition emptied: one line', timeout: 2000 }).toBe(empty)
      // Its end never comes (the keyboard went mid-composition). The next change is outside any
      // composition, and is the draft's: Send, the height and the draft follow what is typed again.
      await box.evaluate((el: HTMLTextAreaElement) => {
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
        set.call(el, 'Typed after it'); el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: false, inputType: 'insertText' }))
      })
      await expect.poll(() => p.locator('.composer .send:not([disabled])').count(), { message: 'Send follows what is typed after a composition with no end', timeout: 2000 }).toBe(1)
      await p.locator('.composer .send').tap()
      await p.locator('.message', { hasText: 'Typed after it' }).last().waitFor()
      await expect.poll(() => box.inputValue()).toBe('')
      // Sent: one line again.
      await box.fill(DRAFT)
      await p.locator('.composer .send').tap()
      await expect.poll(() => box.inputValue()).toBe('')
      expect((await fitted(p)).box, 'sent').toBe(empty)
    } finally { await p.context().close() }
  }, 60_000)
}

// A start with a kept draft, the app's font still on its way (5G): the box is fitted in the font it has
// then, and again when the font is in. It kept the first height: lines taller or shorter than its text.
test.skipIf(!behaviour)('a phone, as the app: a kept draft is fitted again once the font it is drawn in has come', async () => {
  // His phone's width: there this draft wraps differently in the two fonts.
  const p = await f.page({ width: 440, height: 956 }, { theme: 'dark' }, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const box = p.locator('.composer textarea').first()
    await box.waitFor()
    await box.fill(DRAFT)
    await p.waitForTimeout(700)
    // The font comes late on the next start.
    let release = () => {}
    const held = new Promise<void>((done) => { release = done })
    let asked = 0
    await p.context().route('**/*.woff2', async (route) => { asked++; await held; await route.fallback() })
    // Not the page's `load`: WebKit keeps it back for a font on its way, so a reload that waits for
    // it never returns here. The app waits for no `load` either; the box is what shows it is up.
    await p.reload({ waitUntil: 'commit' })
    await p.locator('.composer textarea').first().waitFor()
    await expect.poll(() => p.locator('.composer textarea').first().inputValue()).toBe(DRAFT)
    await p.waitForTimeout(400)
    expect(asked, 'the font is asked for at the start').toBeGreaterThan(0)
    const early = await fitted(p)
    expect(early.box, 'before the font: fitted to the text as it is drawn then').toBe(early.text)
    release()
    // The font is in: the text is drawn in it (it wraps anew), and the box is that tall.
    await expect.poll(async () => (await fitted(p)).text, { message: 'the text wraps anew in its font', timeout: 5000 }).not.toBe(early.text)
    await expect.poll(async () => { const at = await fitted(p); return at.box - at.text }, { message: 'after the font: the box is as tall as its text', timeout: 3000 }).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
