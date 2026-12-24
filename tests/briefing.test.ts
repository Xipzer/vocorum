// The Briefing model (src/briefing.ts) that the hub, the app, the kit and Kimaki share: the
// `briefing` skill's JSON, which picks fit it, and the answers the agent gets, in the skill's shape.
import fs from 'node:fs'
import { expect, test } from 'vitest'
import { answersOf, answersPrompt, answersText, barSection, briefingPage, briefingPlain, carryPicks, checkBriefing, checkPicks, marks, tally, type Briefing } from '../src/briefing.ts'
// @ts-expect-error a plain ES module without types
import { KIT_BRIEFING, kitBriefing } from '../scripts/kit-briefing.mjs'

const PNG = 'data:image/png;base64,iVBORw0KGgo='
// The skill's example.json, its pictures inlined as a producer does before publishing.
const spec = {
  title: 'Harbour: where things stand',
  subtitle: '9 November 2031, 14:50 UTC. Tap a picture to enlarge.',
  stats: [{ value: '52', label: 'stalls booked since the last meeting' }, { value: 310, label: 'of 1,240 leaflets are printed', note: '520 wait' }],
  callouts: [{ tone: 'warn', title: 'Not fixed yet', text: 'Of your 28 open questions, <b>9</b> have an answer.' }],
  sections: [
    {
      title: 'Needs you',
      hint: 'clear these and nothing waits on you',
      items: [
        { id: 'accent-picker', title: '1. Flag colour: OK to print?', badge: 'proofs first', text: ['One row of round flags.'], choices: [{ label: 'Looks right, print it', primary: true }, { label: 'I want changes' }], pairs: [[{ src: PNG, caption: 'Before' }, { src: PNG, caption: 'After' }]] },
        { id: 'drawers', title: '2. Which notice boards do you read?', badge: 'idea 26', text: ['Tick the ones you read.'], multi: ['Search results', 'Threads', 'Workspace'], free: true },
        { id: 'threads-test', title: '3. Try the new gangway yourself', badge: 'needs your hands', tone: 'warn', choices: [{ label: 'The rail holds', primary: true }, { label: 'Still sliding' }] },
      ],
    },
    { title: 'Fixed and live', items: [{ id: 'send', title: 'Bakery sign back in its old colour', badge: 'up on the wall', tone: 'ok', text: ['The sign is harbour blue.'] }] },
    { title: 'Reported, not built yet', items: [{ id: 'see-all', title: '"All boats" on the timetable', badge: 'not built', tone: 'bad', bullets: ['<b>Ours:</b> a small printed line', "<b>The old one:</b> a full row"] }] },
  ],
  timeline: [{ when: '21:00 UTC', what: "All lamps go on with this week's repairs" }],
}
const briefing = (value: unknown = spec): Briefing => {
  const r = checkBriefing(value)
  if (!('briefing' in r)) throw new Error(r.invalid)
  return r.briefing
}
const invalid = (value: unknown) => { const r = checkBriefing(value); return 'invalid' in r ? r.invalid : null }

test("the skill's spec is a Briefing as it is; what is not one says why", () => {
  const b = briefing()
  expect(b.id).toBe('briefing')
  expect(b.stats[1]).toEqual({ value: '310', label: 'of 1,240 leaflets are printed', note: '520 wait' })
  expect(b.sections[0]!.items[0]!.choices).toEqual([{ label: 'Looks right, print it', primary: true }, { label: 'I want changes', primary: false }])
  // The answers bar follows the first section that asks, unless one says submit_here.
  expect(barSection(b)).toBe(0)
  expect(barSection(briefing({ ...spec, sections: [spec.sections[1], { ...spec.sections[2], submit_here: true }, spec.sections[0]] }))).toBe(1)
  expect(invalid({ ...spec, extra: 1 })).toContain('unknown field "extra"')
  expect(invalid({ ...spec, sections: [] })).toContain('sections must have 1 to 12 entries')
  expect(invalid({ ...spec, sections: [spec.sections[0], spec.sections[0]] })).toContain('two items have id "accent-picker"')
  expect(invalid({ ...spec, sections: [{ title: 'x', items: [{ id: 'a', title: 'A', choices: [{ label: 'Yes' }, { label: 'Yes' }] }] }] })).toContain('"Yes" twice')
  // A picture by path is for the producer to inline (briefing.py and Kimaki do); the hub takes data only.
  expect(invalid({ ...spec, sections: [{ title: 'x', items: [{ id: 'a', title: 'A', pictures: [{ path: '~/shot.png' }] }] }] })).toContain('inline it as "src"')
  expect(invalid({ ...spec, sections: [{ title: 'x', items: [{ id: 'a', title: 'A', pictures: [{ src: 'https://example.com/a.png' }] }] }] })).toContain('data: URL')
})

