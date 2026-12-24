// Setup and health, Talk: the two strengths and Off, what cannot run and why, and the question before a download.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, still, type Fold } from './fold-kit.ts'
import { initHub } from '../src/config.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(() => f?.stop())

const best = { id: 'best', recommended: true, off: null as string | null, download_gb: 3.2, memory_gb: 2 }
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

async function page(size: 'desktop' | 'phone', first: object) {
  const p = await f.page(size)
  let now = { state: 'none', strength: null as string | null, options: [best, light], ...first } as Record<string, unknown>
  const chosen: string[] = []
  await p.route('**/client/talk/setup', (r) => {
    if (r.request().method() === 'PUT') {
      const { strength } = r.request().postDataJSON() as { strength: string }
      chosen.push(strength)
      now = { ...now, ...(strength === 'none' ? { state: 'none', strength: null } : { state: 'loading', strength, percent: 34 }) }
    }
    return r.fulfill({ json: now })
  })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await health(p, size)
  const group = p.getByRole('radiogroup', { name: 'Talk' })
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
    await layer.getByText("Best downloads 3.2 GB to the hub's computer.").waitFor()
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
    expect(await q.getByRole('radiogroup', { name: 'Talk' }).count()).toBe(0)
    await q.context().close()
  } else await p.context().close()
}, 60_000)

test.skipIf(!ready || !behaviour)('set up by hand: nothing is ticked, and Off cannot be chosen either', async () => {
  const off = 'Talk was set up by hand on this hub, and is changed there.'
  const { p, chosen, group } = await page('desktop', { state: 'on', strength: null, by_hand: true, why: `On. ${off}`, options: [{ ...best, recommended: false, off }, { ...light, off }] })
  expect(await group.getByRole('radio', { checked: true }).count()).toBe(0)
  await group.getByText('Off', { exact: true }).dispatchEvent('click')
  expect(chosen).toEqual([])
  expect(await group.getByText(off).count()).toBe(3)
  await p.close()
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
  const group = p.getByRole('radiogroup', { name: 'Talk' })
  await p.waitForTimeout(300)
  expect(await group.count()).toBe(0)
  away = false
  await p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
  await group.waitFor()
  await p.context().close()
}, 60_000)
