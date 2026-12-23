// A Briefing in the Workspace (docs/briefing.md): an agent publishes the briefing skill's JSON and
// the kit draws it as a page that reports (callouts, sections, tiles, timeline) and asks. A choice
// collapses its item to "Chose X" with Change; Skip sets an item aside; boxes and words answer in
// place; the answers bar under Needs you counts them; a reload finds the draft again; one Send gives
// every answer to the agent as one action, after which the page shows what was sent, and a newer
// version can change an answer. An earlier version says that answers go from the newest.
// FOLD_SHOTS takes the stills instead (both themes, desktop and phone).

import { snowflake } from '../src/config.ts'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, webDir, type Fold } from './fold-kit.ts'
import { rewriteState, waitFor } from './helpers.ts'

const kit = fs.existsSync(path.join(webDir, 'workspace-kit/v3/briefing.js'))
let f: Fold
let work: ThreadChannel

// A picture as the page carries it: inlined. BRIEFING_PICTURES names real before and after
// stills for the screens sent to Xipz; the tests use drawn ones.
async function picture(colour: string, label: string, file?: string) {
  const { default: sharp } = await import('sharp')
  const png = file && fs.existsSync(file)
    ? await sharp(file).resize({ width: 900, withoutEnlargement: true }).jpeg({ quality: 72 }).toBuffer()
    : await sharp({ create: { width: 640, height: 400, channels: 3, background: colour } }).composite([{ input: Buffer.from(`<svg width="640" height="400"><text x="320" y="215" font-size="44" text-anchor="middle" fill="white" font-family="sans-serif">${label}</text></svg>`) }]).png().toBuffer()
  return `data:image/${file && fs.existsSync(file) ? 'jpeg' : 'png'};base64,${png.toString('base64')}`
}

async function spec(id = 'briefing') {
  const [before, after] = (process.env['BRIEFING_PICTURES'] ?? '').split(',')
  return {
    id,
    title: 'Vocorum: where things stand',
    subtitle: '9 December 2026, 15:00 UTC. Tap a picture to enlarge. Answer, change or skip each item, then send once.',
    stats: [{ value: '52', label: 'changes on main since the last release' }, { value: '600', label: 'of 1,954 Discord parts match', note: '476 differ' }, { value: '13 / 13', label: 'of your messages handed over' }, { value: '24', label: 'threads on Fable 5.2' }],
    callouts: [{ tone: 'warn', title: 'Not fixed yet', text: 'Of your 32 feedback items, <b>9</b> have landed. The rest are below with where they stand.' }],
    sections: [
      {
        title: 'Needs you', hint: 'clear these and nothing waits on you',
        items: [
          { id: 'accent', title: '1. Colour picker: OK to land?', badge: 'screens first', text: ['One row of round swatches with a ring on the chosen one, then Custom with a hex field.'], choices: [{ label: 'Looks right, land it', primary: true }, { label: 'I want changes' }], pairs: [[{ src: await picture('#3b3b48', 'Before', before), caption: 'Before: two radios' }, { src: await picture('#0b5a73', 'After', after), caption: 'After: the swatch row' }]] },
          { id: 'credit', title: '2. Stuck-agent fix: tonight or next restart?', badge: 'your pick', text: ["Fork built a fix for this week's outage: an agent out of credit stops at once and shows Resume."], choices: [{ label: 'Add it tonight', primary: true }, { label: 'Keep tonight as picked' }] },
          { id: 'panels', title: '3. Which side panels do you use?', badge: 'idea 26', text: ['Tick the ones you use. The rest become candidates to merge or drop.'], multi: ['Search results', 'Threads', 'Pinned messages', 'Members', 'Inbox'], free: true },
          { id: 'model', title: '4. New threads and routines on Fable 5.2?', badge: 'your pick', choices: [{ label: 'Switch the defaults too', primary: true }, { label: 'Leave them' }] },
        ],
      },
      { title: 'Fixed and live', items: [{ id: 'send-colour', title: 'Send button back on the theme colour', badge: 'live on your hub', tone: 'ok', text: ['Default is the theme accent again. Approve, confirm and run stay green.'] }] },
      { title: 'Built, waiting to land', items: [{ id: 'settings-nav', title: "Settings menu like Discord's", badge: 'built, landing', tone: 'warn', text: ["The open page's sections sit nested under it, with the bar that slides as you scroll."] }] },
      { title: 'Reported, not built yet', items: [{ id: 'see-all', title: '"See All" in More Active Threads', badge: 'not built', tone: 'bad', bullets: ['<b>Ours:</b> a small coloured link', "<b>Discord's:</b> a full row with the threads icon and a hover"] }] },
    ],
    timeline: [{ when: '21:00 UTC', what: "All bots restart with this week's fixes" }, { when: '10 Dec 21:00', what: 'Briefing answers arrive as one readable turn' }],
  }
}

