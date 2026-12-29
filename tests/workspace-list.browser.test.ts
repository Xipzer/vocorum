// The Workspace's list (web/src/WorkspaceList.tsx): the forms that wait for him on top with how many questions, then
// what is new, then the rest by day, each with a small copy of what it opens. In the menu it was before, forms were missed.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { AttachmentBuilder, type ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { waitFor, wholeState } from './helpers.ts'
import { hubGap } from './hub-gap.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold, work: ThreadChannel
const put = async (id: string, kind: string, type: string, body: string, title = '', filename = `${id}.md`) => {
  const r = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': type, 'x-ws-kind': kind, 'x-ws-title': encodeURIComponent(title), ...(kind === 'doc' && { 'x-ws-filename': filename }) }, body })
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
}
const form = (title: string, ...ids: string[]) => JSON.stringify({ title, sections: [{ title: 'Needs you', items: ids.map((id) => ({ id, title: `Question ${id}`, choices: [{ label: 'Yes' }, { label: 'No' }] })) }] })

beforeAll(async () => {
  if (!ready || !behaviour) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Fence and gate' })
  const { default: sharp } = await import('sharp')
  const png = await sharp({ create: { width: 640, height: 400, channels: 3, background: '#38761d' } }).png().toBuffer()
  await work.send({ content: 'The plan as a picture.', files: [new AttachmentBuilder(png, { name: 'garden.png' })] })
  // Two seconds, quiet and then loud: a WAV file by hand. In Chromium only: this computer's WebKit closes as a chat
  // with a sound in it opens, unless it is started with the parts it needs for sound.
  const rate = 8000, wav = Buffer.alloc(44 + rate * 4)
  wav.write('RIFF'), wav.writeUInt32LE(36 + rate * 4, 4), wav.write('WAVEfmt ', 8), wav.writeUInt32LE(16, 16), wav.writeUInt16LE(1, 20), wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24), wav.writeUInt32LE(rate * 2, 28), wav.writeUInt16LE(2, 32), wav.writeUInt16LE(16, 34), wav.write('data', 36), wav.writeUInt32LE(rate * 4, 40)
  for (let i = 0; i < rate * 2; i++) wav.writeInt16LE(Math.round((i < rate ? 100 : 20_000) * Math.sin(i / 3)), 44 + i * 2)
  if (engine === 'chromium') await work.send({ content: 'The gate as it closes.', files: [new AttachmentBuilder(wav, { name: 'latch.wav' })] })
  await waitFor(() => f.hub.sessions.summaryOf(work.id)?.machine)
  await put('prices', 'doc', 'text/markdown', '# Prices\n\n- Oak posts, **four** of them')
  await put('board', 'html', 'text/html', '<!doctype html><title>Board</title><body style="margin:0;background:#a61c00">', 'Fence board')
  await put('gate', 'briefing', 'application/json', form('The gate', 'one', 'two', 'three'))
  await put('sent', 'briefing', 'application/json', form('The posts', 'one', 'two'))
}, 120_000)
afterAll(async () => { await f?.stop() })

const list = (p: Page) => p.locator('.wsl-sheet')
const row = (p: Page, title: string) => list(p).locator('.wsl-row', { hasText: title })
const group = (p: Page, title: string) => list(p).getByRole('region', { name: title }).or(list(p).locator(`section[aria-label="${title}"]`))
async function openList(p: Page, touch: boolean) {
  const title = p.locator('.wsp-title')
  await title.waitFor()
  await (touch ? title.tap() : title.click())
  await list(p).waitFor()
}

