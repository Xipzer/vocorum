// A row is trusted only while the page could hear its changes (web/src/store.ts `unsure`). Back
// from where it could not (the app started again on the page the device kept, or the hub was out
// of reach), every row it holds is asked for again and drawn as the hub has it now: buttons a bot
// took off, a corrected text, a reaction taken back, a message deleted, also more than a page back,
// where the newest page does not reach. Until the hub has answered, such a row's controls take no
// press: one made at once is held and then goes through or is dropped with words, and they are
// drawn as waiting only if the answer takes longer than a moment. A change heard while the chat is
// not on screen reaches the page the device keeps. A read on its way does not put back a row an
// event changed meanwhile.
//
// Seen 19 Dec on an iPhone: two buttons still drawn 70 s after another device had pressed one; the
// app had started anew on its kept page and 59 messages had followed the buttons.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Message as BotMessage, ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, MODES, ready, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // As Kimaki answers a click on its buttons: the message edited to one line a moment after the
  // click is acknowledged. The demo bot acknowledges a `board:` click itself and does no more.
  f.demo.bot.on('interactionCreate', (i) => {
    if (!i.isButton() || !i.customId.startsWith('board:ask:')) return
    void (async () => {
      await new Promise((r) => setTimeout(r, 300))
      await i.message.edit({ content: `-# clicked "${'label' in i.component ? i.component.label : ''}"`, components: [] }).catch(() => {})
    })()
  })
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const DELETE = 'Delete it now', KEEP = 'Keep it, I will check it'
const GREEN = 'The build is green.', RED = 'Correction: the build is RED.'
const GONE = 'These buttons are no longer active.'
let made = 0
// The question with its buttons as a bot may put it: in the content, in a Components V2 text
// display, or in an embed.
type Asked = 'content' | 'v2' | 'embed'
const ASKING = 'Delete the voice note?'
function asking(how: Asked, question: string, ids: string[], disabled = false) {
  const buttons = { type: 1, components: [{ type: 2, style: 4, label: DELETE, custom_id: ids[0], disabled }, { type: 2, style: 2, label: KEEP, custom_id: ids[1], disabled }] }
  if (how === 'v2') return { flags: 1 << 15, components: [{ type: 17, components: [{ type: 10, content: question }, buttons] }] }
  if (how === 'embed') return { content: '', embeds: [{ title: 'Cleanup', description: question }], components: [buttons] }
  return { content: question, components: [buttons] }
}
// A chat with one row of each kind, a few rows after them.
async function chat(how: Asked = 'content') {
  const n = ++made
  const thread = await f.demo.kimaki.threads.create({ name: `Rows ${n}` })
  await thread.send('Earlier.')
  const text = await thread.send(GREEN)
  const ids = [`board:ask:${n}:0`, `board:ask:${n}:1`]
  const ask = await thread.send(asking(how, ASKING, ids) as never)
  const doomed = await thread.send('This one goes.')
  const liked = await thread.send('A reaction stands under this.')
  await liked.react('👍')
  await say(thread, 2, 'After')
  return { thread, text, ask, doomed, liked, ids }
}
type Chat = Awaited<ReturnType<typeof chat>>
async function say(thread: ThreadChannel, count: number, word: string) {
  let last: BotMessage | undefined
  for (let i = 0; i < count; i++) last = await thread.send(`${word} ${i}.`)
  return last!
}
// Each kind of change, made where this page cannot hear it; then more than a page of messages.
async function change({ thread, text, ask, doomed, liked }: Chat, newer: number) {
  await text.edit(RED)
  await ask.edit({ content: '-# dismissed', components: [] })
  await doomed.delete()
  // The bot takes its own reaction back (the twin has no route to clear them all).
  await liked.reactions.resolve('👍')!.users.remove()
  return newer ? say(thread, newer, 'Meanwhile') : undefined
}
const row = (p: Page, m: BotMessage) => p.locator(`#m-${m.id}`)
const button = (p: Page, m: BotMessage, name = DELETE) => row(p, m).getByRole('button', { name })
// Every row as the hub has it now.
async function asTheHubHasThem(p: Page, { text, ask, doomed, liked }: Chat) {
  await expect.poll(() => row(p, text).innerText(), { timeout: 12_000 }).toContain(RED)
  await expect.poll(() => button(p, ask).count()).toBe(0)
  expect(await row(p, ask).innerText()).toContain('dismissed')
  await expect.poll(() => row(p, doomed).count()).toBe(0)
  await expect.poll(() => row(p, liked).locator('.reaction:not(.add)').count()).toBe(0)
}
const drawn = async (p: Page, { text, ask, doomed, liked }: Chat) => {
  await button(p, ask).waitFor()
  await row(p, text).waitFor()
  await row(p, doomed).waitFor()
  await row(p, liked).locator('.reaction:not(.add)').waitFor()
}
// What this device keeps of a chat (web/src/message-cache.ts), read from where it is kept.
const kept = (p: Page, channelId: string) => p.evaluate((channelId) => new Promise<Array<{ id: string; content: string; components?: unknown[]; reactions_summary?: unknown[] }>>((resolve) => {
  const open = indexedDB.open('vocorum-messages')
  open.onerror = () => resolve([])
  open.onsuccess = () => {
    const db = open.result
    if (!db.objectStoreNames.contains('pages')) { db.close(); return resolve([]) }
    const all = db.transaction('pages').objectStore('pages').getAll()
    all.onerror = () => { db.close(); resolve([]) }
    all.onsuccess = () => { db.close(); resolve((all.result as Array<{ channelId: string; messages: never[] }>).find((e) => e.channelId === channelId)?.messages ?? []) }
  }
}), channelId)

