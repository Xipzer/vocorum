// Rows that stand under each other leave nothing empty between them (--row-reach, 52-accessibility.css): a press in a gap of
// a few px is the row's over it or under it, and nothing to press loses its own px to that. On every surface and in its states,
// under a mouse and under a finger. What stays empty is named here (MEANT), with the reason.
// A round takes one of the walks. SURFACES= and STRIPS_ON= are regexes; STRIPS_OUT=<dir> writes all that was found.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, behaviour, startFold, type Fold } from './fold-kit.ts'
import { inTurn, rewriteState } from './helpers.ts'
import { STATES } from './states-kit.ts'
import { strips, type Strip } from './strips-kit.ts'
import { channels, fillSurfaces, SURFACES, walkSurfaces, type Filled, type Surface } from './surfaces-kit.ts'

let f: Fold, s: Filled
beforeAll(async () => {
  if (!behaviour) return
  process.env['VOCORUM_DOCK'] = '1'
  f = await startFold()
  s = await fillSurfaces(f)
}, 240_000)
afterAll(async () => { delete process.env['VOCORUM_DOCK']; await f?.stop() })

/** Rows of one list that keep what is empty between them, by the names of both. */
const MEANT: Array<[RegExp, string]> = [
  [/^button\.poll-answer/, 'a press votes at once'],
  [/^button\.spoiler-file/, 'covers in a message: a press shows at once what one of them hides'],
  [/^button\.button\b/, 'buttons with their own outline, side by side until there is no room'],
  [/^(label|button)\.(colour-swatch|settings-theme|image-editor-)/, 'a grid: what is empty there lies between four'],
  [/^(button|a)\.icon-button/, 'the tools at the end of two rows, and the rows are between them'],
  [/^button\.tab\b/, 'two bars: the tabs of a page, and those of what it shows'],
  [/^(a\.mention|button\.line-link|span\.spoiler)/, 'words of a text, a line apart'],
  [/^(a|button)\.(file-link|text-file-name)/, 'the cards of two files in a message: each is reached as far as its edge'],
]
/** What lies over the whole of others on purpose. */
const OVER = /^button\.message-choice/ // While messages are picked, a press anywhere on one picks it.
const isField = (name: string) => /^(input|textarea|select|label\.(field|settings-field|settings-label|secret-ask-named|search))\b/.test(name)
const rows = (one: Strip) => (one.kind || one.wide) && !isField(one.over) && !isField(one.under)
const left = (one: Strip) => MEANT.some(([name]) => name.test(one.over) && name.test(one.under))

/** Lists that stand folded on every surface of the kits. */
const UNFOLDED: Surface[] = [
  { name: 'linked sessions', walk: async (at) => {
    const { p, press, look, s } = at
    await p.route(`**/client/channels/${s.pier.id}/links`, (r) => r.fulfill({ json: { links: [1, 2, 3].map((n) => ({ id: `910${n}`, kind: 'link', name: `Berth ${n}` })) } }))
    await channels(at, s.pier.id)
    await press(p.locator('.sidebar .link-chip')); await p.locator('.sidebar .linked-row').nth(2).waitFor()
    await atRest(p, '.channel-list'); await look('Channels, linked sessions under their thread')
  } },
  { name: 'all first steps', walk: async ({ p, press, look, f, s }) => {
    await rewriteState(p, (state) => ({ ...state, hub_owner: true, first_steps: true, agent: 'connected', machines: ['studio'], general_agent: { channel_id: s.quiet.id, machine: 'studio' } }))
    await p.route('**/client/setup/extras', (r) => r.fulfill({ json: ['usage', 'backup', 'updates'].map((id) => ({ id, state: 'off', line: 'What it is, in a few words' })) }))
    await f.go(p, `#/c/${s.quiet.id}`)
    await p.locator('.welcome-extras').waitFor()
    // Who opened them once finds them open.
    for (const [line, where] of [['.welcome-more', 'First steps, all of them'], ['.extras-head > .welcome-text', 'First steps, all it can do']] as const) {
      if (await p.locator(line).getAttribute('aria-expanded') === 'false') await press(p.locator(line))
      await atRest(p, '.welcome-steps'); await look(where)
    }
  } },
]