const publish = async (body: unknown, show = false, at = work) => {
  const r = await fetch(`${f.hub.localUrl}/hub/workspace/${at.id}/items/status`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json', 'x-ws-kind': 'briefing', ...(show && { 'x-ws-show': '1' }) }, body: JSON.stringify(body) })
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
  return (await r.json()) as { v: number }
}

beforeAll(async () => {
  if (!ready || !kit) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Where things stand' })
  await work.send('Gathering where things stand.')
  await waitFor(() => f.hub.sessions.summaryOf(work.id)?.machine)
  await publish(await spec(), true)
  await work.send('Your Briefing is in the Workspace.')
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const pop = (p: Page) => p.locator('.workspace-pop')
// The version label without the line breaks WebKit's innerText puts around its buttons (workspace-page
// reads it so too); the older version's note is read the same way.
const versions = (p: Page) => pop(p).locator('.look-versions').innerText().then((t) => t.trim())
const inPage = (p: Page) => p.frameLocator('.wsp-frame')
const card = (p: Page, id: string) => inPage(p).locator(`.vk-brief-item[data-item="${id}"]`)
const bar = (p: Page) => inPage(p).locator('.vk-brief-bar')
async function open(p: Page, phone = false, at = work) {
  // A page with no origin asks for the kit across origins; let the preflight through (workspace-page.browser.test.ts).
  await p.route('**/kit/**', (r) => r.continue())
  await f.go(p, `#/c/${at.id}`)
  await p.locator('.message', { hasText: 'Your Briefing is in the Workspace' }).waitFor()
  const button = p.locator('.message .ws-card', { hasText: 'Vocorum: where things stand' }).last().getByRole('button', { name: 'Open', exact: true })
  await (phone ? button.tap() : button.click())
  await card(p, 'accent').waitFor()
}
// The Briefing asks the Workspace (the app) for its draft and what was sent once it is drawn, and
// fills its fields in the task that takes the answer, which the app gives as it is asked. The app
// counts the asking; a ping sent to the Briefing after that comes back only once the Briefing has
// taken the answer before it (messages between two windows keep their order). So a test reads the
// fields once they came, however slow the page, rather than after a pause. (WebKit runs no init
// script in the Briefing's frame of another origin: all of it is on the app's side.)
const countRestores = (p: Page) => p.addInitScript(() => addEventListener('message', (e) => {
  if ((e.data as { method?: string } | null)?.method === 'vocorum/briefing/state') (window as { asked?: number }).asked = ((window as { asked?: number }).asked ?? 0) + 1
}))
const restored = async (p: Page) => {
  await expect.poll(() => p.evaluate(() => (window as { asked?: number }).asked ?? 0)).toBeGreaterThan(0)
  await p.evaluate(() => new Promise<void>((done) => {
    const frame = document.querySelector<HTMLIFrameElement>('.wsp-frame')!.contentWindow!
    const id = `restored-${Math.random()}`
    addEventListener('message', function back(e) {
      if (e.source === frame && (e.data as { id?: string } | null)?.id === id) { removeEventListener('message', back); done() }
    })
    frame.postMessage({ jsonrpc: '2.0', id, method: 'ping' }, '*')
  }))
}
const asked = async (click: string) => {
  const action = click.split(':')[3]
  return (await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/actions/${action}`, { headers: { authorization: `Bot ${f.demo.credential}` } }).then((r) => r.json())) as { name: string; v: number; item: string; data: { briefing: string; text: string; picks: Record<string, unknown>; answers: Array<{ id: string; title: string; state: string; answer: string | null }> } }
}

test.skipIf(!behaviour || !kit)('a Briefing reports and asks: step through, change, skip, tick, write, reload, and send everything at once', async () => {
  const p = await f.page('desktop')
  await open(p)
  // What it reports: the heading, the callout, the tiles, every section in order, the timeline.
  expect(await inPage(p).locator('.vk-brief-hero h1').innerText()).toBe('Vocorum: where things stand')
  expect(await inPage(p).locator('.vk-brief-stats .vk-stat-value').allInnerTexts()).toEqual(['52', '600', '13 / 13', '24'])
  expect(await inPage(p).locator('.vk-callout-warn').innerText()).toMatch(/^Not fixed yet\s+Of your 32 feedback items, 9 have landed/)
  expect(await inPage(p).locator('.vk-callout-warn b').innerText()).toBe('9')
  expect(await inPage(p).locator('.vk-brief-sec').allInnerTexts()).toEqual(['Needs you clear these and nothing waits on you', 'Fixed and live', 'Built, waiting to land', 'Reported, not built yet', 'What happens next, by itself'].map((t) => expect.stringMatching(new RegExp(`^${t.replace(/[,.]/g, '.').replace(' clear', '\\s*clear')}$`))))
  expect(await inPage(p).locator('.vk-brief-item[data-item="see-all"] li b').allInnerTexts()).toEqual(['Ours:', "Discord's:"])
  expect(await inPage(p).locator('.vk-brief-item:not([data-asks]) .vk-badge').allInnerTexts()).toEqual(['live on your hub', 'built, landing', 'not built'])
  // The decision first: the answers bar comes right after Needs you, then the tiles, then the report
  // (tests/briefing-first.browser.test.ts has what the first screen holds).
  expect(await inPage(p).locator('.vk-brief > *').evaluateAll((nodes) => nodes.map((n) => n.className))).toEqual(['vk-brief-hero', 'vk-callout vk-callout-warn', 'vk-brief-sec', 'vk-brief-grid', 'vk-card vk-footbar vk-brief-bar', 'vk-grid-4 vk-brief-stats', 'vk-brief-sec', 'vk-brief-grid', 'vk-brief-sec', 'vk-brief-grid', 'vk-brief-sec', 'vk-brief-grid', 'vk-brief-sec', 'vk-card'])
  expect(await bar(p).locator('.vk-brief-count').innerText()).toBe('0 of 4 answered')
  expect(await bar(p).getByRole('button', { name: 'Send all answers' }).isDisabled()).toBe(true)

  // A choice collapses to the Line, with Change; Change opens it with the answer marked.
  await card(p, 'accent').getByRole('button', { name: 'Looks right, land it' }).click()
  await expect.poll(() => card(p, 'accent').getAttribute('data-chosen')).toBe('true')
  expect(await card(p, 'accent').locator('.vk-brief-chosen').innerText()).toMatch(/Chose Looks right, land it\s*Change/)
  expect(await card(p, 'accent').getByRole('button', { name: 'I want changes' }).isVisible()).toBe(false)
  expect(await bar(p).locator('.vk-brief-count').innerText()).toBe('1 of 4 answered')
  await card(p, 'accent').getByRole('button', { name: 'Change' }).click()
  expect(await card(p, 'accent').getByRole('button', { name: 'Looks right, land it' }).getAttribute('aria-pressed')).toBe('true')
  await card(p, 'accent').getByRole('button', { name: 'I want changes' }).click()
  await expect.poll(() => card(p, 'accent').locator('.vk-brief-chosen b').innerText()).toBe('I want changes')

  // Skip sets an item aside; Unskip brings it back.
  await card(p, 'model').getByRole('button', { name: 'Skip' }).click()
  expect(await card(p, 'model').getAttribute('data-state')).toBe('skipped')
  await card(p, 'model').getByRole('button', { name: 'Unskip' }).click()
  expect(await card(p, 'model').getAttribute('data-state')).toBe('open')
  await card(p, 'model').getByRole('button', { name: 'Skip' }).click()

  // Boxes and words: answered as soon as one is ticked or written, and they stay in reach.
  await card(p, 'panels').getByLabel('Search results').check()
  await card(p, 'panels').getByLabel('Inbox').check()
  await card(p, 'panels').locator('textarea').fill('Activity too')
  await expect.poll(() => card(p, 'panels').getAttribute('data-state')).toBe('answered')

  // A picture opens large on a tap; Escape closes it.
  await card(p, 'accent').getByRole('button', { name: 'Enlarge After: the swatch row' }).click()
  await inPage(p).locator('.vk-viewer img').waitFor()
  await p.keyboard.press('Escape')
  await expect.poll(() => inPage(p).locator('.vk-viewer').count()).toBe(0)

  await expect.poll(() => bar(p).locator('.vk-brief-summary li').allInnerTexts()).toEqual(['1. Colour picker: OK to land?: I want changes', '3. Which side panels do you use?: Search results, Inbox | Activity too', '4. New threads and routines on Fable 5.2?: skipped'])
  expect(await bar(p).locator('.vk-brief-hint').innerText()).toBe('1 left open: they go as open. Skipped items go as skipped.')

  // A reload finds the draft as he left it.
  await p.waitForTimeout(500)
  await p.reload()
  await open(p)
  await expect.poll(() => card(p, 'accent').locator('.vk-brief-chosen b').innerText()).toBe('I want changes')
  expect(await card(p, 'model').getAttribute('data-state')).toBe('skipped')
  expect(await card(p, 'panels').getByLabel('Inbox').isChecked()).toBe(true)
  expect(await card(p, 'panels').locator('textarea').inputValue()).toBe('Activity too')
  expect(await card(p, 'credit').getAttribute('data-state')).toBe('open')

  // One Send: one action to the agent, a line per item for him, every item in the skill's shape.
  const clicks = f.demo.workspaceClicks.length
  await bar(p).getByRole('button', { name: 'Send all answers' }).click()
  await expect.poll(() => bar(p).locator('.vk-brief-status').innerText()).toBe('Sent. Your answers went to the agent.')
  expect(f.demo.workspaceClicks).toHaveLength(clicks + 1)
  const first = await asked(f.demo.workspaceClicks.at(-1)!)
  expect([first.name, first.item, first.data.briefing]).toEqual(['briefing', 'status', 'briefing'])
  expect(first.data.answers).toEqual([
    { id: 'accent', title: '1. Colour picker: OK to land?', state: 'answered', answer: 'I want changes' },
    { id: 'credit', title: '2. Stuck-agent fix: tonight or next restart?', state: 'open', answer: null },
    { id: 'panels', title: '3. Which side panels do you use?', state: 'answered', answer: 'Search results, Inbox | Activity too' },
    { id: 'model', title: '4. New threads and routines on Fable 5.2?', state: 'skipped', answer: null },
  ])
  expect(first.data.text).toBe([
    'Answers to Vocorum: where things stand (2 answered, 1 skipped, 1 left open)',
    '1. Colour picker: OK to land?: I want changes',
    '3. Which side panels do you use?: Search results, Inbox | Activity too',
    '4. New threads and routines on Fable 5.2?: skipped',
    'Left open: 2. Stuck-agent fix: tonight or next restart?',
  ].join('\n'))
  // Sent: the page shows what went, and takes no more from this version, also after a reload.
  expect(await bar(p).getByRole('button', { name: 'Sent' }).isDisabled()).toBe(true)
  expect(await card(p, 'accent').getByRole('button', { name: 'Change' }).isVisible()).toBe(false)
  expect(await card(p, 'panels').getByLabel('Threads').isDisabled()).toBe(true)
  await p.reload()
  await open(p)
  await expect.poll(() => bar(p).locator('.vk-brief-hint').innerText()).toMatch(/^Sent at \d\d:\d\d\. A newer version can change an answer\.$/)

  // A newer version starts from what was sent; a second Send says what changed.
  await publish(await spec())
  await expect.poll(() => versions(p)).toBe('v2/2')
  await expect.poll(() => bar(p).locator('.vk-brief-hint').innerText()).toMatch(/^Last sent at \d\d:\d\d\. Change any answer and send again\.$/)
  await card(p, 'accent').getByRole('button', { name: 'Change' }).click()
  await card(p, 'accent').getByRole('button', { name: 'Looks right, land it' }).click()
  await card(p, 'credit').getByRole('button', { name: 'Add it tonight' }).click()
  await bar(p).getByRole('button', { name: 'Send again' }).click()
  await expect.poll(() => bar(p).locator('.vk-brief-status').innerText()).toBe('Sent. Your answers went to the agent.')
  const second = await asked(f.demo.workspaceClicks.at(-1)!)
  expect(second.v).toBe(2)
  expect(second.data.text).toContain('1. Colour picker: OK to land?: Looks right, land it (changed from: I want changes)')

  // The earlier version: its controls are off, it says why, and it opens the newest.
  await pop(p).getByRole('button', { name: 'Older version' }).click()
  const older = pop(p).locator('.wsp-older')
  await expect.poll(() => older.innerText().then((t) => t.trim())).toMatch(/^An earlier version \(v1 of 2\)\. Answers go from the newest version\.\s*Open the newest$/)
  await expect.poll(() => bar(p).locator('.vk-brief-hint').innerText()).toBe('Answers go from the newest version.')
  await bar(p).getByRole('button', { name: 'Open the newest' }).click()
  await expect.poll(() => versions(p)).toBe('v2/2')
  await p.context().close()
}, 120_000)

// His film, 22 Dec: two fingers slid the page sideways and it stayed there, its left edge cut off. Longer words than
// the screen, in every part that takes them.
test.skipIf(!behaviour || !kit)("on a computer the page's own scrollbar is the app's narrow one, in every theme; a phone keeps its own", async () => {
  const bar = (p: Page) => p.frameLocator('.wsp-frame').locator('html').evaluate((el) => ({ width: getComputedStyle(el, '::-webkit-scrollbar').width, track: getComputedStyle(el, '::-webkit-scrollbar-track').backgroundColor }))
  for (const theme of ['dark', 'light', 'vocorum'] as const) {
    const p = await f.page('desktop', { theme })
    try {
      await open(p)
      const seen = await bar(p)
      expect({ theme, ...seen }).toEqual({ theme, width: '10px', track: 'rgba(0, 0, 0, 0)' })
    } finally { await p.context().close() }
  }
  const p = await f.page('phone')
  try {
    await open(p, true)
    expect((await bar(p)).width).not.toBe('10px')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour || !kit)('a phone: long words anywhere leave the page no wider than the screen', async () => {
  const at = await f.demo.kimaki.threads.create({ name: 'Long words' })
  await at.send('Your Briefing is in the Workspace.')
  await waitFor(() => f.hub.sessions.summaryOf(at.id)?.machine)
  const long = 'Monitor, second try: the build that failed runs again tonight with the longer time limit, and I report here', path = '/srv/storage/build/cache/a-very-long-folder-name/without-any-space/in-it/report-2026-12-22.json'
  const body = await spec()
  body.timeline = [{ when: 'Tonight', what: long }, { when: '10 Dec 21:00 UTC, after the restart', what: path }]
  Object.assign(body.sections[0]!.items[0]!, { text: [path, `<code>${path}</code>`] })
  await publish(body, true, at)
  const p = await f.page('phone')
  try {
    await open(p, true, at)
    await inPage(p).locator('.vk-brief table').waitFor()
    const wide = await inPage(p).locator('html').evaluate((el) => ({ page: el.scrollWidth, screen: el.clientWidth }))
    expect(wide.page).toBe(wide.screen)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour || !kit)('a phone: the answers bar folds its list away, and Send works the same', async () => {
  // Its own thread, with its own first answer sent: the test stands without the one above.
  const mine = await f.demo.kimaki.threads.create({ name: 'On a phone' })
  await mine.send('Your Briefing is in the Workspace.')
  await waitFor(() => f.hub.sessions.summaryOf(mine.id)?.machine)
  await publish(await spec(), true, mine)
  const p = await f.page('phone')
  await open(p, true, mine)
  await pop(p).getByRole('button', { name: 'Full screen' }).click()
  await card(p, 'credit').getByRole('button', { name: 'Add it tonight' }).tap()
  await bar(p).getByRole('button', { name: 'Send all answers' }).tap()
  await expect.poll(() => bar(p).locator('.vk-brief-status').innerText()).toBe('Sent. Your answers went to the agent.')
  await publish(await spec(), true, mine)
  await expect.poll(() => versions(p)).toBe('v2/2')
  await expect.poll(() => card(p, 'credit').getAttribute('data-chosen')).toBe('true')
  await card(p, 'credit').getByRole('button', { name: 'Change' }).tap()
  await card(p, 'credit').getByRole('button', { name: 'Keep tonight as picked' }).tap()
  await expect.poll(() => card(p, 'credit').getAttribute('data-chosen')).toBe('true')
  expect(await bar(p).locator('.vk-brief-summary').isVisible()).toBe(false)
  await bar(p).getByRole('button', { name: 'Review' }).tap()
  expect(await bar(p).locator('.vk-brief-summary li').allInnerTexts()).toContain('2. Stuck-agent fix: tonight or next restart?: Keep tonight as picked')
  const clicks = f.demo.workspaceClicks.length
  await bar(p).getByRole('button', { name: 'Send again' }).tap()
  await expect.poll(() => bar(p).locator('.vk-brief-status').innerText()).toBe('Sent. Your answers went to the agent.')
  expect(f.demo.workspaceClicks).toHaveLength(clicks + 1)
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour || !kit)('private recovery: account switch, corrupt tab, unowned legacy data and reconnect',async()=>{
  // Its own thread, never the shared one: a test that outlives its time must not move another's.
  const mine=await f.demo.kimaki.threads.create({name:'Private recovery'})
  await mine.send('Your Briefing is in the Workspace.')
  await waitFor(()=>f.hub.sessions.summaryOf(mine.id)?.machine)
  await publish(await spec('privacy'),true,mine)
  const p=await f.page('desktop')
  await countRestores(p)
  const note=card(p,'panels').locator('textarea')
  const reopen=async()=>{await p.reload();await open(p,false,mine);await restored(p)}
  const legacy=`ws-briefing:${mine.id}:status:privacy`
  try {
    await open(p,false,mine)
    await p.evaluate(k=>localStorage.setItem(k,JSON.stringify({panels:{text:'Not attributable'}})),legacy)
    await reopen()
    expect.soft(await note.inputValue()).toBe('')
    await note.fill('Original private draft')
    await expect.poll(()=>p.evaluate(()=>Object.values(localStorage).some(x=>String(x).includes('Original private draft')))).toBe(true)
    const otherViewer = snowflake()
    await rewriteState(p, state => ({ ...state, me: { ...state.me, id: otherViewer } }))
    await reopen()
    expect.soft(await note.inputValue()).toBe('')
    await p.unroute('**/client/state')
    await reopen()
    expect(await note.inputValue()).toBe('Original private draft')
    await p.evaluate(()=>{for(const k of Object.keys(sessionStorage))if(sessionStorage.getItem(k)?.includes('Original private draft'))sessionStorage.setItem(k,'{')})
    await reopen()
    expect.soft(await note.inputValue()).toBe('Original private draft')
    await publish(await spec('privacy'),true,mine)
    await expect.poll(()=>versions(p)).toBe('v2/2')
    await note.fill('Broken newest')
    await expect.poll(()=>p.evaluate(()=>Object.values(localStorage).some(x=>String(x).includes('Broken newest')))).toBe(true)
    await p.evaluate(()=>{for(const s of [sessionStorage,localStorage])for(const k of Object.keys(s))if(s.getItem(k)?.includes('Broken newest'))s.setItem(k,JSON.stringify({panels:{text:42}}))})
    await reopen()
    expect.soft(await note.inputValue()).toBe('Original private draft')
    expect(await p.evaluate(k=>localStorage.getItem(k),legacy)).toContain('Not attributable')
  } finally {await p.context().close()}
},90_000)

for (const version of [2, 3]) for (const prior of [false, true]) {
  test.skipIf(!behaviour || !kit)(`early edit: kit v${version}, ${prior ? 'saved answers' : 'empty form'}`, async () => {
    const { briefingPage, checkBriefing } = await import('../src/briefing.ts')
    const checked = checkBriefing(await spec('early'))
    if ('invalid' in checked) throw Error(checked.invalid)
    // Type just before the kit consumes its real initial state reply. No
    // network delay or assumptions about how quickly a device draws the form.
    const edit = `<script>
      addEventListener('message', e => {
        const result = e.data?.result
        if (e.source !== parent || !result || !('draft' in result) || Boolean(result.draft) !== ${prior}) return
        const field = document.querySelector('[data-item="panels"] textarea')
        field.focus()
        field.value = 'Newer words'
        field.dispatchEvent(new Event('input', { bubbles: true }))
        document.body.dataset.blocked = String(document.querySelector('.vk-brief-send').disabled)
      }, true)
    </script>`
    const html = briefingPage(checked.briefing, checked.briefing.title).replaceAll('/kit/v3/', `/kit/v${version}/`).replace('</head>', edit + '</head>')
    const mine = await f.demo.kimaki.threads.create({ name: 'Briefing recovery' })
    await mine.send('Your Briefing is in the Workspace.')
    await waitFor(() => f.hub.sessions.summaryOf(mine.id)?.machine)
    const res = await fetch(`${f.hub.localUrl}/hub/workspace/${mine.id}/items/status`, {
      method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'text/html', 'x-ws-kind': 'html' }, body: html,
    })
    expect(res.status).toBe(200)
    const p = await f.page('desktop', { theme: prior ? 'dark' : 'vocorum' })
    const posts: unknown[] = []
    try {
      await countRestores(p)
      await p.addInitScript(() => addEventListener('message', e => {
        if (e.data?.method === 'vocorum/briefing/draft') document.body.dataset.lastDraft = JSON.stringify(e.data.params.picks)
      }))
      await p.route('**/kit/**', r => r.continue())
      await p.route('**/workspace/status/actions', r => {
        posts.push(r.request().postDataJSON().data.picks)
        return r.fulfill({ status: 409, json: { error: 'Demo refusal' } })
      })
      await f.go(p, `#/c/${mine.id}?w=status`)
      await restored(p)
      const note = card(p, 'panels').locator('textarea')
      if (prior) {
        await card(p, 'accent').getByRole('button', { name: 'I want changes' }).click()
        await card(p, 'panels').getByRole('checkbox', { name: 'Threads' }).check()
        await note.fill('Earlier words')
        await expect.poll(() => p.evaluate(() => Object.values(localStorage).some(s => s.includes('Earlier words')))).toBe(true)
        await p.reload()
        await restored(p)
      }
      const expected = prior
        ? { accent: { choice: 'I want changes' }, panels: { ticked: ['Threads'], text: 'Newer words' } }
        : { panels: { text: 'Newer words' } }
      const blocked = await inPage(p).locator('body').getAttribute('data-blocked')
      expect(await note.inputValue()).toBe('Newer words')
      const saved = await p.locator('body[data-last-draft]').getAttribute('data-last-draft')
      expect(posts).toEqual([])
      const send = bar(p).getByRole('button', { name: 'Send all answers' })
      if (await send.isEnabled()) {
        await send.click()
        await bar(p).getByText('Demo refusal').waitFor()
      }
      expect.soft(posts).toEqual([expected])
      expect.soft(JSON.parse(saved!)).toEqual(expected)
      expect(blocked).toBe('true')
    } finally { await p.context().close() }
  }, 30_000)
}

for (const version of [2,3]) test.skipIf(!behaviour || !kit)(`immutable kit v${version}: failed send, two tabs, stored reply and older page`,async()=>{
  const {briefingPage,checkBriefing}=await import('../src/briefing.ts')
  const checked=checkBriefing(await spec('cached'+version))
  if ('invalid' in checked) throw Error(checked.invalid)
  const html=briefingPage(checked.briefing,checked.briefing.title).replaceAll('/kit/v3/',`/kit/v${version}/`)
  const publishPage=async()=>{
    const res=await fetch(`${f.hub.localUrl}/hub/workspace/${mine.id}/items/status`,{method:'PUT',headers:{authorization:`Bot ${f.demo.credential}`,'content-type':'text/html','x-ws-kind':'html','x-ws-show':'1','x-ws-title':encodeURIComponent('Vocorum: where things stand')},body:html})
    expect(res.status).toBe(200)
    return (await res.json() as {v:number}).v
  }
  const mine=await f.demo.kimaki.threads.create({name:`Immutable fixture ${version}`})
  await mine.send('Your Briefing is in the Workspace.')
  await waitFor(()=>f.hub.sessions.summaryOf(mine.id)?.machine)
  const v=await publishPage()
  const p=await f.page('desktop'), second=await p.context().newPage()
  const note=(page:Page)=>card(page,'panels').locator('textarea')
  const submit=(page:Page)=>bar(page).getByRole('button',{name:'Send all answers'}).click()
  const again=async(page:Page)=>{await page.reload();await open(page,false,mine)}
  const release=Promise.withResolvers<void>(), held=Promise.withResolvers<void>()
  try {
    await open(p,false,mine);await open(second,false,mine)
    expect(await inPage(p).locator('script[src*="/kit/"]').first().getAttribute('src')).toContain(`/kit/v${version}/`)
    await p.route('**/workspace/status/actions',r=>r.fulfill({status:409,json:{error:'Fixture refusal'}}),{times:1})
    const failure=p.waitForResponse('**/workspace/status/actions')
    await p.bringToFront()
    // Same input task: the kit's 250ms delayed draft cannot have fired yet.
    await note(p).evaluate((el:HTMLTextAreaElement)=>{
      el.value='Winner draft'
      el.dispatchEvent(new Event('input',{bubbles:true}))
      const send=Array.from(document.querySelectorAll<HTMLButtonElement>('.vk-brief-bar button')).find(b=>b.textContent?.includes('Send all answers'))
      if(!send||send.disabled) throw Error('Send not ready')
      send.click()
    })
    expect((await failure).status()).toBe(409)
    await again(p)
    await expect.poll(()=>note(p).inputValue()).toBe('Winner draft')
    await p.route('**/workspace/status/actions',async r=>{held.resolve();await release.promise;await r.continue()},{times:1})
    await submit(p)
    // The send is held at the route: a send that never leaves (the app refused it) says what the bar showed, not a test timeout.
    if (!await Promise.race([held.promise.then(()=>true),new Promise<boolean>(ok=>setTimeout(()=>ok(false),15_000))])) throw Error(`the send never left the app: the answers bar says ${JSON.stringify(await bar(p).innerText())}`)
    await second.bringToFront()
    await note(second).fill('Other tab unsent')
    await expect.poll(()=>second.evaluate(()=>Object.values(localStorage).some(v=>String(v).includes('Other tab unsent')))).toBe(true)
    release.resolve()
    await bar(p).getByRole('button',{name:'Sent',exact:true}).waitFor()
    await again(second)
    await expect.poll(()=>note(second).inputValue()).toBe('Winner draft')
    expect(await note(second).isDisabled()).toBe(true)
    expect(await publishPage()).toBe(v+1)
    await expect.poll(()=>note(second).inputValue()).toBe('Other tab unsent')
    await note(second).fill('Latest version only')
    await expect.poll(()=>second.evaluate(()=>Object.values(localStorage).some(v=>String(v).includes('Latest version only')))).toBe(true)
    await pop(second).getByRole('button',{name:'Older version'}).click()
    await expect.poll(()=>note(second).inputValue()).toBe('Winner draft')
    expect(await note(second).isDisabled()).toBe(true)
    await bar(second).getByRole('button',{name:'Open the newest'}).click()
    await expect.poll(()=>versions(second)).toBe('v2/2')
    await expect.poll(()=>note(second).inputValue()).toBe('Latest version only')
  } finally {release.resolve();await p.context().close()}
},90_000)

test.skipIf(!behaviour || !kit)("a page of kit v2 or later (a Briefing) is told the app's own theme id, a v1 page its old words; under Light every text stays readable", async () => {
  const v1 = '<!doctype html><title>Old page</title><link rel="stylesheet" href="/kit/v1/kit.css"><script type="module" src="/kit/v1/kit.js"></script><body class="vk"><h1>Old page</h1></body>'
  const r = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/old-page`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': 'Old%20page' }, body: v1 })
  expect(r.status).toBe(200)
  const pageTheme = (p: Page) => inPage(p).locator('html').evaluate((h) => h.dataset['theme'] ?? '')
  const seen = async (storage: Record<string, string>) => {
    const p = await f.page('desktop', storage)
    await open(p)
    await expect.poll(() => pageTheme(p)).not.toBe('')
    const v2 = await pageTheme(p)
    await pop(p).locator('.wsp-title').click()
    await p.locator('.sheet-item', { hasText: 'Old page' }).click()
    await inPage(p).getByRole('heading', { name: 'Old page' }).waitFor()
    await expect.poll(() => pageTheme(p)).not.toBe('')
    const old = await pageTheme(p)
    await p.context().close()
    return [v2, old]
  }
  // Ours: vocorum to v2, dark (v1's word for ours) to v1. Discord's Dark (stored once as og): dark to v2, og to v1.
  expect(await seen({})).toEqual(['vocorum', 'dark'])
  expect(await seen({ theme: 'og' })).toEqual(['dark', 'og'])

  // Light, as v2 draws it: every text over the surface it sits on reads (contrast at least 4.5).
  const p = await f.page('desktop')
  await open(p)
  const ratios = await inPage(p).locator('html').evaluate((html) => {
    html.dataset['theme'] = 'light'
    // rgb() is 0 to 255; a colour-mix() result is color(srgb r g b / a) in 0 to 1.
    const rgb = (c: string) => { const n = (c.replace(/^color\(srgb/, '').match(/[\d.]+/g) ?? []).map(Number); return c.startsWith('color(') ? n.map((v, i) => (i < 3 ? v * 255 : v)) : n }
    const lum = ([r, g, b]: number[]) => [r!, g!, b!].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i]!, 0)
    const under = (el: Element | null): number[] => {
      for (let n = el; n; n = n.parentElement) {
        const c = rgb(getComputedStyle(n).backgroundColor)
        if (c.length >= 3 && (c[3] ?? 1) > 0) {
          if ((c[3] ?? 1) >= 1) return c.slice(0, 3)
          const below = under(n.parentElement)
          return c.slice(0, 3).map((v, i) => v * c[3]! + below[i]! * (1 - c[3]!))
        }
      }
      return [255, 255, 255]
    }
    const out: Record<string, number> = {}
    for (const sel of ['.vk-brief-hero h1', '.vk-brief-hero p', '.vk-stat-value', '.vk-stat-label', '.vk-callout-title', '.vk-card-title', '.vk-brief-body p', '.vk-btn-secondary.vk-brief-choice', '.vk-btn-go.vk-brief-choice', '.vk-brief-skip', '.vk-brief-hint', '.vk-badge-ok', '.vk-badge-warn', '.vk-badge-bad', '.vk-badge-accent', '.vk-brief-sec']) {
      const el = document.querySelector(sel)!
      const a = lum(rgb(getComputedStyle(el).color)), b = lum(under(el))
      out[sel] = Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 10) / 10
    }
    return out
  })
  for (const [sel, ratio] of Object.entries(ratios)) expect(ratio, sel).toBeGreaterThanOrEqual(4.5)
  await p.context().close()
}, 90_000)

// Stills for Xipz: both themes, desktop and phone; fresh, answering, a picture, sent, an earlier version.
for (const theme of ['vocorum', 'og'] as const) {
  for (const size of ['desktop', 'phone'] as const) {
    test.skipIf(!stills || !kit)(`stills: Briefing, ${theme}, ${size}`, async () => {
      const id = `status-${theme}-${size}`
      const { v } = await publish(await spec(id), true)
      const p = await f.page(size, theme === 'og' ? { theme: 'og' } : {})
      const name = (s: string) => `briefing-${theme === 'og' ? 'dark' : 'vocorum'}-${size}-${s}`
      await open(p, size === 'phone')
      if (size === 'phone') await pop(p).getByRole('button', { name: 'Full screen' }).click()
      else await pop(p).getByRole('button', { name: 'Cover the chat' }).click()
      await expect.poll(() => versions(p)).toBe(`v${v}/${v}`)
      await p.waitForTimeout(600)
      await still(p, name('1-top'))
      await card(p, 'accent').getByRole('button', { name: 'Looks right, land it' }).click()
      await card(p, 'credit').getByRole('button', { name: 'Skip' }).click()
      await card(p, 'panels').getByLabel('Search results').check()
      await card(p, 'panels').getByLabel('Threads').check()
      await card(p, 'panels').scrollIntoViewIfNeeded()
      if (size === 'phone') await bar(p).getByRole('button', { name: 'Review' }).click()
      await still(p, name('2-answering'))
      await card(p, 'accent').getByRole('button', { name: 'Enlarge After: the swatch row' }).click()
      await inPage(p).locator('.vk-viewer img').waitFor()
      await still(p, name('3-picture'))
      await p.keyboard.press('Escape')
      await inPage(p).locator('.vk-brief-sec', { hasText: 'Fixed and live' }).evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await still(p, name('4-report'))
      await bar(p).getByRole('button', { name: /Send/ }).click()
      await bar(p).locator('.vk-brief-status', { hasText: 'Sent.' }).waitFor()
      await card(p, 'accent').scrollIntoViewIfNeeded()
      await still(p, name('5-sent'))
      await publish(await spec(id))
      await expect.poll(() => versions(p)).toBe(`v${v + 1}/${v + 1}`)
      await pop(p).getByRole('button', { name: 'Older version' }).click()
      await pop(p).locator('.wsp-older').waitFor()
      await p.waitForTimeout(600)
      await still(p, name('6-older'))
      await p.context().close()
    }, 120_000)
  }
}