for (const [name, mode] of MODES) {
  const open = async (id: string) => {
    const p = await f.page('phone', {}, { touch: true, ...mode })
    const gap = await hubGap(f, p, mode.ios)
    await f.go(p, `#/c/${id}`)
    return { p, gap }
  }

  test.skipIf(!behaviour)(`in ${name}: started again on the page the device kept, rows more than a page back are drawn as the hub has them now`, async () => {
    const c = await chat()
    const { p } = await open(c.thread.id)
    try {
      await drawn(p, c)
      await expect.poll(async () => (await kept(p, c.thread.id)).length, { timeout: 8000 }).toBeGreaterThan(0)
      // The app closed: nothing hears what follows.
      await p.goto('about:blank')
      const last = await change(c, 60)
      await f.go(p, `#/c/${c.thread.id}`)
      await row(p, last!).waitFor({ state: 'attached', timeout: 20_000 })
      await asTheHubHasThem(p, c)
    } finally {
      await p.context().close()
    }
  }, 120_000)

  test.skipIf(!behaviour)(`in ${name}: after the hub was out of reach, rows more than a page back are drawn as the hub has them now`, async () => {
    const c = await chat()
    const { p, gap } = await open(c.thread.id)
    try {
      await drawn(p, c)
      await gap.away()
      const last = await change(c, 60)
      await gap.back()
      await row(p, last!).waitFor({ state: 'attached', timeout: 20_000 })
      await asTheHubHasThem(p, c)
    } finally {
      await p.context().close()
    }
  }, 120_000)
}

test.skipIf(!behaviour)('a change heard while the chat is not on screen reaches the page the device keeps of it', async () => {
  const c = await chat()
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${c.thread.id}`)
    await drawn(p, c)
    await expect.poll(async () => (await kept(p, c.thread.id)).find((m) => m.id === c.text.id)?.content, { timeout: 8000 }).toBe(GREEN)
    // Another chat on screen: this one is heard, not shown.
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.messages .message').last().waitFor()
    await change(c, 0)
    await expect.poll(async () => (await kept(p, c.thread.id)).find((m) => m.id === c.text.id)?.content, { timeout: 8000 }).toBe(RED)
    const page = await kept(p, c.thread.id)
    expect(page.find((m) => m.id === c.ask.id)).toMatchObject({ content: '-# dismissed' })
    expect(page.find((m) => m.id === c.ask.id)?.components ?? []).toEqual([])
    expect(page.some((m) => m.id === c.doomed.id)).toBe(false)
    expect(page.find((m) => m.id === c.liked.id)?.reactions_summary ?? []).toEqual([])
  } finally {
    await p.context().close()
  }
}, 120_000)

test.skipIf(!behaviour)('a read on its way does not put back a row an event changed meanwhile', async () => {
  const c = await chat()
  const p = await f.page('phone', {}, { touch: true })
  try {
    const gap = await hubGap(f, p, false)
    // The chat's history reads are answered by the hub and then held here, on their way back.
    let asked = () => {}, release = () => {}
    const read = new Promise<void>((r) => (asked = r)), held = new Promise<void>((r) => (release = r))
    let hold = false
    await p.route(`**/client/channels/${c.thread.id}/messages?*`, async (route) => {
      if (!hold) return route.continue()
      const response = await route.fetch()
      asked()
      await held
      await route.fulfill({ response })
    })
    await f.go(p, `#/c/${c.thread.id}`)
    await drawn(p, c)
    await gap.away()
    hold = true
    await gap.back()
    // The catch-up's page was read by the hub: the text is corrected after that, and heard live.
    await read
    await c.text.edit(RED)
    await expect.poll(() => row(p, c.text).innerText(), { timeout: 8000 }).toContain(RED)
    await c.doomed.delete()
    await expect.poll(() => row(p, c.doomed).count()).toBe(0)
    hold = false
    release()
    // The page that was read before both lands now: the later word stands.
    await p.waitForTimeout(1500)
    expect(await row(p, c.text).innerText()).toContain(RED)
    expect(await row(p, c.doomed).count()).toBe(0)
  } finally {
    await p.context().close()
  }
}, 120_000)

