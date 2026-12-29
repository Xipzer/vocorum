// "Copy pass" in the app (web/src/passes.tsx): two whole hubs with a made-up relay between them. The owner copies it from the
// thread's menu; a friend's message with it names the thread; his question stands whole at the thread's end and waits for a press.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, still, type Fold, type Size } from './fold-kit.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'
import { fakeEngine, fakeModel, fakeRelay, passFolders } from './pass-kit.ts'
import { allOfIt } from './thread-menu.ts'

const check = test.skipIf(!ready)
const folders = passFolders()
let f: Fold, relay: Awaited<ReturnType<typeof fakeRelay>>, mia: Awaited<ReturnType<typeof startTestHub>>, hers: TestDevice, chat = ''
let bot = '', count = 0
beforeAll(async () => {
  if (!ready) return
  relay = await fakeRelay()
  ;[f, mia] = await Promise.all([startFold(), startTestHub({ extensions: [] })])
  hers = await pairedDevice(mia.hub)
  await mia.hub.twin.prisma.user.update({ where: { id: mia.config.ownerUserId }, data: { globalName: 'Mia' } })
  const minted = await mia.hub.store.addBot('laptop')
  await mia.hub.store.setBotGuilds('laptop', [mia.config.guildId])
  await mia.hub.reload()
  bot = `${minted.clientId}:${minted.secret}`
  const api = async (url: string, json: object) => (await fetch(`${mia.hub.localUrl}/api/v10${url}`, { method: 'POST', headers: { authorization: `Bot ${bot}`, 'content-type': 'application/json' }, body: JSON.stringify(json) })).json() as Promise<{ id: string }>
  const area = await api(`/guilds/${mia.config.guildId}/channels`, { name: 'Kimaki laptop', type: 4 }), channel = await api(`/guilds/${mia.config.guildId}/channels`, { name: 'garden', type: 0, parent_id: area.id })
  chat = (await api(`/channels/${channel.id}/threads`, { name: 'Garden page', type: 11 })).id
  await api(`/channels/${chat}/messages`, { content: 'here' })
  await waitFor(async () => (await mia.hub.inbox.machineIn(chat)).machine === 'laptop')
  // Both Kimakis are new enough to ask another thread.
  for (const [hub, name] of [[f.hub, (await f.hub.inbox.machineIn(f.demo.thread.id)).machine!], [mia.hub, 'laptop']] as const) {
    await hub.inbox.hello(name, 'none', ['delivery-v1', 'relay-v1', 'questions-v1'])
    await hub.questions.hello(name, ['questions-v1'])
    hub.options.config.passes = { relays: [relay.url] }
    hub.passes.door = folders.dir
    await hub.passes.start()
    expect(hub.passes.on).toBe(true)
  }
}, 120_000)
afterAll(async () => { await f?.stop(); await mia?.cleanup(); await relay?.stop(); folders.clean() })

async function open(size: Size, at: string) {
  const p = await f.page(size, { theme: process.env['FOLD_LIGHT'] ? 'light' : 'vocorum' }, size === 'desktop' ? {} : { touch: true, ios: true })
  // What was copied, whichever way the page did it.
  await p.addInitScript(() => {
    const w = window as unknown as { copied: string }
    w.copied = ''
    navigator.clipboard.write = async (items) => { w.copied = await (await items[0]!.getType('text/plain')).text() }
    navigator.clipboard.writeText = async (text) => { w.copied = text }
  })
  await f.go(p, at)
  if (at !== '#/channels') await p.locator('.chat-history .message').first().waitFor()
  return p
}
const copied = (p: Page) => p.evaluate(() => (window as unknown as { copied: string }).copied)
const threadMenu = async (p: Page, size: Size) => {
  if (size === 'desktop') await p.locator(`.sidebar [data-nav="${f.demo.thread.id}"]`).first().click({ button: 'right' })
  else await p.locator(`.sidebar [data-nav="${f.demo.thread.id}"]`).first().dispatchEvent('contextmenu')
}
const send = async (content: string) => { const r = await hers.fetch(`/client/channels/${chat}/messages`, { method: 'POST', json: { content, nonce: `n${++count}`, enforce_nonce: true } }); return { status: r.status, body: (await r.json()) as { content: string; error?: string } } }

