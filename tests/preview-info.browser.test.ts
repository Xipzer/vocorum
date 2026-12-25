// A small neutral note on previews from outside the hub: a link card the hub made (its picture
// is the hub's own file), one Discord made, and a picture that loads from another site carry it;
// a bot's own card and the hub's own pictures do not. Hover (tap on a phone) says what it gave
// away, with Turn off in Settings for the hub's previews and Don't show again. FOLD_SHOTS takes
// the cards in both themes, desktop and phone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
const ids: Record<string, string> = {}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const saved = await f.hub.attachments.save({ id: '1500000000000000001', filename: 'harbour.png', contentType: 'image/png', data: PNG, uploadedBy: 'hub:preview' })
  const hubPic = { url: saved.url, proxy_url: saved.url, width: 1200, height: 630 }
  const embeds: Record<string, unknown[]> = {
    hub: [{ type: 'article', url: 'https://example.com/harbour', title: 'Harbour survey results', description: 'The 2026 survey of the north harbour, with charts.', provider: { name: 'example.com' }, thumbnail: hubPic }],
    discord: [{ type: 'link', url: 'https://example.org/docs', title: 'Release docs', description: 'How to tag, build and announce.', provider: { name: 'example.org' }, thumbnail: { url: 'https://example.org/og.png', proxy_url: 'https://media.discordapp.net/external/abc/og.png', width: 200, height: 200 } }],
    rich: [{ type: 'rich', title: 'Deploy finished', description: 'kimaki.dev is live.', color: 0x22c55e }],
  }
  for (const [name, list] of Object.entries(embeds)) {
    const m = await f.demo.website.send(name === 'rich' ? 'Deploy report' : name === 'hub' ? 'https://example.com/harbour' : 'https://example.org/docs')
    await f.hub.twin.prisma.message.update({ where: { id: m.id }, data: { embeds: JSON.stringify(list) } })
    ids[name] = m.id
  }
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function chat(size: 'desktop' | 'phone' = 'desktop', theme: 'vocorum' | 'dark' = 'vocorum') {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
  // A hub that makes previews (Build's side): its feature and switch, and the switch's answer.
  await rewriteState(p, state => ({ ...state, features: [...state.features, 'link-previews'], link_previews: true }))
  await p.route('https://media.discordapp.net/**', (r) => r.fulfill({ contentType: 'image/png', body: PNG }))
  await p.route('**/client/link-previews', (r) => r.fulfill({ json: { on: (r.request().postDataJSON() as { on: boolean }).on } }))
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator(`#m-${ids['rich']} .embed-card`).waitFor()
  return p
}
const card = (p: Page, name: string) => p.locator(`#m-${ids[name]} .embed-card`)