const WALKS = (['computer', 'phone'] as const).flatMap((screen) => [
  { name: `${screen}`, screen, surfaces: SURFACES },
  { name: `${screen}, in other states`, screen, surfaces: [...STATES, ...UNFOLDED] },
]).filter(({ name }) => new RegExp(process.env['STRIPS_ON'] || '.').test(name))
for (const { name, screen, surfaces } of inTurn(WALKS, 1)) test.skipIf(!behaviour)(`${name}: no empty strip between two rows of one list, on any surface`, async () => {
  const found: Record<string, Strip[]> = {}
  const missed = await walkSurfaces(f, s, screen, async (p, where) => { found[where] = await strips(p) }, undefined, undefined, surfaces)
  if (process.env['STRIPS_OUT']) fs.writeFileSync(path.join(process.env['STRIPS_OUT'], `strips-${name.replace(/\W+/g, '-')}.json`), JSON.stringify({ missed, found }, null, 1))
  expect(missed, 'surfaces not reached').toEqual([])
  const why = (one: Strip) => one.taken === 'all' ? 'the first lies under the second' : one.taken ? `the edge of the ${one.taken === 'over' ? 'upper' : 'lower'} one is its neighbour's` : `${one.px} of ${one.gap}px empty`
  expect(Object.entries(found).flatMap(([where, all]) => all.filter((one) => one.taken === 'all' ? !OVER.test(one.under) : rows(one) && !left(one))
    .map((one) => `${where}: ${one.over} "${one.words[0]}" / ${one.under} "${one.words[1]}" in ${one.list}: ${why(one)}`))).toEqual([])
}, 600_000)

test.skipIf(!behaviour)('computer: between two channels the one is lit that a press there opens, and between two groups none', async () => {
  const p = await f.page('desktop', {}, { motion: 'reduced' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.channel-list .category-name').first().waitFor()
    await p.waitForTimeout(500)
    const lit = () => p.evaluate(() => [...document.querySelectorAll('.channel-list :is(.channel, .category-name):hover')].map((el) => el.getAttribute('data-nav')))
    /** The first two of the list so far apart, brought into sight, and the middle of what is empty between them. */
    const between = async (least: number, most: number, not = ':not(*)') => {
      const place = (go: boolean) => p.locator('.channel-list :is(.channel, .category-name)').evaluateAll((all, [least, most, not, go]) => {
        const over = (i: number) => all[i]!.getBoundingClientRect().y - all[i - 1]!.getBoundingClientRect().bottom
        const i = all.findIndex((el, i) => i > 0 && over(i) >= least && over(i) <= most && !el.matches(not) && !all[i - 1]!.matches(not)), r = all[i]!.getBoundingClientRect()
        if (go) all[i]!.scrollIntoView({ block: 'center' })
        return { two: [all[i - 1]!, all[i]!].map((el) => el.getAttribute('data-nav')), x: r.x + r.width / 2, y: r.y - over(i) / 2 }
      }, [least, most, not, go] as const)
      await place(true)
      await atRest(p, '.channel-list')
      return place(false)
    }
    const groups = await between(8.5, 60)
    await p.mouse.move(groups.x, groups.y)
    expect(await lit()).toEqual([])
    // Neither is open yet, and both open a chat.
    const rows = await between(1.5, 2.5, '[aria-current], [data-voice-channel]')
    await p.mouse.move(rows.x, rows.y)
    const [one, ...more] = await lit()
    expect(more).toEqual([])
    expect(rows.two).toContain(one)
    await p.mouse.click(rows.x, rows.y)
    await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${one}`)
  } finally { await p.context().close() }
}, 60_000)
