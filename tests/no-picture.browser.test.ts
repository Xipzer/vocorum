// Whoever has no picture is a colour of their own with the app's sign on it, the same wherever they show: a grey circle with
// a letter said neither who it is nor that a picture is missing, and looked like one that had not loaded.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ownColour } from '../src/own-colour.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const SAM = '970000000000000001', MIA = '980000000004194304'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  for (const [id, username, globalName, avatar] of [[SAM, 'sam', 'Sam', null], [MIA, 'mia', 'Mia', 'd1scordh4sh']] as const) {
    await f.hub.twin.mirrorUser({ id, username, globalName, avatar })
    await f.hub.twin.mirrorMember({ guildId: f.hub.options.config.guildId, userId: id })
    await f.hub.twin.simulateUserMessage({ channelId: f.demo.website.id, userId: id, content: `Morning, ${globalName} here.` })
  }
  await f.hub.settings.setMirroredAvatar(MIA, PNG)
}, 120_000)
afterAll(() => f?.stop())

const rgb = (of: string) => { const hex = ownColour(of); return `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})` }
/** What stands in the circle: its ground, the sign and its colour, and any words. */
const face = (l: Locator) => l.locator('.avatar').first().evaluate((el) => {
  const sign = el.querySelector('svg'), at = el.getBoundingClientRect(), mark = sign?.querySelector('path')?.getBoundingClientRect()
  return {
    ground: getComputedStyle(el).backgroundColor, words: el.textContent, sign: mark && getComputedStyle(sign!.querySelector('path')!).stroke,
    middle: mark && Math.abs(mark.x + mark.width / 2 - at.x - at.width / 2) < 1,
    // As far below the middle as the eye wants in a circle (ROUND_V).
    low: mark && Math.round(((mark.y + mark.height / 2 - at.y - at.height / 2) / at.height) * 48),
    wide: mark && mark.width > at.width * 0.4 && mark.width < at.width * 0.7,
  }
})
const plain = (of: string) => ({ ground: rgb(of), words: '', sign: 'rgb(255, 255, 255)', middle: true, low: 2, wide: true })
const said = (p: Page, words: string) => p.locator('.chat-history .message', { hasText: words }).first()

for (const size of ['desktop', 'phone'] as const) for (const theme of ['dark', 'light'] as const)
  test.skipIf(!behaviour)(`${size}, ${theme}: a person's colour is the same in the chat, on their card, on the card's banner and over a chat with them`, async () => {
    const p = await f.page(size, { theme }, { ios: size === 'phone', touch: size === 'phone' })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      const row = said(p, 'Morning, Sam here.')
      await row.waitFor()
      await expect.poll(() => face(row)).toEqual(plain(SAM))
      const picture = row.locator('.avatar').first()
      await (size === 'phone' ? picture.tap() : picture.click())
      const card = p.locator('.profile-sheet')
      await card.locator('.profile-name').waitFor()
      expect(await face(card)).toEqual(plain(SAM))
      expect(await card.locator('.profile-banner').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(rgb(SAM))
      // The head of a chat colours the icons in it, and would the sign too.
      if (size === 'phone') await card.getByRole('button', { name: 'Message', exact: true }).tap()
      else { await card.getByRole('textbox', { name: 'Message @Sam' }).fill('Hello'); await p.keyboard.press('Enter') }
      const head = p.locator('.app > .chat .chat-header .chat-title')
      await expect.poll(() => head.textContent()).toBe('Sam')
      expect(await face(head)).toEqual(plain(SAM))
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('a computer has one by its name, in the chat, among the members and in Machines', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.getByRole('button', { name: 'Members', exact: true }).click()
    const member = p.locator('.members-panel .member', { hasText: /workstation/i }).first()
    await member.waitFor()
    await expect.poll(() => face(member)).toEqual(plain('workstation'))
    await expect.poll(() => face(p.locator('.chat-history .message:has(.author-avatar)').last())).toEqual(plain('workstation'))
    await p.getByRole('button', { name: /^Machines/ }).first().click()
    await expect.poll(() => face(p.locator('.db-machine-icon').first())).toEqual(plain('workstation'))
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a picture that is on its way is no colour first: the colour says that there is none', async () => {
  const p = await f.page('desktop')
  try {
    let send = () => {}
    const sent = new Promise<void>((done) => { send = done })
    await p.route(`**/client/avatars/${MIA}*`, async (r) => { await sent; await r.continue() })
    await f.go(p, `#/c/${f.demo.website.id}`)
    const row = said(p, 'Morning, Mia here.')
    await row.waitFor()
    await p.waitForTimeout(1_000)
    expect(await row.locator('.avatar').first().evaluate((el) => [el.tagName, el.classList.contains('plain')])).toEqual(['IMG', false])
    // As long as nobody would wait for a picture without wondering, the colour comes after all.
    await expect.poll(() => row.locator('.avatar.plain').count(), { timeout: 5_000 }).toBe(1)
    send()
    await expect.poll(() => row.locator('.avatar').first().evaluate((el) => el instanceof HTMLImageElement && el.naturalWidth > 0)).toBe(true)
  } finally { await p.context().close() }
}, 60_000)
