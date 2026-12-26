// Setup and health, Talk: the two strengths and Off, what cannot run and why, the question before a download, and the
// voice that answers.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, startFold, still, type Fold } from './fold-kit.ts'
import { initHub } from '../src/config.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
// Playwright's WebKit ends at any sound on Linux.
const sounds = engine !== 'webkit'
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(() => f?.stop())

const best = { id: 'best', recommended: true, off: null as string | null, download_gb: 3.7, card_gb: 2.8, memory_gb: 3 }
const light = { id: 'light', recommended: false, off: null as string | null, download_gb: 1.1, memory_gb: 2.5 }
const NO_CARD = 'Needs an NVIDIA graphics card with 4 GB of memory. This computer has none, or its driver is missing.'

async function health(p: Page, size: 'desktop' | 'phone') {
  if (size === 'phone') {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    return p.locator('.settings-phone-row', { hasText: /^Setup and health$/ }).tap()
  }
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User settings' }).click()
  await p.locator('.settings-nav-item', { hasText: /^Setup and health$/ }).click()
}

async function page(size: 'desktop' | 'phone', first: object, before: (p: Page) => Promise<unknown> = async () => {}) {
  const p = await f.page(size)
  await before(p)
  let now = { state: 'none', strength: null as string | null, options: [best, light], ...first } as Record<string, unknown>
  const chosen: string[] = []
  await p.route('**/client/talk/setup', (r) => {
    if (r.request().method() === 'PUT') {
      const { strength, voice } = r.request().postDataJSON() as { strength: string; voice?: string }
      chosen.push(voice ?? strength)
      if (voice === 'af_sarah') return r.fulfill({ status: 502, json: { error: 'Sarah could not be downloaded. Try again.' } })
      if (voice) return r.fulfill({ json: (now = { ...now, voice }) })
      now = { ...now, ...(strength === 'none' ? { state: 'none', strength: null } : { state: 'loading', strength, percent: 34 }) }
    }
    return r.fulfill({ json: now })
  })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await health(p, size)
  const group = 'by_hand' in first ? p.locator('.settings-group', { has: p.getByRole('heading', { name: 'Talk', exact: true }) }) : p.getByRole('radiogroup', { name: 'Talk', exact: true })
  await p.locator('.settings-health-row').last().waitFor()
  await p.waitForTimeout(700)
  await group.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  return { p, group, chosen, pick: (name: string) => group.getByText(name).click(), layer: p.locator('.settings-layer') }
}

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`picked, asked once with its size, then it loads: ${size}`, async () => {
  const { p, chosen, pick, layer, group } = await page(size, {})
  await still(p, `talk-setup-${size}`)
  if (behaviour) {
    await pick('Best (recommended)')
    await layer.getByText("Best downloads 3.7 GB to the hub's computer.").waitFor()
    expect(chosen).toEqual([])
    await layer.getByRole('button', { name: 'Cancel' }).click()
    expect(await group.getByRole('radio', { name: /^Off/ }).isChecked()).toBe(true)
    await pick('Best (recommended)')
    expect(await layer.getByRole('link', { name: 'licences of its makers' }).getAttribute('href')).toMatch(/docs\/talk\.md#whose-work/)
    await still(p, `talk-setup-asked-${size}`)
    await layer.getByRole('button', { name: 'Download' }).click()
    await layer.getByText('Getting Best ready, 34%. You can go on meanwhile.').waitFor()
    expect(chosen).toEqual(['best'])
  }
  await p.context().close()
}, 60_000)

