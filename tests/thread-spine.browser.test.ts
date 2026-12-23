// A thread's card against Discord's desktop app (his side-by-side capture of 12 Dec, the same server and
// channel in two 2560 windows, 1:1 CSS pixels):
// - a message that started a thread has a spine: a 2px line in the reply spine's colour from 4px under the
//   author's avatar, centred on it, down and round an 8px corner into the card, ending 3px short of the
//   card's left side, 31px down from the card's top (its lower edge);
// - "X started a thread" rows draw the thread glyph (the one a thread's header shows), 18px of ink centred
//   on the avatar column, in the row's quiet grey, and the same spine from 4px under it into the card;
// - a private channel's header draws the same locked glyph as its row in the channel list.
// On a phone, against Discord's iPhone app (crawl 1032, shot 008, 440pt at 3x): the card is 56pt with 12pt
// corners and 16pt inside its sides; the spine is 36 to 38 across, from 3 under the avatar to 27 down the card.
// FOLD_SHOTS takes the three at 1600x1000 in the Vocorum and Dark themes.

import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../web/src/perms.ts'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold
const made: Record<string, string> = {}
let started = ''
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const guild = f.hub.options.config.guildId
  const owner = await pairedDevice(f.hub, 'thread-spine')
  // As Create Channel's Private switch makes one: @everyone may not view it, its maker may.
  const secret = [{ id: guild, type: 0, allow: '0', deny: String(P.VIEW_CHANNEL) }, { id: f.owner, type: 1, allow: String(P.VIEW_CHANNEL), deny: '0' }]
  for (const [name, type, hidden] of [['war-room', 0, true], ['open-plaza', 0, false], ['dispatches', 5, true]] as const)
    made[name] = (await owner.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name, type, ...(hidden && { permission_overwrites: secret }) } })).id as string
  // A thread started from the channel rather than a message, with its "started a thread" notice as
  // mirrored from Discord: the notice and the thread share one id, its reference names the thread.
  const thread = await f.demo.kimaki.threads.create({ name: 'Rollout checklist' })
  await thread.send('Underway.')
  started = thread.id
  await f.hub.twin.prisma.message.create({ data: { id: thread.id, channelId: f.demo.kimaki.id, authorId: f.owner, content: 'Rollout checklist', type: 18, messageReference: JSON.stringify({ channel_id: thread.id, guild_id: guild }) } })
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number }
const rect = (el: Element): Box => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } }

/** The spine beside a card, with the card, and what it is drawn from. */
const spine = (p: Page, row: string) =>
  p.locator(row).first().evaluate((m) => {
    const r = (el: Element | null) => { if (!el) return null; const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height } }
    const s = m.querySelector('.thread-spine')
    const cs = s && getComputedStyle(s)
    const probe = document.createElement('i')
    probe.style.color = 'var(--spine)'
    document.body.append(probe)
    const token = getComputedStyle(probe).color
    probe.remove()
    return {
      row: r(m),
      spine: r(s),
      card: r(m.querySelector('.thread-card')),
      avatar: r(m.querySelector('.message-head .avatar.inline')),
      glyph: r(m.querySelector(':scope > svg path')),
      lines: cs && [cs.borderLeftWidth, cs.borderBottomWidth, cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomLeftRadius],
      colour: cs && [cs.borderLeftColor, cs.borderBottomColor],
      token,
    }
  })

/** The line's own geometry against the card, the same under a message and a "started a thread" row. */
function intoCard(s: { spine: Box | null; card: Box | null; lines: string[] | null; colour: string[] | null; token: string }) {
  expect(s.spine).not.toBeNull()
  expect(s.lines).toEqual(['2px', '2px', '0px', '0px', '8px'])
  expect(s.colour).toEqual([s.token, s.token])
  // It ends 3px short of the card, its lower edge 31px down the card's side.
  expect(s.card!.left - s.spine!.right).toBe(3)
  expect(s.spine!.bottom - s.card!.top).toBe(31)
}

const STARTER = '.messages .message:not(.system):has(.thread-card)'
const STARTED = '.messages .message.system.thread-created'

