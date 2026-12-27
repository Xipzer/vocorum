// What stands for a list on its way stands in the very boxes of that list (web/src/Outlines.tsx): its heading, its rows, their
// picture, name and words are where those that come will be, and what stands beside it does not leap as they come. Walked over
// every surface of the app on a slow line, so a new one is held to it by itself.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { loadsOf, watchLoads, type Load } from './loading-kit.ts'
import { fillSurfaces, kept, SURFACES, walkSurfaces, type Filled, type Screen, type Surface, type Walk } from './surfaces-kit.ts'

let f: Fold, s: Filled
beforeAll(async () => { if (!behaviour) return; process.env['VOCORUM_DOCK'] = '1'; f = await startFold({ motion: true }); s = await fillSurfaces(f) }, 180_000)
afterAll(async () => { delete process.env['VOCORUM_DOCK']; await f?.stop() })

const SCREENS = ['computer', 'iPad', 'phone'] as const
/** A list that comes in under others, which are read in the same time: how much those take is not known before. */
const UNDER_OTHERS = /^(computer: Loading inbox|\w+: Loading members)$/
/** Where the rows are known before they are read: how many, and how they look. */
const KNOWN = /members|reactions|options|models|levels/
/** What an empty list says in the place of its rows. */
const EMPTY = /^(No|Nothing|Docked chats are locked)\b/

const wrong = (screen: Screen, load: Load) => {
  const who = `${screen}: ${load.label}`, all: string[] = []
  // A whole room that waits has the mark in its middle; a list in outline is a few rows of one that stands there.
  if (load.mark && (Math.abs(load.mark[0]) > 4 || Math.abs(load.mark[1]) > 10)) all.push(`${who}: the mark is ${load.mark.join(', ')} px off the middle of its room`)
  if (load.wall > 0.6 && !KNOWN.test(load.label)) all.push(`${who}: a wall of outlines, over ${Math.round(load.wall * 100)}% of its room`)
  if (EMPTY.test(load.said) || !load.said) return all
  if (!load.room && !load.own) all.push(`${who}: none of its boxes is one of the list's, which says ${load.said}`)
  if (load.still && !UNDER_OTHERS.test(who)) for (const o of load.off) {
    if (Math.abs(o.y) > 1.5) all.push(`${who}: ${o.box} comes ${o.y} px lower`)
    // What is as wide as the one that came is a row or a picture; words are as wide as they are.
    if (Math.abs(o.wide) <= 1.5 && Math.abs(o.x) > 1.5 && !/num|time|age/.test(o.box)) all.push(`${who}: ${o.box} comes ${o.x} px to the right`)
    if (o.mark > 1.5) all.push(`${who}: the picture in ${o.box} comes ${o.mark} px off`)
  }
  if (Math.abs(load.jump) > 8 && Math.abs(load.jump) > Math.abs(load.moved) / 2) all.push(`${who}: ${load.what} leaps ${load.jump} px of ${load.moved} as it comes`)
  return all
}

