// Whatever opens a chat on a phone asks for its messages as the finger goes down, so the chat slides in with them and
// not as grey outlines: the list's rows did, a thread's card in a channel, a link and a panel's rows did not. And the
// chat under a sliding one is drawn with the accent, text size and spacing he chose.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, home = ''
const threads: Record<string, string> = {}
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  const guild = f.demo.kimaki.guild
  const channel = await guild.channels.create({ name: 'harbour', parent: f.demo.kimaki.parentId })
  home = channel.id
  for (const name of ['Carded', 'Linked', 'Listed']) {
    const t = name === 'Carded' ? await (await channel.send('Tides for the week')).startThread({ name }) : await channel.threads.create({ name })
    threads[name] = t.id
    for (let i = 0; i < 12; i++) await t.send(`${name} ${i}`)
  }
  await channel.send(`See <#${threads['Linked']}>`)
}, 90_000)
afterAll(async () => { await f?.stop() })

const ways: Array<[string, string, (p: Page) => Promise<void>, string]> = [
  ['a thread\'s card in its channel', 'Carded', async () => {}, '.chat-history .thread-card'],
  ['a link in a message', 'Linked', async () => {}, '.chat-history .channel-chip'],
  ['a row of the Threads panel', 'Listed', async (p) => { await p.locator('.chat-header .chat-title').first().tap(); await p.locator('.channel-panel').getByRole('tab', { name: 'Threads' }).tap() }, '.panel-thread .thread-open'],
]
for (const [what, name, before, selector] of ways)
  test.skipIf(!behaviour)(`a phone: a finger down on ${what} asks for its chat's messages`, async () => {
    const p = await f.page('phone', {}, { touch: true, ios: true })
    try {
      const asked: string[] = []
      p.on('request', (r) => { const id = /channels\/(\d+)\/messages/.exec(r.url())?.[1]; if (id) asked.push(id) })
      await f.go(p, `#/c/${home}`)
      await p.locator('.chat-history .thread-card').first().waitFor()
      await before(p)
      const row = p.locator(selector).filter({ hasText: name }).first()
      await row.waitFor()
      expect(asked).not.toContain(threads[name])
      await row.dispatchEvent('pointerdown', { pointerType: 'touch', bubbles: true })
      await expect.poll(() => asked).toContain(threads[name])
    } finally { await p.context().close() }
  }, 60_000)

for (const [screen, size, touch] of [['an iPad', { width: 1376, height: 1032 }, true], ['a computer', 'desktop', false]] as const)
  test.skipIf(!behaviour)(`${screen}: a press on a row of the list asks for its chat's messages, the other mouse button for none`, async () => {
    const p = await f.page(size, {}, { touch })
    try {
      const asked: string[] = []
      p.on('request', (r) => { const id = /channels\/(\d+)\/messages/.exec(r.url())?.[1]; if (id) asked.push(id) })
      await f.go(p, `#/c/${home}`)
      await p.locator('.chat-history .thread-card').first().waitFor()
      const row = p.locator(`.sidebar [data-nav="${threads['Listed']}"]`)
      await row.dispatchEvent('pointerdown', { pointerType: 'mouse', button: 2, bubbles: true })
      await p.waitForTimeout(300)
      expect(asked).not.toContain(threads['Listed'])
      await row.dispatchEvent('pointerdown', { pointerType: touch ? 'touch' : 'mouse', bubbles: true })
      await expect.poll(() => asked).toContain(threads['Listed'])
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('a phone: a thread opened from its card slides in with its messages when they come soon', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await p.route(`**/channels/${threads['Carded']}/messages*`, async (route) => { await new Promise((go) => setTimeout(go, 100)); await route.continue() })
    await f.go(p, `#/c/${home}`)
    await p.evaluate((id) => {
      const seen: number[] = []
      Object.assign(window, { seen })
      new MutationObserver((r) => { if (r.some((x) => [...x.addedNodes].some((n) => n instanceof HTMLElement && n.className === 'chat-ghost'))) {
          // The first frame that draws the thread: its messages, or grey outlines.
          const look = () => (location.hash.includes(id!) && document.querySelector('.app > .chat .chat-header')?.textContent?.includes('Carded') ? seen.push([...document.querySelectorAll('.app > .chat .message')].filter((m) => /Carded \d/.test(m.textContent!)).length) : requestAnimationFrame(look))
          requestAnimationFrame(look)
        } }).observe(document.body, { childList: true })
    }, threads['Carded'])
    await p.locator('.chat-history .thread-card').filter({ hasText: 'Carded' }).tap()
    await expect.poll(() => p.evaluate(() => (window as unknown as { seen: number[] }).seen.length)).toBe(1)
    expect(await p.evaluate(() => (window as unknown as { seen: number[] }).seen[0])).toBeGreaterThan(5)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone: the chat under a sliding one keeps the accent, text size and spacing he chose', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${home}`)
    await p.locator('.chat-history .thread-card').first().waitFor()
    await p.evaluate(() => {
      const root = document.documentElement.style
      root.setProperty('--accent', '#12ab34'); root.setProperty('--chat-font', '21px'); root.setProperty('--group-gap', '31px')
      const seen: string[][] = []
      Object.assign(window, { seen })
      new MutationObserver((r) => { for (const n of r.flatMap((x) => [...x.addedNodes])) if (n instanceof HTMLElement && n.className === 'chat-ghost') { const s = getComputedStyle(n); seen.push(['--accent', '--chat-font', '--group-gap'].map((k) => s.getPropertyValue(k).trim())) } }).observe(document.body, { childList: true })
    })
    await p.locator('.chat-history .thread-card').filter({ hasText: 'Carded' }).tap()
    await expect.poll(() => p.evaluate(() => (window as unknown as { seen: string[][] }).seen)).toEqual([['#12ab34', '21px', '31px']])
  } finally { await p.context().close() }
}, 60_000)
