// One of several answers pressed: only that button changes. The ones beside it dimmed with it at once, and as most
// answers come within a third of a second, every one of them seemed pressed. They cannot be pressed
// meanwhile, keep their look for a second, and then go quiet softly.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page, Route } from 'playwright-core'
import { behaviour, startFold } from './fold-kit.ts'

const check = test.skipIf(!behaviour)
let f: Awaited<ReturnType<typeof startFold>>
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(() => f?.stop())

const button = (custom_id: string, label: string, style = 2, disabled = false) => ({ type: 2, style, label, custom_id, disabled })
const row = (...components: unknown[]) => ({ type: 1, components })

/** What a button looks like, and what plays on it or in it. */
const look = (b: Locator) => b.evaluate((el) => {
  const s = getComputedStyle(el)
  return { opacity: s.opacity, fill: s.backgroundColor, ink: s.color, at: [s.scale, s.translate, s.transform].join(), plays: el.getAnimations({ subtree: true }).filter((a) => (a as CSSTransition).transitionProperty !== '--quiet').length }
})
/** The clock on which a button goes quiet, held where the test last puts it: how long it waits and moves, and how it looks then. */
const quiet = (b: Locator, at: number[]) => b.evaluate((el, at) => {
  const a = el.getAnimations().find((a) => (a as CSSTransition).transitionProperty === '--quiet')
  if (!a) return null
  a.pause()
  const { delay, duration } = a.effect!.getTiming()
  return { delay, duration, opacity: at.map((ms) => { a.currentTime = ms; return Math.round(Number(getComputedStyle(el).opacity) * 100) / 100 }) }
}, at)
/** Every press waits for the test. */
async function held(p: Page) {
  const waiting: Route[] = []
  await p.route('**/client/interactions', (route) => { waiting.push(route) })
  return { waiting, answer: () => waiting.shift()!.fulfill({ json: { acknowledged: true } }) }
}

for (const [size, motion] of [['desktop', true], ['phone', true], ['phone', undefined]] as const)
  check(`the buttons beside the pressed one keep their look for a second, then go quiet, ${size}${motion ? '' : ', with reduced motion'}`, async () => {
    const asked = await f.demo.kimaki.send({ content: 'Publish it now?', components: [row(button('one:a', 'Approve', 1), button('one:b', 'Hold'), button('one:c', 'Discard', 4), button('one:off', 'Not offered', 2, true)), row(button('one:d', 'Later', 3))] } as never)
    const p = await f.page(size, {}, { motion })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const message = p.locator(`#m-${asked.id}`), at = (name: string) => message.getByRole('button', { name })
    await at('Later').waitFor()
    const others = ['Hold', 'Discard', 'Later'].map(at), off = at('Not offered')
    const before = await Promise.all([...others, off].map(look))
    const press = await held(p)
    if (size === 'phone') await at('Approve').tap()
    else await at('Approve').click()
    await expect.poll(() => press.waiting.length).toBe(1)
    // At once: none can be pressed, and none shows it.
    for (const b of others) expect(await quiet(b, [0, 1200, 999])).toEqual({ delay: 1000, duration: motion ? 200 : 0, opacity: [1, 0.5, 1] })
    expect(await Promise.all(others.map((b) => b.isDisabled()))).toEqual([true, true, true])
    // One the agent does not offer was dim before, and neither lights up nor dims again.
    expect(await quiet(off, [0])).toBeNull()
    await message.locator('.waits-ring').waitFor()
    expect(await Promise.all([...others, off].map(look))).toEqual(before)
    expect((await look(at('Approve'))).opacity).toBe('1')
    // Answered, and the question still stands: as before the press.
    await press.answer()
    await expect.poll(() => others[0]!.isEnabled()).toBe(true)
    expect(await Promise.all([...others, off].map(look))).toEqual(before)
    // Left alone, a long wait does make them quiet.
    if (size === 'phone') await at('Approve').tap()
    else await at('Approve').click()
    await expect.poll(async () => (await look(others[1]!)).opacity).toBe('0.5')
    expect((await look(at('Approve'))).opacity).toBe('1')
    await press.answer()
    await p.context().close()
  }, 60_000)