test('picks must fit to be sent; a draft keeps what still fits', () => {
  const b = briefing()
  expect(checkPicks(b, { 'accent-picker': { choice: 'Looks right, print it' }, drawers: { ticked: ['Workspace', 'Search results'], text: ' and Activity ' }, 'threads-test': { skip: true } }))
    .toEqual({ picks: { 'accent-picker': { choice: 'Looks right, print it' }, drawers: { ticked: ['Search results', 'Workspace'], text: 'and Activity' }, 'threads-test': { skip: true } } })
  const why = (value: unknown) => { const r = checkPicks(b, value); return 'invalid' in r ? r.invalid : null }
  expect(why({ 'accent-picker': { choice: 'Maybe' } })).toContain('no choice "Maybe"')
  expect(why({ drawers: { ticked: ['Pins'] } })).toContain('no box "Pins"')
  expect(why({ 'accent-picker': { text: 'x' } })).toContain('takes no words')
  expect(why({ send: { skip: true } })).toContain('no item "send" that asks')
  expect(why({})).toContain('nothing is answered or skipped yet')
  expect(carryPicks(b, { 'accent-picker': { choice: 'Gone' }, drawers: { ticked: ['Threads', 'Pins'] }, removed: { skip: true } })).toEqual({ drawers: { ticked: ['Threads'] } })
})

test("the agent gets every item that asks in the skill's shape, after a line each for the person", () => {
  const b = briefing()
  const picks = { 'accent-picker': { choice: 'I want changes' }, drawers: { ticked: ['Search results', 'Threads'], text: 'and Activity' } }
  // The same answer briefing.py words: the choice, the boxes and the words, joined by " | ".
  expect(answersOf(b, picks)).toEqual([
    { id: 'accent-picker', title: '1. Flag colour: OK to print?', state: 'answered', answer: 'I want changes' },
    { id: 'drawers', title: '2. Which notice boards do you read?', state: 'answered', answer: 'Search results, Threads | and Activity' },
    { id: 'threads-test', title: '3. Try the new gangway yourself', state: 'open', answer: null },
  ])
  expect(tally(b, { ...picks, 'threads-test': { skip: true } })).toEqual({ answered: 2, skipped: 1, open: 0 })
  const text = answersText(b, picks)
  expect(text).toBe([
    'Answers to Harbour: where things stand (2 answered, 1 left open)',
    '1. Flag colour: OK to print?: I want changes',
    '2. Which notice boards do you read?: Search results, Threads | and Activity',
    'Left open: 3. Try the new gangway yourself',
  ].join('\n'))
  expect(text).not.toMatch(/[\u2013\u2014]/)
  expect(answersText(b, { ...picks, 'accent-picker': { choice: 'Looks right, print it' } }, picks)).toContain('1. Flag colour: OK to print?: Looks right, print it (changed from: I want changes)')
  // The line a briefing.py page gives, so an agent reads both the same way.
  expect(answersPrompt({ item: 'status', text: 'Answers', answers: answersOf(b, {}).slice(2) })).toBe('Answers\n\nWorkspace status: answers {"answers":[{"id":"threads-test","title":"3. Try the new gangway yourself","state":"open","answer":null}]}')
})

test('text keeps only <b>, <i> and <code>; it reads as text on Discord; its page cannot be broken out of', () => {
  expect(marks('<b>Ours:</b> a <i>small</i> <code>x</code> &amp; <script>y</script>')).toEqual([
    { text: 'Ours:', b: true }, { text: ' a ' }, { text: 'small', i: true }, { text: ' ' }, { text: 'x', code: true }, { text: ' & <script>y</script>' },
  ])
  const plain = briefingPlain(briefing())
  expect(plain).toContain('**1. Flag colour: OK to print?** (proofs first)\nOne row of round flags.\nPick one: Looks right, print it / I want changes\n2 pictures in the Workspace')
  expect(plain).toContain('Tick any: Search results / Threads / Workspace\nWrite: anything to add')
  expect(plain).toContain("- Ours: a small printed line")
  expect(plain).toContain('__What happens next__\n21:00 UTC: All lamps go on')
  const hostile = briefing({ title: '</script><script>alert(1)</script>', sections: [{ title: 'x', items: [{ id: 'a', title: '<!-- x', free: true }] }] })
  const page = briefingPage(hostile, '<b>Title</b>')
  expect(page).toContain('<title>&lt;b&gt;Title&lt;/b&gt;</title>')
  expect(page).toContain('/kit/v3/kit.js')
  expect(page.match(/<\/script>/g)).toHaveLength(2)
  expect(JSON.parse(/data-vk-briefing>(.*)<\/script>/.exec(page)![1]!)).toEqual(hostile)
})

test("the kit's copy of the model is this model with its types taken out", () => {
  expect(fs.readFileSync(KIT_BRIEFING, 'utf8')).toBe(kitBriefing())
})