check('on a computer: copied from the menu, taken by a friend, his question waits, and the answer goes out by a press', async () => {
  const p = await open('desktop', `#/c/${f.demo.thread.id}`)
  await threadMenu(p, 'desktop')
  await still(p, 'pass-menu-desktop')
  await p.getByRole('menuitem', { name: 'Copy pass' }).click()
  // The thread is open and its line in sight: the notice is one word, and the line has the rest.
  await p.getByText('Pass copied', { exact: true }).waitFor()
  expect(await p.locator('.snackbar').getByRole('button', { name: 'Change' }).count()).toBe(0)
  const link = await copied(p)
  expect(link).toMatch(/^A pass to one of my agents\. [^]+\n\nvocorum-pass:[\w-]+$/)
  await p.getByText('A pass for this thread is out.').waitFor()
  await still(p, 'pass-copied-desktop')
  const sent = await send(`go talk to this one: ${link}`)
  expect(sent.status).toBe(200)
  const id = /<#(\d+)>/.exec(sent.body.content)![1]!
  await p.locator('.pass-row', { hasText: 'Mia’s agent may read this thread until' }).waitFor()
  const words = 'How long does the sign-in link live?\n<b>And</b> what does somebody see who opens an old one? <@1> https://example.com'
  const asked = await fetch(`${mia.hub.localUrl}/hub/questions`, { method: 'POST', headers: { authorization: `Bot ${bot}`, 'content-type': 'application/json' }, body: JSON.stringify({ key: 'key-one-aaaa', from: chat, to: id, text: words }) })
  expect(asked.status).toBe(200)
  const card = p.getByRole('region', { name: 'A question from Mia' })
  await card.waitFor()
  // Whole, and as it was written: nothing in it is drawn.
  expect(await card.locator('.pass-words').innerText()).toBe(words)
  expect(await card.locator('.pass-words *').count()).toBe(0)
  await still(p, 'pass-question-desktop')
  await card.getByRole('button', { name: 'Answer myself' }).click()
  expect(await card.getByRole('textbox').evaluate((el) => el === document.activeElement)).toBe(true)
  await card.getByRole('button', { name: 'Send to Mia' }).waitFor()
  const under = async () => (await card.boundingBox())!.y + (await card.boundingBox())!.height - (await p.locator('.composer').boundingBox())!.y
  await expect.poll(under).toBeLessThanOrEqual(-24)
  await card.getByRole('textbox').fill('One hour. Then it says so and offers a new one.')
  await still(p, 'pass-answer-desktop')
  // Refused: what he wrote is there still, also after a look at another chat.
  const refuse = '**/client/pass-questions/*'
  await p.route(refuse, (r) => r.fulfill({ status: 403, json: { error: 'Not now' } }))
  await card.getByRole('button', { name: 'Send to Mia' }).click()
  await p.getByText('That did not reach the hub.').first().waitFor()
  await p.unroute(refuse)
  await f.go(p, `#/c/${f.demo.website.id}`)
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await card.getByRole('button', { name: 'Answer myself' }).click()
  expect(await card.getByRole('textbox').inputValue()).toBe('One hour. Then it says so and offers a new one.')
  await card.getByRole('button', { name: 'Send to Mia' }).click()
  await card.waitFor({ state: 'detached' })
  await waitFor(async () => (await mia.hub.twin.prisma.message.findMany({ where: { channelId: chat } })).some((m) => m.content.includes('One hour. Then it says so')), { timeout: 30_000 })
  // The second one goes to the agent here, by his press: its line in the thread names who asks, and leads nowhere.
  await fetch(`${mia.hub.localUrl}/hub/questions`, { method: 'POST', headers: { authorization: `Bot ${bot}`, 'content-type': 'application/json' }, body: JSON.stringify({ key: 'key-two-aaaa', from: chat, to: id, text: 'And who may open it?' }) })
  await card.getByRole('button', { name: 'Let my agent answer' }).click()
  const line = p.locator('.message', { has: p.locator('.message-body > .steps', { hasText: /^Mia/ }) })
  await line.waitFor()
  expect(await line.locator('.steps .what').textContent()).toBe('And who may open it?')
  await line.locator('.steps').click()
  await line.locator('.relayed', { hasText: 'And who may open it?' }).waitFor()
  expect(await line.locator('a').count()).toBe(0)
  await still(p, 'pass-laid-desktop')
  await p.locator('.pass-row').getByRole('button', { name: 'End' }).click()
  await p.locator('.pass-row').waitFor({ state: 'detached' })
  await p.context().close()
}, 90_000)

