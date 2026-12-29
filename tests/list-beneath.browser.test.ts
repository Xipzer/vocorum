// On a phone the closed list lies ready beneath the chat, where a swipe back uncovers it. Beside the screen it was
// first drawn as the finger set off, and that was the longest frame of the swipe. Nothing of it may show, move or
// be reached there, and a slide moves the chat alone.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, overlayOn, startFold, type Fold } from './fold-kit.ts'
import { liftOff, stroke } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

const PHONE = { width: 390, height: 844 }, SIDE = { width: 844, height: 390 }
async function chat(size: typeof PHONE, storage: Parameters<Fold['page']>[1] = {}) {
  const p = await f.page(size, storage, { touch: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-history .message').first().waitFor()
  await p.waitForTimeout(600)
  return p
}
const left = (p: Page) => p.locator('.app > .sidebar').evaluate((el) => el.getBoundingClientRect().left)

for (const [name, size, storage] of [['upright', PHONE, {}], ['on its side', SIDE, {}], ['a colour theme', PHONE, { theme: 'dark', themeGradient: 'aurora' }], ['light', PHONE, { theme: 'light' }]] as const)
  test.skipIf(!behaviour)(`${name}: the list lies beneath the chat, and nothing of it shows`, async () => {
    const p = await chat(size, storage)
    try {
      // On its side: the notch's strips, which the chat leaves free.
      const strips = engine === 'chromium' && size === SIDE
      if (strips) await (await p.context().newCDPSession(p)).send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { left: 59, right: 59, bottom: 21 } } as never)
      await p.waitForTimeout(300)
      if (strips) expect(await p.locator('.app > .chat').evaluate((el) => el.getBoundingClientRect().left)).toBe(59)
      expect(await left(p)).toBe(0)
      expect(await p.evaluate(() => {
        const at: string[] = []
        for (let x = 5; x < innerWidth; x += 60) for (let y = 5; y < innerHeight; y += 60) if (document.elementFromPoint(x, y)?.closest('.sidebar')) at.push(`${x},${y}`)
        return at
      }), 'where a finger would reach it').toEqual([])
      await p.addStyleTag({ content: '*, ::before, ::after { animation-play-state: paused !important }' })
      const look = async () => {
        const all: Buffer[] = []
        for (const x of strips ? [0, SIDE.width - 59] : [0]) all.push(await p.screenshot({ caret: 'hide', clip: { x, y: 0, width: strips ? 59 : size.width, height: size.height } }))
        return Buffer.concat(all)
      }
      const seen = await look()
      await p.addStyleTag({ content: '.sidebar { visibility: hidden !important }' })
      expect((await look()).equals(seen), 'the same picture without it').toBe(true)
    } finally { await p.context().close() }
  }, 60_000)