test.skipIf(!behaviour)('the note sits on the hub’s and Discord’s link cards, not on a bot’s own card; hover tells what it gave away', async () => {
  const p = await chat()
  expect(await card(p, 'hub').locator('.preview-info-dot').count()).toBe(1)
  expect(await card(p, 'discord').locator('.preview-info-dot').count()).toBe(1)
  expect(await card(p, 'rich').locator('.preview-info-dot').count()).toBe(0)
  // At the card's top right, neutral: the faint text colour, not an alarm.
  const [dot, box] = await Promise.all([card(p, 'hub').locator('.preview-info-dot').boundingBox(), card(p, 'hub').boundingBox()])
  expect(box!.x + box!.width - (dot!.x + dot!.width)).toBeLessThanOrEqual(8)
  expect(dot!.y - box!.y).toBeLessThanOrEqual(8)
  const faint = await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--text-faint').trim())
  expect(await card(p, 'hub').locator('.preview-info-dot').evaluate((e, c) => { const probe = document.createElement('i'); probe.style.color = c; document.body.append(probe); const want = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(e).color === want }, faint)).toBe(true)
  await card(p, 'hub').locator('.preview-info-dot').hover()
  const pop = card(p, 'hub').locator('.preview-info-pop')
  expect(await pop.locator('.preview-info-text').allInnerTexts()).toEqual(['To make this preview your hub fetched the page, so the site saw a visit from your hub.', 'Opening a link can also let the site track that it was opened.'])
  await expect(pop.getByRole('button', { name: 'Turn off in Settings' }).count()).resolves.toBe(1)
  await card(p, 'discord').locator('.preview-info-dot').hover()
  expect(await card(p, 'discord').locator('.preview-info-text').first().innerText()).toMatch(/^Discord made this preview/)
  expect(await card(p, 'discord').getByRole('button', { name: 'Turn off in Settings' }).count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Turn off in Settings opens Privacy with the switch; Don’t show again hides every note on this device, and Settings brings them back', async () => {
  const p = await chat()
  await card(p, 'hub').locator('.preview-info-dot').hover()
  await card(p, 'hub').getByRole('button', { name: 'Turn off in Settings' }).click()
  await p.getByRole('switch', { name: 'Link previews' }).waitFor()
  await p.keyboard.press('Escape')
  await card(p, 'hub').locator('.preview-info-dot').hover()
  await card(p, 'hub').getByRole('button', { name: "Don't show again" }).click()
  await expect.poll(() => p.locator('.preview-info-dot').count()).toBe(0)
  expect(await p.evaluate(() => localStorage.getItem('preview-info-hidden'))).toBe('1')
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User Settings' }).click()
  await p.getByRole('button', { name: 'Privacy', exact: true }).first().click()
  await p.getByRole('button', { name: 'Show again' }).click()
  await p.keyboard.press('Escape')
  await expect.poll(() => p.locator('.preview-info-dot').count()).toBe(2)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('on a phone a tap opens the note and a tap elsewhere closes it', async () => {
  const p = await chat('phone')
  await card(p, 'hub').locator('.preview-info-dot').tap()
  await card(p, 'hub').locator('.preview-info-pop').waitFor()
  await p.locator('.chat-header').first().tap()
  await expect.poll(() => card(p, 'hub').locator('.preview-info-pop').count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('under a finger the note is 44 to press, drawn as it was, and the picture and the title stay their own', async () => {
  const p = await chat('phone')
  for (const name of ['hub', 'discord']) {
    await card(p, name).scrollIntoViewIfNeeded()
    expect(await card(p, name).evaluate((el) => {
      const dot = el.querySelector('.preview-info-dot')!, r = dot.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2
      const at = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('.preview-info-dot') ?? null
      const title = document.createRange(); title.selectNodeContents([...el.querySelectorAll('a')].find((a) => a.textContent)!)
      const words = title.getClientRects()[0]!, thumb = el.querySelector('.embed-thumb')?.getBoundingClientRect()
      return {
        drawn: [r.width, r.height], reach: [[-21, 0], [21, 0], [0, -21], [0, 21], [-21, 21], [21, -21]].every(([dx, dy]) => at(x + dx!, y + dy!) === dot),
        title: !at(words.left + 4, words.top + words.height / 2), picture: !thumb || !at(thumb.left + thumb.width / 3, thumb.top + thumb.height * 2 / 3),
      }
    }), name).toEqual({ drawn: [22, 22], reach: true, title: true, picture: true })
  }
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('end to end: a link sent here gets the hub’s card and its note; the owner’s switch in Privacy turns previews off on the hub', async () => {
  const PAGE = '<title>Tide tables</title><meta property="og:site_name" content="Harbour office"><meta property="og:description" content="Times for the week"><meta property="og:image" content="https://tides.example/card.png">'
  f.hub.linkPreviews.fetcher = async (url, accept) => {
    if (url === 'https://tides.example/week') return { url: new URL(url), type: 'text/html; charset=utf-8', body: Buffer.from(PAGE) }
    if (url.endsWith('.png') && accept.includes('image')) return { url: new URL(url), type: 'image/png', body: PNG }
    throw new Error('offline')
  }
  // The real hub this time: no stand-in for its state or switch (only Discord's picture, from the
  // seeded card earlier in this chat).
  const p = await f.page('desktop')
  await p.route('https://media.discordapp.net/**', (r) => r.fulfill({ contentType: 'image/png', body: PNG }))
  await f.go(p, `#/c/${f.demo.website.id}`)
  const box = p.locator('.composer textarea').first()
  await box.fill('the tides for this week https://tides.example/week')
  await box.press('Enter')
  const made = p.locator('.message', { hasText: 'the tides for this week' }).last().locator('.embed-card')
  await made.locator('.embed-heading', { hasText: 'Tide tables' }).waitFor({ timeout: 15_000 })
  expect(await made.locator('.embed-provider').innerText()).toBe('Harbour office')
  // Its picture is the hub's own file, so the note says the hub fetched the page.
  await made.locator('.preview-info-dot').hover()
  expect(await made.locator('.preview-info-text').first().innerText()).toMatch(/^To make this preview your hub fetched the page/)
  await made.getByRole('button', { name: 'Turn off in Settings' }).click()
  const sw = p.getByRole('switch', { name: 'Link previews' })
  expect(await sw.getAttribute('aria-checked')).toBe('true')
  await sw.click()
  await expect.poll(() => f.hub.linkPreviews.enabled).toBe(false)
  await expect.poll(() => sw.getAttribute('aria-checked')).toBe('false')
  await sw.click()
  await expect.poll(() => f.hub.linkPreviews.enabled).toBe(true)
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  for (const size of ['desktop', 'phone'] as const)
    test.skipIf(!stills)(`stills: previews and the note, ${size}, ${theme} theme`, async () => {
      const p = await chat(size, theme)
      await card(p, 'hub').scrollIntoViewIfNeeded()
      await still(p, `preview-cards-${size}-${theme}`)
      if (size === 'phone') await card(p, 'hub').locator('.preview-info-dot').tap()
      else await card(p, 'hub').locator('.preview-info-dot').hover()
      await card(p, 'hub').locator('.preview-info-pop').waitFor()
      await still(p, `preview-note-${size}-${theme}`, undefined, size === 'desktop' ? { pointer: { x: 0, y: 0 } } : {})
      await p.context().close()
    }, 90_000)