check('the same where the buttons are not a bot\'s row: a request to run something', async () => {
  const asked = await f.demo.kimaki.send({ content: '⚠️ **Permission Required**\n**Type:** `bash`\n**Pattern:** `ls pier`', components: [row(button('permission_once:o', 'Accept', 3), button('permission_always:o', 'Accept Always'), button('permission_reject:o', 'Deny'))] } as never)
  const p = await f.page('desktop', {}, { motion: true })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const press = await held(p)
  const actions = p.locator(`#m-${asked.id} .approval-actions .button`)
  await actions.first().waitFor()
  const before = await Promise.all([1, 2].map((i) => look(actions.nth(i))))
  await actions.first().click()
  await expect.poll(() => press.waiting.length).toBe(1)
  for (const i of [1, 2]) expect((await quiet(actions.nth(i), [999]))).toEqual({ delay: 1000, duration: 200, opacity: [1] })
  expect(await Promise.all([1, 2].map((i) => look(actions.nth(i))))).toEqual(before)
  await press.answer()
  await p.context().close()
}, 60_000)

// Kimaki had posted one question again and again; one press answered every copy within a second (63 rows).
type Seen = { ticks: string[]; folds: { id: string; inSight: boolean }[]; glides: { id: string; by: string; near: boolean }[] }
check('one press that answers many copies of a question plays only where he pressed, and folds only what he sees', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Asked again' })
  const copies = []
  for (let i = 0; i < 14; i++) {
    copies.push(await thread.send({ content: '', components: [row(button('again:a', 'Go on', 1), button('again:b', 'Wait'))] } as never))
    await thread.send(`Turn ${i}: still at it, the tests run.\nOne more file to read.\nThen the notes.`)
  }
  const p = await f.page('phone', {}, { motion: true })
  await f.go(p, `#/c/${thread.id}`)
  const last = copies.at(-1)!
  await p.locator(`#m-${last.id} .button`).first().waitFor()
  await p.evaluate(() => {
    const seen: Seen = { ticks: [], folds: [], glides: [] }
    Object.assign(window, { seen })
    document.addEventListener('animationstart', (e) => { if (e.animationName === 'lit-sign') seen.ticks.push((e.target as Element).closest('.message')!.id) })
    const animate = Element.prototype.animate
    Element.prototype.animate = function (this: Element, ...how: Parameters<typeof animate>) {
      const from = (how[0] as Keyframe[])[0] ?? {}, { top, bottom } = this.getBoundingClientRect()
      // As tall as it stood with its buttons.
      const tall = parseFloat(String(from['minHeight']))
      if (this.matches('.message')) {
        if ('minHeight' in from) seen.folds.push({ id: this.id, inSight: top < innerHeight && top + tall > 0 })
        else seen.glides.push({ id: this.id, by: Object.keys(from).filter((way) => !['easing', 'offset', 'composite'].includes(way)).join(), near: top < 2 * innerHeight && bottom > -innerHeight })
      }
      return animate.apply(this, how)
    }
  })
  await held(p).then(async (press) => {
    await p.locator(`#m-${last.id} .button`).first().tap()
    await expect.poll(() => press.waiting.length).toBe(1)
    await press.answer()
  })
  for (const m of copies.reverse()) await m.edit({ content: '-# clicked "Go on"', components: [] })
  await expect.poll(() => p.locator('.clicked-marker').count()).toBe(14)
  const seen = await p.evaluate(() => (window as unknown as { seen: Seen }).seen)
  expect(seen.ticks).toEqual([`m-${last.id}`])
  expect(seen.folds.length).toBeGreaterThan(0)
  expect(seen.folds.filter((x) => !x.inSight)).toEqual([])
  // The rows round a fold glide to their new place, the next ones out of sight too. That is only drawn: a fold is laid out anew
  // in every frame, and all of the list with it.
  expect(seen.glides.filter((x) => !x.near || !/^((transform|translate|clipPath),?)+$/.test(x.by))).toEqual([])
  await p.context().close()
}, 90_000)