const on = { state: 'on', strength: 'light', options: [{ ...best, download_gb: 0 }, { ...light, download_gb: 0 }], voice: 'af_heart' }
for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`the voice: Wendy at first, each says which it is and is heard alone, and the choice is kept: ${size}`, async () => {
  if (!sounds) return
  const { p, chosen, layer } = await page(size, on)
  const group = p.getByRole('radiogroup', { name: 'Talk voice' })
  if (!behaviour && !(await group.count())) return void (await still(p, `talk-voice-${size}`))
  await group.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await still(p, `talk-voice-${size}`)
  if (behaviour) {
    const radios = group.getByRole('radio')
    expect(await radios.evaluateAll((all) => all.map((el) => el.getAttribute('aria-label')))).toEqual(['Wendy (female)', 'Bella (female)', 'Sarah (female)', 'Michael (male)', 'Puck (male)'])
    expect(await group.getByRole('radio', { name: 'Wendy (female)' }).isChecked()).toBe(true)
    // No button is taller than its row, and a finger has its 44 pt.
    const rows = await group.locator('.settings-radio').evaluateAll((all) => all.map((row) => [row.getBoundingClientRect().height, row.querySelector('button')!.getBoundingClientRect().height]))
    expect(rows.every(([row, button]) => button! < row!)).toBe(true)

    const playing = () => p.evaluate(() => [...document.querySelectorAll('audio')].filter((a) => !a.paused).map((a) => [a.src.slice(0, 5), a.playbackRate]))
    await group.getByRole('button', { name: 'Hear Bella' }).click()
    await expect.poll(playing).toEqual([['blob:', 1]])
    await group.getByRole('button', { name: 'Hear Michael' }).click()
    await group.getByRole('button', { name: 'Stop Michael' }).waitFor()
    expect([(await playing()).length, await group.getByRole('button', { name: /^Stop/ }).count()]).toEqual([1, 1])
    await still(p, `talk-voice-hears-${size}`)
    // Heard is not chosen.
    expect(chosen).toEqual([])
    await group.getByRole('button', { name: 'Stop Michael' }).click()
    await group.getByRole('button', { name: 'Hear Michael' }).waitFor()
    expect(await playing()).toEqual([])
    // To its end it stops by itself.
    await group.getByRole('button', { name: 'Hear Puck' }).click()
    await group.getByRole('button', { name: 'Stop Puck' }).waitFor()
    await group.getByRole('button', { name: 'Hear Puck' }).waitFor({ timeout: 15_000 })

    await group.getByText('Michael (male)').click()
    await expect.poll(() => chosen).toEqual(['am_michael'])
    await expect.poll(() => group.getByRole('radio', { name: 'Michael (male)' }).isChecked()).toBe(true)
    // One that cannot be fetched: said, and the voice before it stays.
    await group.getByText('Sarah (female)').click()
    await layer.getByText('Sarah could not be downloaded. Try again.').waitFor()
    await expect.poll(() => group.getByRole('radio', { name: 'Michael (male)' }).isChecked()).toBe(true)
    // Away from the page nothing goes on speaking.
    await group.getByRole('button', { name: 'Hear Wendy' }).click()
    await expect.poll(async () => (await playing()).length).toBe(1)
    const sound = await p.locator('audio').elementHandle()
    if (size === 'phone') await p.getByRole('button', { name: 'Back', exact: true }).first().click()
    else await p.locator('.settings-nav-item', { hasText: /^My Account$|^Profiles?$|^Appearance$/ }).first().click()
    await group.waitFor({ state: 'detached' })
    expect(await sound!.evaluate((el) => (el as HTMLAudioElement).paused)).toBe(true)
  }
  await p.context().close()
}, 90_000)

test.skipIf(!ready || !behaviour || !sounds)('a sample that does not come turns a ring until it sounds; one that cannot is said, and is heard at the next press', async () => {
  let line: 'gone' | 'slow' | 'well' = 'gone'
  const { p, layer } = await page('phone', on, (q) => q.route((u) => u.pathname.endsWith('.mp3'), async (r) => {
    if (line === 'gone') return r.abort()
    if (line === 'slow') await new Promise((go) => setTimeout(go, 1500))
    await r.fallback()
  }))
  const group = p.getByRole('radiogroup', { name: 'Talk voice' }), hear = (name: string) => group.getByRole('button', { name: `Hear ${name}` })
  await hear('Bella').click()
  const said = layer.getByText('Bella could not be played. Try again.')
  await said.waitFor()
  await hear('Bella').waitFor()
  line = 'slow'
  await hear('Puck').click()
  await group.locator('button[aria-busy="true"]').waitFor()
  expect([await group.getByRole('button', { name: 'Stop Puck' }).count(), await said.count()]).toEqual([1, 0])
  await group.locator('button[aria-busy="true"]').waitFor({ state: 'detached' })
  await group.getByRole('button', { name: 'Stop Puck' }).click()
  await hear('Puck').waitFor()
  // Stopping it is no failure.
  expect(await layer.getByText('could not be played').count()).toBe(0)
  line = 'well'
  await hear('Bella').click()
  await group.getByRole('button', { name: 'Stop Bella' }).waitFor()
  await p.context().close()
}, 60_000)