test.skipIf(!behaviour)('the newest row, changed while the chat\'s first read was on its way, is asked for again and its buttons stay pressable', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Rows newest' })
  await thread.send('Earlier.')
  const ask = await thread.send({ content: 'Delete the voice note?', components: [{ type: 1, components: [{ type: 2, style: 4, label: DELETE, custom_id: 'board:ask:newest:0' }] }] } as never)
  const p = await f.page('phone', {}, { touch: true })
  try {
    let asked = () => {}, release = () => {}
    const read = new Promise<void>((r) => (asked = r)), held = new Promise<void>((r) => (release = r))
    // Every read of the chat's history, answered by the hub and held here until the edit is heard.
    let holding = true
    await p.route(`**/client/channels/${thread.id}/messages?*`, async (route) => {
      if (!holding) return route.continue()
      const response = await route.fetch()
      asked()
      await held
      await route.fulfill({ response })
    })
    await f.go(p, `#/c/${thread.id}`)
    await read
    // Heard while the page has no rows of the chat yet: the read that lands after it says otherwise.
    await ask.edit({ content: 'Delete the voice note? Still asking.' } as never)
    await p.waitForTimeout(500)
    holding = false
    release()
    await expect.poll(() => row(p, ask).innerText(), { timeout: 8000 }).toContain('Still asking')
    // Known again, not held in doubt: pressable well past the moment a row in doubt waits.
    await p.waitForTimeout(1200)
    expect(await button(p, ask).isDisabled()).toBe(false)
    await expect.poll(async () => (await kept(p, thread.id)).find((m) => m.id === ask.id)?.content, { timeout: 8000 }).toBe('Delete the voice note? Still asking.')
  } finally {
    await p.context().close()
  }
}, 120_000)

// The row's first button from its first frame: when it was first drawn and when it was first drawn
// disabled, on the page's own clock; `press` presses it in the frame it is first drawn.
type Seen = { drawn: number | null; disabled: number | null }
const watch = (p: Page, id: string, press: boolean) => p.addInitScript(([id, press]) => {
  const seen: Seen = { drawn: null, disabled: null }
  ;(window as unknown as { seen: Seen }).seen = seen
  const look = () => {
    const b = document.querySelector<HTMLButtonElement>(`#m-${id} .action-row button`)
    if (!b) return
    if (seen.drawn === null) { seen.drawn = performance.now(); if (press) b.click() }
    if (seen.disabled === null && b.disabled && !b.classList.contains('busy')) seen.disabled = performance.now()
  }
  new MutationObserver(look).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] })
}, [id, press] as const)
const seen = (p: Page) => p.evaluate(() => (window as unknown as { seen: Seen }).seen)