test.skipIf(!behaviour)('a computer: a message that started a thread has the spine from under its avatar into the card', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator(STARTER).first().waitFor()
  const s = await spine(p, STARTER)
  intoCard(s)
  // Centred on the 40px avatar (its 2px straddle the middle), from 4px under it.
  expect(s.spine!.left).toBe(s.avatar!.left + s.avatar!.width / 2 - 1)
  expect(s.spine!.top - s.avatar!.bottom).toBe(4)
  // It is drawing only: a click on it opens nothing.
  expect(await p.locator(`${STARTER} .thread-spine`).first().evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a computer: "started a thread" draws the thread glyph on the avatar column, and the spine from it', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  // The thread glyph is the one a thread's own header shows.
  await f.go(p, `#/c/${started}`)
  const header = await p.locator('.chat-header .chat-title .title-icon path').first().getAttribute('d')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator(STARTED).first().waitFor()
  expect(await p.locator(`${STARTED} > svg path`).first().getAttribute('d')).toBe(header)
  const s = await spine(p, STARTED)
  // 18px of ink centred on the avatar column (Discord's 40px avatar at 16), its colour Discord's quiet grey.
  expect(Math.abs(s.glyph!.width - 18)).toBeLessThanOrEqual(1)
  expect(Math.round(s.glyph!.height)).toBe(18)
  expect(s.glyph!.left + s.glyph!.width / 2 - s.row!.left).toBeCloseTo(36, 0)
  expect(await p.locator(`${STARTED} > svg`).first().evaluate((el) => getComputedStyle(el).color)).toBe('rgb(129, 130, 138)')
  intoCard(s)
  expect(s.spine!.left - s.row!.left).toBe(35)
  expect(Math.round(s.spine!.top - s.glyph!.bottom)).toBe(4)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a phone: the card and its spine stand where Discord\'s iPhone app has them', async () => {
  const p = await f.page({ width: 440, height: 956 }, { theme: 'dark' }, { touch: true, ios: true })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator(STARTED).first().waitFor()
  for (const [row, short, sides, above] of [[STARTER, 3, [68, 424], 5], [STARTED, 15, [68, 408], 9]] as const) {
    const s = await spine(p, row)
    expect(s.lines).toEqual(['2px', '2px', '0px', '0px', '8px'])
    expect(s.colour).toEqual([s.token, s.token])
    expect([s.card!.left, s.card!.right]).toEqual(sides)
    expect(s.card!.height).toBe(56)
    expect(s.spine!.left).toBe(36)
    expect(s.card!.left - s.spine!.right).toBe(short)
    expect(s.spine!.bottom - s.card!.top).toBe(27)
    if (s.avatar) expect(s.spine!.top - s.avatar.bottom).toBe(3)
    else expect(Math.abs(s.spine!.top - s.glyph!.bottom - 3)).toBeLessThanOrEqual(1)
    const card = await p.locator(`${row} .thread-card`).first().evaluate((el) => {
      const box = el.getBoundingClientRect()
      const name = el.querySelector('.thread-card-name')!.getBoundingClientRect(), meta = el.querySelector('.thread-card-meta')!.getBoundingClientRect()
      return { corner: getComputedStyle(el).borderRadius, sides: [name.left - box.left, box.right - name.right], lines: [name.top - box.top, name.height, meta.top - name.bottom, meta.height] }
    })
    expect(card).toEqual({ corner: '12px', sides: [16, 16], lines: [8, 19, 2, 19] })
    // From the foot of the last line of words above it.
    expect(await p.locator(row).first().evaluate((el) => {
      const words = document.createRange(); words.selectNodeContents(el.querySelector('.clip > span, .markdown')!)
      const line = parseFloat(getComputedStyle(el.querySelector('.clip > span, .markdown .paragraph, .markdown p, .markdown')!).lineHeight)
      const last = [...words.getClientRects()].at(-1)!
      return Math.round(el.querySelector('.thread-card')!.getBoundingClientRect().top - (last.top + last.height / 2 + line / 2))
    })).toBe(above)
  }
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a computer: a private channel\'s header draws its glyph with the lock, as its row does', async () => {
  const p = await f.page('desktop')
  for (const [name, locked] of [['war-room', true], ['dispatches', true], ['open-plaza', false]] as const) {
    await f.go(p, `#/c/${made[name]}`)
    const title = p.locator('.chat-header .chat-title .title-icon path').first()
    await title.waitFor({ state: 'attached' })
    const head = await title.getAttribute('d')
    const listed = await p.locator(`.sidebar [data-nav="${made[name]}"] .hash path`).first().getAttribute('d', { timeout: 2000 }).catch(() => null)
    if (locked) expect(head).toBe(listed)
    else expect(listed).toBeNull()
    expect(await p.locator(`.sidebar [data-nav="${made[name]}"]`).getAttribute('data-private')).toBe(locked ? 'true' : null)
  }
  // A plain channel keeps its plain #, a private one does not.
  await f.go(p, `#/c/${made['open-plaza']}`)
  const plain = await p.locator('.chat-header .chat-title .title-icon path').first().getAttribute('d')
  await f.go(p, `#/c/${made['war-room']}`)
  expect(await p.locator('.chat-header .chat-title .title-icon path').first().getAttribute('d')).not.toBe(plain)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a computer: the header\'s buttons are Discord\'s in Discord\'s order, then ours, then search', async () => {
  const p = await f.page('desktop')
  // A session thread under #kimaki has every one of them (its Workspace and Linked sessions too).
  await f.go(p, `#/c/${started}`)
  await p.locator('.chat-header .chat-actions .search-field').first().waitFor()
  const order = await p.locator('.chat-header .chat-actions').first().evaluate((bar) =>
    [...bar.querySelectorAll<HTMLElement>('button, a')]
      .filter((el) => el.getBoundingClientRect().width > 0 && !el.parentElement?.closest('.search-field'))
      .map((el) => (el.matches('.search-field') ? 'Search' : (el.getAttribute('aria-label') ?? '').replace(/:.*/, ''))))
  expect(order).toEqual(['Threads', 'Notification settings', 'Pinned messages', 'Members', 'Workspace', 'Linked sessions', 'More', 'Search'])
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: the spine, a started-a-thread row and a private header, ${theme} theme`, async () => {
    const p = await f.page({ width: 1600, height: 1000 }, theme === 'dark' ? { theme: 'dark' } : {})
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator(STARTER).first().scrollIntoViewIfNeeded()
    await still(p, `spine-starter-${theme}`, p.locator(STARTER))
    await p.locator(STARTED).first().scrollIntoViewIfNeeded()
    await still(p, `spine-started-${theme}`, p.locator(STARTED))
    await f.go(p, `#/c/${made['war-room']}`)
    await p.locator('.chat-header .title-icon').first().waitFor()
    await still(p, `spine-header-${theme}`, p.locator('.chat-header .chat-title'))
    await p.context().close()
  }, 60_000)
