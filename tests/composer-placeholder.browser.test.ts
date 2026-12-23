// The message box's placeholder on a phone (his iPhone, 19 Dec, 12:05: a thread's box said only "M…").
// It is fitted to the field's width at a word, with an ellipsis, as a textarea's own text-overflow
// cannot reach a placeholder (fit-line.ts). A voice note recorded or thrown away puts a new field in
// the row; the old field's width was then read from a field no longer on the page (NaN), so nothing
// fitted and the name was cut to its first letter. Here: 390 and 430 wide, a thread and a channel (with
// the model pills over its box), before and after a recording, each in a browser and as the app.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { atRest, engine, MODES, ready, startFold, type Fold } from './fold-kit.ts'
import { kimakiModel } from './kimaki-model-bot.ts'

let f: Fold
// The recording is a held mic with Chromium's microphone; WebKit's test build has none (talk.browser).
const runnable = ready && engine === 'chromium'
beforeAll(async () => {
  if (!runnable) return
  f = await startFold({ motion: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  await kimakiModel(f.demo)
  const guild = f.demo.kimaki.guild
  const kept = [...(await guild.commands.fetch()).values()].filter((c) => c.name !== 'new-session').map((c) => ({ name: c.name, description: c.description, options: c.options as never }))
  await guild.commands.set([...kept, { name: 'new-session', description: 'Start a new session in this channel', options: [
    { name: 'prompt', description: 'The first prompt', type: 3 },
    { name: 'model', description: 'Model for this session', type: 3, autocomplete: true },
    { name: 'variant', description: 'Thinking level, or none', type: 3, autocomplete: true },
  ] }])
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

// What the field shows, and whether it is the name whole where it fits, else cut at a word inside the field.
const shown = (p: Page) => p.locator('.composer textarea').first().evaluate((el: HTMLTextAreaElement) => {
  const s = getComputedStyle(el)
  const g = document.createElement('canvas').getContext('2d')!
  g.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`
  const room = el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
  const full = el.getAttribute('aria-label') ?? ''
  const text = el.placeholder
  const whole = g.measureText(full).width <= room
  const cut = text.endsWith('…') && full.startsWith(text.slice(0, -1).trimEnd()) && text.split(' ').length >= 2
  return { text, fits: g.measureText(text).width <= room, ok: whole ? text === full : cut }
})

async function recordAndDiscard(p: Page) {
  const mic = p.getByRole('button', { name: 'Record a voice message' })
  await atRest(p, '.composer')
  const b = (await mic.boundingBox())!
  const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
  await p.locator('.recording-label').waitFor()
  const discard = p.getByRole('button', { name: 'Discard voice message' })
  await discard.waitFor()
  await p.waitForTimeout(400)
  const bin = (await discard.boundingBox())!
  const to = { x: bin.x + bin.width / 2, y: bin.y + bin.height / 2 }
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at.x + ((to.x - at.x) * i) / 8, y: at.y }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await p.locator('.recording-label').waitFor({ state: 'detached' })
  await mic.waitFor()
}

for (const [mode, app] of MODES) for (const width of [390, 430]) {
  test.skipIf(!runnable)(`phone ${width}, ${mode}: the box's placeholder is the name whole, or cut at a word only where it lacks room, also after a voice note`, async () => {
    const p = await f.page({ width, height: 844 }, { theme: 'dark' }, { ...app, touch: true, motion: true })
    await p.context().grantPermissions(['microphone'])
    try {
      for (const [where, id, pills] of [['thread', f.demo.thread.id, false], ['channel', f.demo.kimaki.id, true]] as const) {
        await f.go(p, `#/c/${id}`)
        await p.locator('.composer textarea').first().waitFor()
        await p.evaluate(() => document.fonts.ready)
        if (pills) await p.locator('.new-thread-model .model-pill').waitFor()
        else expect(await p.locator('.new-thread-model').count()).toBe(0)
        const before = await shown(p)
        expect.soft(before, `${where}, at rest`).toMatchObject({ fits: true, ok: true })
        await recordAndDiscard(p)
        await expect.poll(() => shown(p), { message: `${where}, after a voice note`, timeout: 3000 }).toEqual(before)
      }
    } finally { await p.context().close() }
  }, 60_000)
}