for (const size of ['desktop', 'phone'] as const) check(`a talk he is not needed for is one quiet line (${size})`, async () => {
  const model = await fakeModel(), at = `#/c/${f.demo.thread.id}`
  const his = await pairedDevice(f.hub)
  model.say = async (words) => { const q = words.split('The question:').at(-1)!; return q.includes('How long') ? `Sixty minutes (${size}).` : q.includes('Two people') ? `Yes, each with a link of their own (${size}).` : 'PASS_ON' }
  f.hub.options.config.passes = { relays: [relay.url], answers: { url: model.url, model: 'made-up' } }
  const made = (await his.json(`/client/channels/${f.demo.thread.id}/passes`, { method: 'POST', json: { sure: true } })) as { pass: { id: string }; link: string }
  const id = /<#(\d+)>/.exec((await send(`go talk to this one: ${made.link}`)).body.content)![1]!, asks = (text: string) => fetch(`${mia.hub.localUrl}/hub/questions`, { method: 'POST', headers: { authorization: `Bot ${bot}`, 'content-type': 'application/json' }, body: JSON.stringify({ key: `key-${++count}-aaaa`, from: chat, to: id, text }) })
  const p = await open(size, at)
  await p.locator('.pass-row').getByRole('button', { name: 'Change' }).click()
  await p.getByRole('menuitemcheckbox', { name: /Answers by Itself/ }).waitFor()
  await still(p, `pass-by-itself-${size}`)
  await p.getByRole('menuitemcheckbox', { name: /Answers by Itself/ }).click()
  await waitFor(async () => ((await his.json('/client/passes')) as { passes: Array<{ id: string; by_itself: boolean }> }).passes.find((x) => x.id === made.pass.id)!.by_itself)
  const heard = (words: string) => waitFor(async () => (await mia.hub.twin.prisma.message.findMany({ where: { channelId: chat } })).some((m) => m.content.includes(words)), { timeout: 30_000 })
  await asks('How long does the sign-in link live?')
  await heard(`Sixty minutes (${size})`)
  await asks('Two people at once, does that work?')
  await heard(`link of their own (${size})`)
  const line = p.locator('.pass-talk .steps')
  await p.locator('.pass-talk', { hasText: '2 questions' }).waitFor()
  expect([await line.count(), await p.locator('.pass-question').count(), (await line.boundingBox())!.height <= 24]).toEqual([1, 0, true])
  await still(p, `pass-talk-${size}`)
  await line.click()
  await p.locator('.pass-told', { hasText: 'Yes, each with a link of their own' }).waitFor()
  await still(p, `pass-talk-open-${size}`)
  // What the thread does not say comes to him.
  await asks('Shall we ship it on Monday?')
  await p.getByRole('region', { name: 'A question from Mia' }).getByText('This thread doesn’t say it.').waitFor()
  await his.fetch(`/client/passes/${made.pass.id}`, { method: 'DELETE' })
  await p.context().close()
  f.hub.options.config.passes = { relays: [relay.url] }
  await model.stop()
}, 90_000)