test.skipIf(!ready || !behaviour)('no voice to choose while Talk is off, or where the hub has none to offer', async () => {
  const { p } = await page('desktop', {})
  expect(await p.getByRole('radiogroup', { name: 'Talk voice' }).count()).toBe(0)
  await p.context().close()
})

test.skipIf(!ready)('what this computer cannot run says why, takes the focus and is not picked', async () => {
  const { p, group, chosen, layer } = await page('phone', { options: [{ ...best, recommended: false, off: NO_CARD }, { ...light, recommended: true }] })
  await still(p, 'talk-setup-no-card')
  if (behaviour) {
    const off = group.getByRole('radio', { name: /Best/ })
    await group.getByText(NO_CARD).click({ force: true })
    await off.focus()
    await p.keyboard.press(' ')
    expect([await off.getAttribute('aria-disabled'), await off.isChecked(), chosen.length, await layer.getByRole('button', { name: 'Download' }).count()]).toEqual(['true', false, 0, 0])
  }
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('what is here already is changed without a question, and a hub that refuses has no Talk there', async () => {
  const { p, chosen, pick } = await page('desktop', { state: 'on', strength: 'best', options: [{ ...best, download_gb: 0 }, { ...light, download_gb: 0 }] })
  await still(p, 'talk-setup-on')
  if (behaviour) {
    await pick('Light')
    await expect.poll(() => chosen).toEqual(['light'])
    await p.context().close()
    const q = await f.page('desktop')
    let asked = 0
    await q.route('**/client/talk/setup', (r) => { asked++; return r.fulfill({ status: 403, json: { error: 'no' } }) })
    await f.go(q, `#/c/${f.demo.kimaki.id}`)
    await health(q, 'desktop')
    await q.locator('.settings-health-row').first().waitFor()
    await expect.poll(() => asked).toBeGreaterThan(0)
    await q.waitForTimeout(300)
    expect(await q.getByRole('radiogroup', { name: 'Talk', exact: true }).count()).toBe(0)
    await q.context().close()
  } else await p.context().close()
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`what he has already and needs parts, or stopped, has a button of its own, as its choice cannot be picked again: ${size}`, async () => {
  const { p, chosen, group, layer } = await page(size, { state: 'on', strength: 'best', options: [{ ...best, download_gb: 1.2 }, { ...light, download_gb: 0 }] })
  await still(p, `talk-setup-card-voice-${size}`)
  if (behaviour) {
    expect(await group.getByText('2.8 GB on the NVIDIA card and 3 GB of memory while you talk.').count()).toBe(1)
    await layer.getByText('Its voice can run on the card too').waitFor()
    await layer.getByRole('button', { name: 'Download' }).click()
    await layer.getByText("Best downloads 1.2 GB to the hub's computer.").waitFor()
    expect([chosen, await layer.getByText('Its voice can run on the card too').count()]).toEqual([[], 0])
    await layer.getByRole('button', { name: 'Download' }).click()
    await expect.poll(() => chosen).toEqual(['best'])
    await layer.getByText('Getting Best ready, 34%. You can go on meanwhile.').waitFor()
  }
  await p.context().close()
  const stopped = await page(size, { state: 'failed', strength: 'light', why: 'It stopped.', options: [best, { ...light, download_gb: 0 }] })
  await still(stopped.p, `talk-setup-stopped-${size}`)
  if (behaviour) {
    await stopped.layer.getByRole('button', { name: 'Try again' }).click()
    await expect.poll(() => stopped.chosen).toEqual(['light'])
  }
  await stopped.p.context().close()
}, 60_000)

test.skipIf(!ready || !behaviour)('set up by hand: it says so once, and offers no choice that cannot be made', async () => {
  const off = 'Talk was set up by hand on this hub, and is changed there.'
  const { p, group } = await page('desktop', { state: 'on', strength: null, by_hand: true, why: `On. ${off}`, options: [{ ...best, recommended: false, off }, { ...light, off }] })
  expect(await group.getByText(off).count()).toBe(1)
  expect(await group.getByRole('radio').count()).toBe(0)
  await p.close()
  // Its voice can be chosen where the hub is shown its folder.
  const voiced = await page('desktop', { state: 'on', strength: null, by_hand: true, why: `On. ${off}`, options: [{ ...best, recommended: false, off }, { ...light, off }], voice: 'af_heart' })
  await voiced.p.getByRole('radiogroup', { name: 'Talk voice' }).getByText('Michael (male)').click()
  await expect.poll(() => voiced.chosen).toEqual(['am_michael'])
  expect(await voiced.group.getByRole('radio').count()).toBe(0)
  await voiced.p.close()
})

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`among the first steps, once the agent is there: ${size}`, async () => {
  const { paths, config } = f.hub.options
  const home = await f.hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: config.guildId, name: 'general', type: 0 } })
  initHub(paths, { generalAgent: { channelId: home.id, machine: 'workstation' } })
  await f.hub.reload()
  const p = await f.page(size)
  await rewriteState(p, (state) => ({ ...state, first_steps: true }))
  let now: Record<string, unknown> = { state: 'none', strength: null, options: [best, light] }
  await p.route('**/client/talk/setup', (r) => {
    if (r.request().method() === 'PUT') now = { ...now, state: 'loading', percent: 34, strength: (r.request().postDataJSON() as { strength: string }).strength }
    return r.fulfill({ json: now })
  })
  await f.go(p, `#/c/${home.id}`)
  const row = p.locator('.welcome-step', { hasText: 'Talk' })
  await row.waitFor()
  await still(p, `talk-step-${size}`)
  expect((await p.locator('.start-steps .welcome-step b').allInnerTexts()).slice(0, 2)).toEqual(['Get the Vocorum app', 'Talk'])
  await row.click()
  const dialog = p.getByRole('dialog', { name: 'Talk' })
  await dialog.getByText('Best (recommended)').click()
  await dialog.getByRole('button', { name: 'Download' }).waitFor()
  await still(p, `talk-step-asked-${size}`)
  await dialog.getByRole('button', { name: 'Download' }).click()
  await p.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await expect.poll(() => row.innerText()).toContain('34%')
  await still(p, `talk-step-loading-${size}`)
  // Neither strength can run there, or he set Talk up himself: no row.
  for (const other of [{ options: [{ ...best, off: NO_CARD }, { ...light, off: 'No.' }], state: 'none', strength: null }, { state: 'on', strength: null, by_hand: true }]) {
    now = { ...now, ...other }
    await p.reload()
    await p.locator('.welcome-step').first().waitFor()
    await p.waitForTimeout(500)
    expect(await row.count()).toBe(0)
  }
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('no answer as the page opens: Talk comes by itself once the hub is back', async () => {
  const p = await f.page('desktop')
  let away = true
  await p.route('**/client/talk/setup', (r) => (away ? r.fulfill({ status: 503, json: { error: 'busy' } }) : r.fulfill({ json: { state: 'none', strength: null, options: [best, light] } })))
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await health(p, 'desktop')
  await p.locator('.settings-health-row').last().waitFor()
  const group = p.getByRole('radiogroup', { name: 'Talk', exact: true })
  await p.waitForTimeout(300)
  expect(await group.count()).toBe(0)
  away = false
  await p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
  await group.waitFor()
  await p.context().close()
}, 60_000)

// It stood under the shapes of the checks, and was pushed far down as they came.
test.skipIf(!ready || !behaviour)('Talk comes with the checks it stands under, in its place at once', async () => {
  let go = () => {}
  const held = new Promise<void>((r) => { go = r })
  const p = await f.page('desktop')
  try {
    await p.route('**/client/talk/setup', (r) => r.fulfill({ json: { state: 'none', strength: null, options: [best, light] } }))
    await p.route('**/client/setup/health*', async (r) => { await held; await r.fallback().catch(() => {}) })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.evaluate(() => {
      const seen: number[] = (window as unknown as { seen: number[] }).seen = []
      const look = () => {
        const talk = [...document.querySelectorAll<HTMLElement>('.settings-layer .settings-group')].find((g) => /^Talk/.test(g.innerText))
        if (talk && talk.offsetTop !== seen.at(-1)) seen.push(talk.offsetTop)
        requestAnimationFrame(look)
      }
      look()
    })
    await health(p, 'desktop')
    await p.locator('.settings-layer [aria-label="Checking setup and health"]').first().waitFor()
    await p.waitForTimeout(500)
    go()
    await p.getByRole('heading', { name: 'Talk', exact: true }).waitFor()
    await p.waitForTimeout(700)
    expect(await p.evaluate(() => (window as unknown as { seen: number[] }).seen.length)).toBe(1)
  } finally { go(); await p.context().close() }
}, 60_000)