/** Opened for a while: in its first second a chat has all of itself at once. */
const open = async ({ p, f }: Walk, id: string) => { await f.go(p, `#/c/${id}`); await p.locator('.app > .chat .message').first().waitFor(); await p.waitForTimeout(1200) }
const header = async (at: Walk) => { if (at.touch) await at.press(at.p.locator('.chat-header .chat-title')); else await at.press(at.p.locator('.chat-header').getByRole('button', { name: 'More', exact: true })) }
/** The lists the walk itself finds empty, or long read. */
const LISTS: Surface[] = [
  { name: 'found in a thread', walk: async (at) => {
    const { p, press, look, s } = at
    await open(at, s.cards.id)
    if (at.touch) await press(p.locator('.chat-header .chat-title')); else { await p.keyboard.press('Control+f'); await p.getByRole('textbox', { name: 'Search messages' }).first().fill('a') }
    for (const name of ['Links', 'Files', 'Media']) { await press(p.locator('.channel-panel, .search-panel').getByRole('tab', { name: new RegExp(`^${name}`) }).first()); await p.waitForTimeout(900); await look(`Found, ${name}`) }
  } },
  { name: 'linked sessions', on: ['computer'], walk: async (at) => {
    await open(at, at.s.pier.id); await header(at)
    await at.press(at.p.getByRole('menuitem', { name: /^Linked Sessions/ })); await at.p.locator('.link-item').last().waitFor(); await at.look('Linked sessions')
  } },
  { name: 'cards of a thread', walk: async (at) => {
    const { p, look, s } = at, box = p.locator('.app > .chat .composer textarea').first()
    for (const [id, name] of [[s.pier.id, 'links'], [s.cards.id, 'workspace']] as const) {
      await open(at, id); await box.fill(`/${name}`); await p.getByRole('listbox', { name: 'Commands' }).getByRole('option').first().waitFor(); await box.press('Enter')
      await p.locator('.vcard .vcard-row').first().waitFor(); await look(`Command, ${name}`); await p.keyboard.press('Escape')
    }
  } },
  { name: 'what he keeps', on: ['computer'], walk: async (at) => {
    const { p, press, look } = at
    await kept(at); await open(at, at.f.demo.website.id); await press(p.locator('.inbox-button').first()); await p.waitForTimeout(1500)
    for (const name of ['Bookmarks', 'Reminders', 'Mentions']) { await press(p.locator('.inbox-panel').getByRole('tab', { name })); await p.waitForTimeout(300); await look(`Inbox, ${name}`) }
  } },
  { name: 'reactions', walk: async (at) => {
    const { p, look, f } = at, post = await f.demo.website.send('Which flag?')
    await post.react('👍'); await open(at, f.demo.website.id)
    if (at.touch) {
      const pill = p.locator(`#m-${post.id} .reaction`).first(), at = (await pill.boundingBox())!, finger = { pointerType: 'touch', pointerId: 7, isPrimary: true, bubbles: true, button: 0, buttons: 1, clientX: at.x + 9, clientY: at.y + 9 }
      await pill.dispatchEvent('pointerdown', finger); await p.waitForTimeout(700); await pill.dispatchEvent('pointerup', { ...finger, buttons: 0 })
    } else { await p.locator(`#m-${post.id}`).click({ button: 'right' }); await p.getByRole('menuitem', { name: 'Reactions', exact: true }).first().dispatchEvent('click') }
    await p.locator('.reactions-user').first().waitFor(); await look('Reactions'); await post.delete()
  } },
  { name: 'options of a command', walk: async (at) => {
    const { p, press, look, f } = at
    await p.route('**/client/autocomplete', (r) => r.fulfill({ json: { choices: [{ name: 'First', value: '1' }, { name: 'Second', value: '2' }] } }))
    await open(at, f.demo.website.id); await p.locator('.app > .chat .composer textarea').first().fill('/pick-one')
    await press(p.getByRole('listbox', { name: 'Commands' }).locator('.slash-item').first())
    await p.locator('.slash-choices [role=option]').first().waitFor(); await look('Options')
  } },
]

const walked = async (screen: Screen, name: string, of: Surface[]) => {
  const all = new Set<string>()
  const missed = await walkSurfaces(f, s, screen, async (p) => { await p.waitForTimeout(1500); for (const load of await loadsOf(p)) for (const said of wrong(screen, load)) all.add(said) }, new RegExp(`^(${name})$`), undefined, of, watchLoads)
  expect([...all]).toEqual([])
  expect(missed).toEqual([])
}

beforeAll(async () => { if (behaviour) await f.demo.bot.application!.commands.create({ name: 'pick-one', description: 'Pick', options: [{ type: 3, name: 'item', description: 'Which', required: true, autocomplete: true }] }, f.hub.options.config.guildId) }, 60_000)

for (const screen of SCREENS) test.skipIf(!behaviour)(`${screen}: lists with something in them come where their outline stood`, () => walked(screen, '.*', LISTS), 180_000)

// A handful of surfaces a test; those of a round before a release go on where the round before ended.
const SOME = 6, parts = SCREENS.flatMap((screen) => { const names = SURFACES.filter((one) => !one.on || one.on.includes(screen)).map((one) => one.name); return Array.from({ length: Math.ceil(names.length / SOME) }, (_, i) => [screen, names.slice(i * SOME, (i + 1) * SOME)] as const) })
for (const [screen, names] of inTurn(parts, 5)) test.skipIf(!behaviour)(`${screen}: what comes stands where its outline stood: ${names.join(', ')}`, () => walked(screen, names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), SURFACES), 240_000)