check('on a phone: Change moves its end', async () => {
  const p = await open('phone', '#/channels')
  await threadMenu(p, 'phone')
  await allOfIt(p)
  await p.getByRole('menuitem', { name: 'Copy pass' }).click()
  await p.getByText('Pass copied. Only this thread.').waitFor()
  await f.go(p, `#/c/${f.demo.thread.id}`)
  const line = p.locator('.pass-row', { hasText: 'A pass for this thread is out.' })
  await line.waitFor()
  await line.getByRole('button', { name: 'Change' }).click()
  const chosen = async () => (await p.getByRole('menuitemradio', { checked: true }).allInnerTexts()).map((t) => t.trim())
  expect(await chosen()).toEqual(['After a day', 'After a day'])
  await still(p, 'pass-change-phone')
  await p.getByRole('menuitemradio', { name: 'After 7 days' }).click()
  await waitFor(async () => { const [pass] = [...(f.hub.passes as unknown as { passes: Map<string, { madeAt: number; endsAt: number; endedAt: number | null }> }).passes.values()].filter((x) => !x.endedAt); return pass!.endsAt - pass!.madeAt === 7 * 24 * 60 * 60_000 })
  await still(p, 'pass-line-phone')
  // Unused for a day: the line names the day too. Taken back with one tap, where it was copied.
  await line.getByRole('button', { name: 'Change' }).click()
  await p.getByRole('menuitemradio', { name: 'After a day' }).first().click()
  await p.locator('.pass-row', { hasText: /lasts until (Mon|Tue|Wed|Thu|Fri|Sat|Sun)/ }).waitFor()
  await line.getByRole('button', { name: 'End' }).click()
  await line.waitFor({ state: 'detached' })
  expect([...(f.hub.passes as unknown as { passes: Map<string, { endedAt: number | null }> }).passes.values()].every((x) => x.endedAt)).toBe(true)
  await p.context().close()
}, 90_000)

check('the list that could not be read says so, and comes by itself once the hub is back', async () => {
  const p = await f.page('desktop')
  let away = true
  await p.route('**/client/passes', (r) => (away ? r.fulfill({ status: 503, json: { error: 'busy' } }) : r.fallback()))
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.getByRole('button', { name: 'Open settings' }).first().click()
  await p.getByRole('dialog').getByRole('button', { name: 'Passes', exact: true }).click()
  await p.getByText("Couldn't load your passes.").waitFor()
  away = false
  await p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
  await p.getByRole('switch', { name: 'Passes' }).waitFor()
  await p.context().close()
}, 60_000)

check('a model is lent from Settings: copied once, and its row says who uses it and how long', async () => {
  const engine = await fakeEngine(), config = f.hub.options.config.passes!
  config.model = { url: engine.url, model: 'made-up', name: 'big model', quiet: 0.2 }
  await f.hub.passes.stop(); await f.hub.passes.start()
  try {
    for (const size of ['desktop', 'phone'] as const) {
      const p = await open(size, size === 'desktop' ? `#/c/${f.demo.thread.id}` : '#/channels')
      if (size === 'desktop') { await p.getByRole('button', { name: 'Open settings' }).first().click(); await p.locator('.settings-nav-item').filter({ hasText: /^Passes$/ }).click() }
      else { await p.locator('.user-panel-me').tap(); await p.locator('.profile-dock button').tap(); await p.locator('.settings-phone-row').filter({ hasText: /^Passes$/ }).tap() }
      if (size === 'desktop') {
        await p.getByRole('button', { name: 'Copy pass' }).click()
        await p.getByText('Pass copied. Send it to one friend.').waitFor()
        const passes = f.hub.passes as any, [pass] = [...passes.passes.values()].filter((x: any) => x.kind)
        await p.getByText(/^Not used yet\. It lasts until/).waitFor()
        await still(p, 'model-lent-new-desktop')
        // What the clipboard holds, pasted by her.
        const text = await p.evaluate(() => (window as unknown as { copied: string }).copied)
        expect(text).toContain('A pass to my own model.')
        expect((await hers.fetch(`/client/channels/${chat}/messages`, { method: 'POST', json: { content: text, nonce: 'model-1', enforce_nonce: true } })).status).toBe(200)
        await p.getByText('Lent to Mia. Today 0 of 30 minutes').waitFor()
        await passes.turn(pass.id, () => passes.spend(pass.id, { ms: 11.4 * 60_000, asked: 3, in: 9, out: 9 }))
      }
      await p.getByText('Lent to Mia. Today 12 of 30 minutes').waitFor()
      await still(p, `model-lent-${size}`)
      await p.context().close()
    }
  } finally { config.model = null; await engine.stop() }
}, 90_000)