for (const [name, size, touch] of [['desktop', { width: 1440, height: 900 }, false], ['phone', { width: 440, height: 956 }, true]] as const)
  test.skipIf(!behaviour)(`${name}: what waits for him is on top and counted, what he dismisses comes back with one press`, async () => {
    const p = await f.page(size, { theme: 'dark' }, touch ? { touch: true, ios: true } : {})
    const press = (l: ReturnType<Page['locator']>) => (touch ? l.tap() : l.click())
    try {
      await f.go(p, `#/c/${work.id}?w=board`)
      if (!touch) {
        // One of the two is sent, from its page's own route.
        const sent = await p.evaluate(async (id) => (await fetch(`/client/threads/${id}/workspace/sent/actions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ v: 1, name: 'briefing', data: { briefing: 'briefing', picks: { one: { choice: 'Yes' }, two: { skip: true } }, answers: [{ id: 'one', title: 'one', state: 'answered', answer: 'Yes' }, { id: 'two', title: 'two', state: 'skipped', answer: null }], text: 'Answers' } }) })).status, work.id)
        expect(sent).toBe(200)
      }
      await openList(p, touch)
      const waits = group(p, 'Needs you')
      await expect.poll(() => waits.locator('.wsl-row').count()).toBe(1)
      // A row's words are there once it is drawn (content-visibility).
      await expect.poll(() => waits.innerText()).toMatch(/The gate[\s\S]*3 questions[\s\S]*Form/)
      expect(await list(p).locator('h3').first().innerText()).toBe('Needs you')
      await expect.poll(() => row(p, 'The posts').innerText()).toMatch(/Sent .*1 skipped/)
      // Small copies: the picture, the page itself, the document's first words.
      await expect.poll(() => row(p, 'garden').locator('img').evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true)
      await expect.poll(() => row(p, 'Fence board').locator('iframe').count()).toBe(1)
      await expect.poll(() => row(p, 'Prices').locator('.wsl-look').innerText()).toContain('Oak posts, four')
      // A sound's shape: low bars, then high ones.
      if (engine === 'chromium') {
        const bars = () => row(p, 'latch').locator('.wsl-look i').evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height))
        await expect.poll(async () => (await bars()).length).toBe(10)
        const [first, , , , , , , , last] = await bars()
        expect(last! - first!).toBeGreaterThan(12)
        expect(Math.max(...(await bars()))).toBeLessThanOrEqual(40)
      }
      // Few items: nothing to search in.
      expect(await list(p).locator('.search').count()).toBe(0)
      if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/list-${name}-${engine}.png` })
      // The thread's row in the channel list says it too, while one waits.
      const mark = () => p.locator('.sidebar [data-thread-row]', { hasText: 'Fence and gate' }).first().getAttribute('data-thread-activity')
      expect(await mark()).toBe('waiting')
      await press(row(p, 'The gate').getByRole('button', { name: 'Dismiss: The gate' }))
      await expect.poll(() => row(p, 'The gate').innerText()).toContain('Dismissed')
      await expect.poll(mark).toBe(null)
      expect(await waits.locator('.wsl-row').count()).toBe(1)
      await press(row(p, 'The gate').getByRole('button', { name: 'Undo dismiss: The gate' }))
      await expect.poll(() => row(p, 'The gate').innerText()).toContain('3 questions')
      await expect.poll(mark).toBe('waiting')
      await press(row(p, 'The gate').locator('.wsl-item'))
      await list(p).waitFor({ state: 'detached' })
      await expect.poll(() => p.locator('.wsp-title .look-name').innerText()).toBe('The gate')
    } finally { await p.context().close() }
  }, 60_000)

for (const touch of [false, true]) test.skipIf(!behaviour)(`${touch ? 'phone' : 'computer'}: the list stays open while the hub restarts, and what he picks in it then opens`, async () => {
  const p = await f.page(touch ? 'phone' : 'desktop', { theme: 'dark' }, { touch, ios: touch })
  try {
    const hub = await hubGap(f, p, touch)
    await f.go(p, `#/c/${work.id}?w=board`)
    await openList(p, touch)
    const gate = row(p, 'The gate').locator('.wsl-item'), heads = (await list(p).locator('h3').allInnerTexts()).join(', ')
    expect(await hub.restart('.wsl-sheet h3')).toEqual([heads])
    await (touch ? gate.tap() : gate.click())
    await list(p).waitFor({ state: 'detached' })
    await expect.poll(() => p.locator('.wsp-title .look-name').innerText()).toBe('The gate')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a form he dismisses: back with the reason when the hub refuses, and gone after an answer that got lost', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${work.id}?w=board`)
    await openList(p, false)
    const gate = row(p, 'The gate'), dismiss = gate.getByRole('button', { name: 'Dismiss: The gate' })
    await gate.waitFor()
    let asked = 0
    await p.route('**/workspace/gate/form', async (r) => {
      asked += 1
      if (asked === 1) return r.fulfill({ status: 403, json: { error: 'Refused here.' } })
      if (asked > 2) return r.fallback()
      await r.fetch()
      await r.abort()
    })
    await dismiss.click()
    await p.locator('.snackbar').filter({ hasText: 'The form was not dismissed. Refused here.' }).waitFor()
    await dismiss.waitFor()
    await dismiss.click()
    await expect.poll(() => asked).toBe(3)
    await p.waitForTimeout(300)
    expect(await gate.innerText()).toContain('Dismissed')
    await gate.getByRole('button', { name: 'Undo dismiss: The gate' }).click()
    await dismiss.waitFor()
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a long list: found by its words, narrowed to a kind, walked with the arrows', async () => {
  for (const id of ['ash', 'beech', 'cedar', 'elm', 'fir', 'hazel']) await put(id, 'doc', 'text/markdown', `# ${id}`, id === 'hazel' ? `Notes on hazel, ${'and what grows beside it, '.repeat(4)}` : `Notes on ${id}`)
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${work.id}?w=board`)
    await openList(p, false)
    const rows = list(p).locator('.wsl-row')
    await list(p).getByRole('button', { name: 'Documents' }).click()
    await expect.poll(() => rows.count()).toBe(7)
    // A long title ends in three dots: words straight in a flex box are cut in the middle of a letter instead.
    expect(await row(p, 'hazel').locator('.sheet-item-text').evaluate((el) => [getComputedStyle(el).display, el.scrollWidth > el.clientWidth])).toEqual(['block', true])
    await list(p).getByLabel('Search the Workspace').fill('notes elm')
    await expect.poll(() => rows.count()).toBe(1)
    await p.keyboard.press('ArrowDown')
    expect(await rows.locator('.wsl-item').evaluate((el) => el === document.activeElement)).toBe(true)
    await p.keyboard.press('ArrowUp')
    await p.keyboard.type('x')
    await list(p).getByText('Nothing found').waitFor()
    await list(p).getByRole('button', { name: 'Clear search' }).click()
    await list(p).getByRole('button', { name: 'Documents' }).click()
    await expect.poll(() => rows.count()).toBe(engine === 'chromium' ? 12 : 11)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a form its agent closes while the app is still loading does not stay marked', async () => {
  const settle = async (body: object) => expect((await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/gate/form`, { method: 'POST', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status).toBe(200)
  await settle({ state: 'open' })
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    let first = true
    await p.route('**/client/state', async (r) => {
      const answer = await wholeState(r)
      if (first) {
        first = false
        expect(((await answer.json()) as { forms: unknown[] }).forms).toHaveLength(1)
        await settle({ state: 'closed', why: 'replaced' })
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
      await r.fulfill({ response: answer })
    })
    await f.go(p, `#/c/${work.id}`)
    const thread = p.locator('.sidebar [data-thread-row]', { hasText: 'Fence and gate' }).first()
    await thread.waitFor()
    await expect.poll(() => thread.getAttribute('data-thread-activity')).toBe(null)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a closed thread marks nothing; opened again, its form waits as before', async () => {
  const settle = (body: object) => fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/gate/form`, { method: 'POST', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect((await settle({ state: 'open' })).status).toBe(200)
  await work.setArchived(true)
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    const first = p.waitForResponse('**/client/state')
    await f.go(p, `#/c/${work.id}`)
    expect(((await (await first).json()) as { forms: unknown[] }).forms).toEqual([])
    await p.locator('.chat-header').waitFor()
    await work.setArchived(false)
    await expect.poll(() => p.locator('.sidebar [data-thread-row]', { hasText: 'Fence and gate' }).first().getAttribute('data-thread-activity').catch(() => null)).toBe('waiting')
  } finally { await p.context().close() }
}, 60_000)

for (const [name, size, touch] of [['desktop', { width: 1440, height: 900 }, false], ['phone', { width: 440, height: 956 }, true], ['iPad', { width: 1180, height: 820 }, true]] as const)
  test.skipIf(!behaviour)(`${name}: a row not drawn yet holds the height it has once drawn, so the list does not grow as it comes in`, async () => {
    const p = await f.page(size, { theme: 'dark' }, touch ? { touch: true, ios: true } : {})
    try {
      await f.go(p, `#/c/${work.id}?w=board`)
      await openList(p, touch)
      const rows = () => list(p).locator('.wsl-row').evaluateAll((all) => all.map((el) => [getComputedStyle(el).containIntrinsicHeight.replace('auto ', ''), `${el.getBoundingClientRect().height}px`]))
      await expect.poll(async () => (await rows()).length).toBeGreaterThan(3)
      await expect.poll(async () => (await rows()).filter(([held, is]) => held !== is), { timeout: 3000 }).toEqual([])
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('an iPad: the list stands between the edges of the panel it hangs in', async () => {
  const p = await f.page({ width: 1180, height: 820 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${work.id}?w=board`)
    await openList(p, true)
    const edges = (l: ReturnType<Page['locator']>) => l.evaluate(async (el) => { await Promise.allSettled(document.getAnimations().map((a) => a.finished)); const r = el.getBoundingClientRect(); return [r.left, r.right] })
    const [panel, box] = [await edges(p.locator('.workspace-pop')), await edges(list(p))]
    expect(box[0]!).toBeGreaterThanOrEqual(panel[0]!)
    expect(box[1]!).toBeLessThanOrEqual(panel[1]!)
    if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/list-ipad-${engine}.png` })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('an address in a text file can be pressed, in the chat and in the Workspace; in code it stays code', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Addresses' })
  const words = 'Open this once:\nhttps://example.com/add?id=7&scope=bot. Then <b>come back</b>.'
  const files = [new AttachmentBuilder(Buffer.from(words), { name: 'steps.txt' }), new AttachmentBuilder(Buffer.from("fetch('https://example.com/add')"), { name: 'call.js' })]
  await thread.send({ content: 'How to add it.', files })
  await put('steps', 'doc', 'text/plain', words, 'Steps', 'steps.txt')
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${thread.id}`)
    const card = (name: string) => p.locator('.text-file', { hasText: name })
    await expect.poll(() => card('steps.txt').locator('pre').innerText()).toBe(words)
    expect(await card('steps.txt').locator('pre a').evaluateAll((all) => all.map((a) => [a.getAttribute('href'), a.getAttribute('rel')]))).toEqual([['https://example.com/add?id=7&scope=bot', 'noreferrer noopener']])
    await expect.poll(() => card('call.js').locator('pre').innerText()).toContain('fetch(')
    expect(await card('call.js').locator('pre a').count()).toBe(0)
    await f.go(p, `#/c/${work.id}?w=steps`)
    await expect.poll(() => p.locator('pre.look-code code').textContent()).toBe(`${words}\n`)
    expect(await p.locator('pre.look-code a').getAttribute('href')).toBe('https://example.com/add?id=7&scope=bot')
    if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/text-link-${engine}.png` })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the small copy of a page asks for the pictures seen in it, the page once it is open for all it has', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Albums' }), { default: sharp } = await import('sharp')
  const pictures = await Promise.all(Array.from({ length: 24 }, async (_, i) => `data:image/jpeg;base64,${(await sharp({ create: { width: 300, height: 200, channels: 3, background: i ? '#a61c00' : '#38761d', noise: { type: 'gaussian', mean: 128, sigma: 40 + i } } }).jpeg().toBuffer()).toString('base64')}`))
  const at = async (id: string, kind: string, type: string, body: string, title: string) => {
    const r = await fetch(`${f.hub.localUrl}/hub/workspace/${thread.id}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': type, 'x-ws-kind': kind, 'x-ws-title': title }, body })
    expect(r.status).toBe(200)
  }
  // In the page's own tags, made by its script (which says that they may wait after it said where they are), and as text.
  const tag = (src: string) => `<img src="${src}" width=500 height=300 style="display:block">`
  await at('album', 'html', 'text/html', `<!doctype html><title>Album</title><body style="margin:0">${pictures.slice(0, 8).map(tag).join('')}<div id="text"></div><script>
for (const src of ${JSON.stringify(pictures.slice(8, 16))}) { const el = document.createElement('img'); el.setAttribute('src', src); el.setAttribute('loading', 'lazy'); el.width = 500; el.height = 300; el.style.display = 'block'; document.body.append(el) }
for (const src of ${JSON.stringify(pictures.slice(16, 20))}) { const el = new Image(); el.src = src; el.width = 500; el.height = 300; el.loading = 'eager'; el.style.display = 'block'; document.body.append(el) }
document.getElementById('text').innerHTML = ${JSON.stringify(pictures.slice(20))}.map((src) => '<img src="' + src + '" width=500 height=300 style="display:block">').join('')</script>`, 'Album')
  await at('tour', 'briefing', 'application/json', JSON.stringify({ title: 'Tour', sections: [{ title: 'Seen', items: Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, title: `Place ${i}`, pictures: [{ src: pictures[i], caption: `Picture ${i}` }] })) }] }), 'Tour')
  await at('note', 'doc', 'text/markdown', '# A note', 'Note')
  const p = await f.page('phone', { theme: 'dark' }, { touch: true, ios: true }), asked = new Map<string, Set<string>>()
  p.on('request', (r) => { const part = /\/w\/\d+\/([a-z]+)[^/]*\/(\d+)\?/.exec(r.url()); if (part) asked.set(part[1]!, (asked.get(part[1]!) ?? new Set()).add(part[2]!)) })
  const many = (name: string) => asked.get(name)?.size ?? 0
  try {
    await f.go(p, `#/c/${thread.id}?w=note`)
    await openList(p, true)
    const small = (title: string) => row(p, title).locator('iframe').contentFrame()
    await small('Tour').getByText('Place 11').waitFor({ state: 'attached' })
    await expect.poll(() => small('Album').locator('img').count()).toBe(24)
    // The first is seen in the small copy too.
    await expect.poll(() => small('Album').locator('img').first().evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(300)
    await p.waitForTimeout(1500)
    expect(many('album')).toBeLessThanOrEqual(4)
    expect(many('tour')).toBeLessThanOrEqual(4)
    await row(p, 'Album').locator('button').first().tap()
    // (Those that say so in time wait there as well, in Chromium by a script's word that comes after their address too.)
    await expect.poll(() => many('album')).toBeGreaterThanOrEqual(16)
  } finally { await p.context().close() }
}, 90_000)