// What became of the buttons while the app was closed: nothing; taken off; left on but disabled (an
// answer given on another device); left on, the same ids, under another question, asked in the
// content, in a Components V2 text display or in an embed.
const BECAME = {
  still: 'goes through: the buttons are still there',
  gone: 'is dropped with words: the buttons are gone',
  disabled: 'is dropped with words: the buttons are there but disabled',
  question: 'is dropped with words: the same buttons ask another question',
  v2: 'is dropped with words: the same buttons ask another question in a V2 text display',
  embed: 'is dropped with words: the same buttons ask another question in an embed',
} as const
for (const [became, title] of Object.entries(BECAME) as Array<[keyof typeof BECAME, string]>) {
  const still = became === 'still'
  const how: Asked = became === 'v2' || became === 'embed' ? became : 'content'
  test.skipIf(!behaviour)(`a press on buttons drawn from the kept page is held until the hub has answered, then ${title}`, async () => {
    const c = await chat(how)
    const p = await f.page('phone', {}, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${c.thread.id}`)
      await drawn(p, c)
      await expect.poll(async () => (await kept(p, c.thread.id)).length, { timeout: 8000 }).toBeGreaterThan(0)
      await p.goto('about:blank')
      const ids = c.ids
      if (became === 'gone') await c.ask.edit({ content: '-# dismissed', components: [] })
      if (became === 'disabled') await c.ask.edit(asking(how, `${ASKING} (answered: Keep)`, ids, true) as never)
      if (became === 'question' || became === 'v2' || became === 'embed') await c.ask.edit(asking(how, 'Delete the WHOLE THREAD and its files?', ids) as never)
      const last = await say(c.thread, 60, 'Meanwhile')
      // The hub is slow with this chat's history: a second before anything of it comes back.
      let release = () => {}
      const held = new Promise<void>((r) => (release = r))
      await p.route(`**/client/channels/${c.thread.id}/messages?*`, async (route) => { await held; await route.continue() })
      const presses: string[] = []
      p.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/client/interactions')) presses.push(r.postData() ?? '') })
      await watch(p, c.ask.id, true)
      await f.go(p, `#/c/${c.thread.id}`)
      // Pressed in its first frame: the press waits, as for the bot, and nothing is sent.
      await row(p, c.ask).locator('.button-dots').waitFor()
      await p.waitForTimeout(900)
      expect(presses).toEqual([])
      // Not a blink at the start: drawn as live for the first moment, as waiting only from then on.
      const other = button(p, c.ask, KEEP)
      expect(await other.isDisabled()).toBe(true)
      const first = await seen(p)
      expect(first.drawn).not.toBeNull()
      release()
      await row(p, last).waitFor({ state: 'attached', timeout: 20_000 })
      if (still) {
        // The hub has the buttons still: the press goes through, once, and the bot answers it.
        await expect.poll(() => presses.length, { timeout: 8000 }).toBe(1)
        await row(p, c.ask).locator('.clicked-marker').waitFor()
      } else {
        // Not what he pressed any more: said under the row, which is drawn as it now is, and the
        // press never reaches the bot.
        await expect.poll(() => row(p, c.ask).locator('.interaction-failed.gone').innerText().catch(() => ''), { timeout: 8000 }).toBe(GONE)
        if (became === 'gone') expect(await button(p, c.ask).count()).toBe(0)
        if (became === 'disabled') expect(await button(p, c.ask).isDisabled()).toBe(true)
        expect(await row(p, c.ask).innerText()).toContain(became === 'gone' ? 'dismissed' : became === 'disabled' ? 'answered: Keep' : 'WHOLE THREAD')
        await p.waitForTimeout(1000)
        expect(presses).toEqual([])
      }
    } finally {
      await p.context().close()
    }
  }, 120_000)
}

test.skipIf(!behaviour)('buttons drawn from the kept page are drawn as live for the first moment and as waiting only if the hub takes longer; pressable again once it has answered', async () => {
  const c = await chat()
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${c.thread.id}`)
    await drawn(p, c)
    await expect.poll(async () => (await kept(p, c.thread.id)).length, { timeout: 8000 }).toBeGreaterThan(0)
    await p.goto('about:blank')
    const last = await say(c.thread, 60, 'Meanwhile')
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    await p.route(`**/client/channels/${c.thread.id}/messages?*`, async (route) => { await held; await route.continue() })
    await watch(p, c.ask.id, false)
    await f.go(p, `#/c/${c.thread.id}`)
    await expect.poll(() => button(p, c.ask).isDisabled(), { timeout: 8000 }).toBe(true)
    expect(await button(p, c.ask, KEEP).isDisabled()).toBe(true)
    const at = await seen(p)
    // On the page's clock: drawn as waiting only 300 ms after the chat was first rendered, which on a
    // loaded machine can be well before its first frame is seen here. The bound is set for that: no
    // blink at the start, not the exact moment.
    expect(at.disabled! - at.drawn!).toBeGreaterThanOrEqual(150)
    release()
    await row(p, last).waitFor({ state: 'attached', timeout: 20_000 })
    await expect.poll(() => button(p, c.ask).isDisabled(), { timeout: 8000 }).toBe(false)
    await button(p, c.ask).click()
    await row(p, c.ask).locator('.clicked-marker').waitFor()
  } finally {
    await p.context().close()
  }
}, 120_000)