check('a friend’s model: pasted it is a line that says how it is chosen, and Settings has it with Stop', async () => {
  const engine = await fakeEngine(), config = mia.hub.options.config.passes!
  config.model = { url: engine.url, model: 'made-up', name: 'big model', quiet: 0.2 }
  await mia.hub.passes.stop(); await mia.hub.passes.start()
  try {
    const { text } = (await (await hers.fetch('/client/passes/model', { method: 'POST', json: {} })).json()) as { text: string }
    const p = await open('phone', `#/c/${f.demo.thread.id}`)
    await p.locator('.composer textarea').fill(text)
    await still(p, 'model-friend-paste-phone')
    await p.getByRole('button', { name: /^Send/ }).first().tap()
    const line = p.locator('.message', { hasText: 'Mia’s big model (lent by a friend, choose it with /model). Nothing to do here.' })
    await line.first().waitFor()
    expect(await p.locator('.chat-history').innerText()).not.toContain('vocorum-pass:')
    await still(p, 'model-friend-chat-phone')
    await p.context().close()
    const s = await open('phone', '#/channels')
    await s.locator('.user-panel-me').tap(); await s.locator('.profile-dock button').tap(); await s.locator('.settings-phone-row').filter({ hasText: /^Passes$/ }).tap()
    await s.getByText('Mia’s big model', { exact: true }).waitFor()
    await s.getByText('What they send goes to Mia’s computer.').waitFor()
    await still(s, 'model-friend-settings-phone')
    await s.getByRole('button', { name: 'Stop' }).tap()
    await waitFor(() => [...(mia.hub.passes as any).passes.values()].filter((x: any) => x.kind).every((x: any) => x.why === 'left'))
    await s.context().close()
  } finally { config.model = null; await engine.stop() }
}, 90_000)

check('Settings lists it, and switching passes off ends it', async () => {
  const p = await open('desktop', `#/c/${f.demo.thread.id}`)
  await p.getByRole('button', { name: 'Open settings' }).first().click()
  await p.getByRole('button', { name: 'Passes', exact: true }).click()
  await p.getByRole('switch', { name: 'Passes' }).waitFor()
  await still(p, 'pass-settings-desktop')
  await p.getByRole('switch', { name: 'Passes' }).click()
  await p.getByText('Off. All passes have ended.').waitFor()
  expect(f.hub.passes.on).toBe(false)
  await p.getByRole('switch', { name: 'Passes' }).click()
  await waitFor(() => f.hub.passes.on)
  await p.context().close()
}, 90_000)

check('the friend’s side: the message names the thread, and Stop ends it for both', async () => {
  // Her own page, with the pass of a made-up friend: the owner here pastes one that Mia made.
  const owner = await hers.fetch(`/client/channels/${chat}/passes`, { method: 'POST', json: {} }), { link } = (await owner.json()) as { link: string }
  const p = await open('desktop', `#/c/${f.demo.thread.id}`)
  await p.locator('.composer textarea').fill(`ask him ${link}`)
  await p.keyboard.press('Enter')
  const said = p.locator('.message .mention', { hasText: 'Garden page, at Mia’s' })
  await said.first().waitFor()
  // It leads nowhere here, so it is not in the colour of a thread that opens.
  expect(await said.first().evaluate((el) => el.matches('.muted-mention'))).toBe(true)
  expect(await p.locator('.chat-history').innerText()).not.toContain('vocorum-pass:')
  await p.locator('.pass-row', { hasText: 'Your agent here may read and ask Garden page, at Mia’s' }).waitFor()
  await still(p, 'pass-friend-desktop')
  await p.locator('.pass-row').getByRole('button', { name: 'Stop' }).click()
  await p.locator('.pass-row').waitFor({ state: 'detached' })
  await waitFor(async () => ((await hers.json('/client/passes')) as { passes: Array<{ why: string }> }).passes[0]!.why === 'left')
  await p.context().close()
}, 90_000)