// Beneath the other pane each is drawn, and the browser takes it for seen: what goes on by itself had the page at work for it.
test.skipIf(!behaviour)('what goes on for ever in the pane beneath rests: signs, the seconds of a run and of a job', async () => {
  const at = f.demo.thread, typing = setInterval(() => void at.sendTyping().catch(() => {}), 3000)
  await at.sendTyping()
  const job = (await at.send('**A build** \u00b7 running')).id
  const put = await fetch(`${f.origin}/hub/jobs/${at.id}/build`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ label: 'A build', detail: 'linking', message_id: job }) })
  expect(put.status).toBeLessThan(300)
  const p = await f.page(PHONE, {}, { touch: true })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${at.id}`)
    await p.locator('.status-line .working-for').waitFor()
    await p.locator('.job-card .job-fresh', { hasText: 'Running for' }).waitFor()
    // One of the app's signs put in each pane, for one that is there whatever the demo's agents do.
    const sign = (pane: string, name: string) => p.evaluate(([pane, name]) => {
      const el = document.createElement('span')
      el.className = `working-dots ${name}`
      el.innerHTML = '<i></i><i></i><i></i>'
      document.querySelector(`.app > ${pane}`)!.append(el)
    }, [pane, name] as const)
    for (const pane of ['.chat', '.sidebar']) await sign(pane, 'early')
    const goes = (pane: string) => p.evaluate((pane) => {
      const all = document.querySelector(`.app > ${pane}`)!.getAnimations({ subtree: true }).filter((a) => a.effect!.getComputedTiming().iterations === Infinity && !(a.effect as KeyframeEffect).target!.hasAttribute('data-unseen'))
      const on = all.filter((a) => a.playState === 'running').length
      // Paused on its layer, Apple's systems draw the whole screen for it at the full rate (still.ts).
      const held = all.find((a) => (a.playState === 'paused') !== a.effect!.getTiming().easing!.startsWith('steps('))
      if (held) return `${(held as CSSAnimation).animationName} ${held.playState} ${held.effect!.getTiming().easing}`
      return all.length < 3 ? 'none there' : on === all.length ? 'all' : on ? `${on} of ${all.length}` : 'none'
    }, pane)
    const seconds = () => p.evaluate(() => ['.working-for', '.job-card .job-fresh'].map((s) => document.querySelector(`.app > .chat ${s}`)!.textContent!))
    /** How many of the two went on in the time. */
    const counted = async (ms: number) => { const was = await seconds(); await p.waitForTimeout(ms); return (await seconds()).filter((x, i) => x !== was[i]).length }

    await expect.poll(() => goes('.sidebar')).toBe('none')
    expect(await goes('.chat')).toBe('all')
    expect(await counted(2200)).toBe(2)

    await p.locator('.chat-header .menu').first().tap()
    await p.locator('.sidebar.open').waitFor()
    await expect.poll(() => goes('.chat')).toBe('none')
    expect(await goes('.sidebar')).toBe('all')
    // What starts there now rests too.
    await sign('.chat', 'late')
    await expect.poll(() => p.locator('.chat .late > i[data-rests]').count()).toBe(3)
    expect(await counted(2500)).toBe(0)

    // A finger brings the chat: it goes on from the first of it that shows, and rests again if it is let back.
    const old = await seconds()
    const drag = async (px: number) => stroke(p, { x: 330, y: 400 }, 'left', [[12, 16], [30, 32], [60, 48], [px, 64], [px, 400]], true)
    await drag(80)
    await expect.poll(() => goes('.chat')).toBe('all')
    expect(await goes('.sidebar')).toBe('all')
    for (const [i, now] of (await seconds()).entries()) expect(now).not.toBe(old[i])
    await liftOff(p)
    await expect.poll(() => goes('.chat')).toBe('none')
    expect(await p.locator('.sidebar.open').count()).toBe(1)
    const rested = await seconds()
    await p.waitForTimeout(1500)
    expect(await seconds()).toEqual(rested)

    await drag(250)
    await liftOff(p)
    await p.locator('.sidebar.open').waitFor({ state: 'detached' })
    await expect.poll(() => goes('.sidebar')).toBe('none')
    expect(await goes('.chat')).toBe('all')
    expect(await counted(2200)).toBe(2)
    expect(await p.locator('.app > .chat [data-rests]').count()).toBe(0)
  } finally { clearInterval(typing); await p.context().close() }
}, 90_000)

// Said on the pane it would be inherited by all in it, which would be styled anew as he opens a chat or goes Back.
test.skipIf(!behaviour)('no more is styled anew for that than what moves', async () => {
  const p = await chat(PHONE)
  try {
    const ambient = (pane: string) => p.locator(`.app > ${pane}`).evaluate((el) => getComputedStyle(el).getPropertyValue('--ambient').trim())
    expect(await ambient('.sidebar')).not.toBe('paused')
    await p.locator('.chat-header .menu').first().click()
    await p.locator('.sidebar.open').waitFor()
    await p.waitForTimeout(600)
    expect(await ambient('.chat')).not.toBe('paused')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('Back, and a row tapped, move the chat alone', async () => {
  const p = await chat(PHONE)
  try {
    const moved = async (run: () => Promise<unknown>) => {
      await run()
      return p.evaluate(async () => {
        const all = new Set<string>()
        const end = performance.now() + 3000
        while (!('stack' in document.documentElement.dataset) && performance.now() < end) await new Promise((r) => requestAnimationFrame(r))
        while ('stack' in document.documentElement.dataset) {
          for (const el of document.querySelectorAll('.app > *')) {
            if (el.getAnimations().length || (el as HTMLElement).style.transform || (el as HTMLElement).style.willChange) all.add(el.classList[0]!)
          }
          await new Promise((r) => requestAnimationFrame(r))
        }
        return [...all]
      })
    }
    expect(await moved(() => p.locator('.chat-header .menu').first().click())).toEqual(['chat'])
    await p.locator('.sidebar.open').waitFor()
    await p.waitForTimeout(300)
    expect(await moved(() => p.locator(`.sidebar.open [data-nav="${f.demo.website.id}"]`).click())).toEqual(['chat'])
    await expect.poll(() => p.locator('.sidebar.open').count()).toBe(0)
    expect(await left(p)).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a browser\'s keyboard cuts the chat off above it: the list goes aside', async () => {
  const p = await chat(PHONE)
  try {
    await p.evaluate(() => void (document.documentElement.dataset['keyboard'] = 'open'))
    expect(await left(p)).toBeLessThanOrEqual(-390)
  } finally { await p.context().close() }
}, 60_000)

// A chat on its way off lets touches through to the list. Said to all of it at the start, everything in it was styled
// again before the slide's first frame.
test.skipIf(!behaviour)('Back: the first frame does not wait for the whole chat, and then a touch reaches the list through it', async () => {
  const p = await chat(PHONE)
  try {
    const seen = await p.evaluate(async () => {
      const root = document.documentElement, frame = () => new Promise((r) => requestAnimationFrame(r)), said = () => root.hasAttribute('data-nav-pop')
      document.querySelector<HTMLElement>('.chat-header .menu')!.click()
      while (!('stack' in root.dataset)) await frame()
      const first = said(), slides = document.querySelector('.app > .chat')!.getAnimations()
      // Half way, and held there: a busy machine may take its time.
      for (const a of slides) { a.pause(); a.currentTime = Number(a.effect!.getComputedTiming().duration) / 2 }
      for (let i = 0; i < 4; i++) await frame()
      const chat = document.querySelector('.app > .chat')!.getBoundingClientRect().left
      const under = document.elementFromPoint(innerWidth - 20, innerHeight / 2)?.closest('.sidebar, .chat')?.classList[0]
      const then = said()
      for (const a of slides) a.play()
      while ('stack' in root.dataset) await frame()
      return { first, slides: slides.length, chat, then, under, after: said() }
    })
    expect(seen.slides).toBeGreaterThan(0)
    expect(seen.chat).toBeGreaterThan(20)
    expect(seen.chat).toBeLessThan(PHONE.width - 30)
    expect(seen).toMatchObject({ first: false, then: true, under: 'sidebar', after: false })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the app: the list opens and closes with nothing in it set off by that', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await overlayOn(p)
    await p.locator('.chat-history .message').first().waitFor()
    await p.evaluate(() => {
      const w = window as never as { set: string[] }; w.set = []
      document.addEventListener('transitionrun', (e) => { const el = e.target as Element; if (el.closest('.sidebar')) w.set.push(`${el.classList[0]} ${e.propertyName}`) }, true)
    })
    await p.locator('.chat-header .menu').first().click()
    await p.locator('.sidebar.open').waitFor()
    await p.waitForTimeout(400)
    await p.locator(`.sidebar.open [data-nav="${f.demo.website.id}"]`).click()
    await expect.poll(() => p.locator('.sidebar.open').count(), { timeout: 5000 }).toBe(0)
    await p.waitForTimeout(400)
    expect(await p.evaluate(() => (window as never as { set: string[] }).set.filter((x) => x.startsWith('user-panel')))).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

// Room under the last rows holds what he sees where it is as others go (scroll-anchor.ts). Left there out of his sight, he came back to a
// list that ended in an empty band.
test.skipIf(!behaviour)('the list he comes back to ends where its rows end, whatever has gone from it as he left and since', async () => {
  const { website, kimaki, thread } = f.demo, guild = website.guild, group = await guild.channels.create({ name: 'garden', type: 4 })
  const beds: (typeof website)[] = []
  for (let i = 0; i < 18; i++) beds.push(await guild.channels.create({ name: `bed-${i}`, type: 0, parent: group.id }) as typeof website)
  // The sessions a chat is linked with stand under it for as long as it is the open one.
  const own = await beds[17]!.threads.create({ name: 'Glass for the frames' })
  await own.send('Four panes are in.')
  const p = await f.page(PHONE, {}, { touch: true })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await p.route(`**/channels/${own.id}/links`, (r) => r.fulfill({ json: { links: [thread.id, kimaki.id].map((id, i) => ({ id, kind: 'mention', message_id: String(1000 + i), at: Date.now() - i })) } }))
    await f.go(p, `#/c/${own.id}`)
    await p.locator('.chat-history .message').first().waitFor()
    const back = async () => { await p.waitForTimeout(700); await p.locator('.chat-header .menu').first().tap(); await p.locator('.sidebar.open').waitFor(); await p.waitForTimeout(700) }
    const list = p.locator('.sidebar .channel-list'), picks = async (i: number) => { await p.locator('.sidebar .channel', { hasText: `bed-${i}` }).first().tap(); await p.locator('.sidebar.open').waitFor({ state: 'detached' }) }
    /** How much the list has under its last row, and how far it still goes. */
    const ends = () => list.evaluate((el) => ({ under: Math.round(el.getBoundingClientRect().bottom - Math.max(...[...el.querySelectorAll('.channel')].map((row) => row.getBoundingClientRect().bottom))), further: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop) }))
    // (Under a session there are 2 px more than under a channel.)
    const asEver = async (why: string) => { const now = await ends(); expect(now.further, why).toBe(0); expect(Math.abs(now.under - under), `${why}: ${now.under} px under it`).toBeLessThanOrEqual(2) }
    await back()
    await p.locator('.sidebar .link-chip').first().tap()
    await p.waitForTimeout(600)
    const tall = await list.evaluate((el) => { el.scrollTop = el.scrollHeight; return el.scrollHeight })
    await p.waitForTimeout(600)
    const { under } = await ends()
    await picks(16)
    await back()
    expect(await list.evaluate((el) => el.scrollHeight), 'they have gone').toBeLessThan(tall - 60)
    await asEver('as he left')
    await picks(12)
    await p.waitForTimeout(700)
    for (const i of [14, 15, 17]) await beds[i]!.delete()
    await p.locator('.sidebar .channel', { hasText: 'bed-17' }).waitFor({ state: 'detached' })
    await back()
    await asEver('since')
  } finally { await p.context().close() }
}, 90_000)
