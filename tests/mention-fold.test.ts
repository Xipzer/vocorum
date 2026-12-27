import { expect, test } from 'vitest'
import type { Mention } from '../web/src/api.ts'
import { actionable, allLines, asks, clearPlan, isAsk, isError, isOld, firstLine, foldRepeats, groupByChat, needsYou, normalise, routine, showing, shown, splitNeeds } from '../web/src/mention-fold.ts'

let next = 1000
const mention = (channel: string, author: string, content: string, extra: Partial<Mention['message']> = {}): Mention => ({
  message: { id: String(next--), channel_id: channel, author: { id: author, username: author, global_name: null, bot: author === 'bot' } as never, content, timestamp: '', edited_timestamp: null, type: 0, attachments: [], embeds: [], ...extra },
  channel: { id: channel, name: channel, type: 11, parent_id: null },
  read: false,
})

test('normalise sets aside numbers, dates, times, links and ids', () => {
  const a = normalise('<@123> ⚠ Board health: prices are 20 days old (last refresh Nov 6, 2026, 10:07 AM). See https://example.test/a?id=9')
  const b = normalise('<@123> ⚠ Board health: prices are 1 day old (last refresh Dec 24, 2026, 4:30 PM). See https://example.test/b')
  expect(a).toBe(b)
  expect(normalise('Run 5f3a674c finished at 2026-11-24T18:30:00Z')).toBe(normalise('Run 0be1d2a9 finished at 2026-11-25T06:00:00Z'))
  expect(normalise('Heartbeat missed on Monday')).toBe(normalise('Heartbeat missed on tuesday'))
  // Different words stay different.
  expect(normalise('Disk is full on the build box')).not.toBe(normalise('Disk is fine on the build box'))
})

test('repeats fold into the newest: same chat, same author, same text once normalised', () => {
  const list = [
    mention('t1', 'bot', 'Board health: prices are 3 days old'),
    mention('t1', 'bot', 'A different alert'),
    mention('t1', 'bot', 'Board health: prices are 2 days old'),
    mention('t2', 'bot', 'Board health: prices are 2 days old'), // another chat
    mention('t1', 'other', 'Board health: prices are 1 day old'), // another author
    mention('t1', 'bot', 'Board health: prices are 1 day old'),
    mention('t1', 'bot', ''), // no text: never folded
    mention('t1', 'bot', ''),
  ]
  const folds = foldRepeats(list)
  expect(folds.map((f) => [f.latest.message.content, f.rest.length])).toEqual([
    ['Board health: prices are 3 days old', 2],
    ['A different alert', 0],
    ['Board health: prices are 2 days old', 0],
    ['Board health: prices are 1 day old', 0],
    ['', 0],
    ['', 0],
  ])
  expect(folds[0]!.rest.map((m) => m.message.content)).toEqual(['Board health: prices are 2 days old', 'Board health: prices are 1 day old'])
})

test('actionable: buttons and menus still to answer, not links or disabled ones, at any depth', () => {
  expect(actionable([{ type: 1, components: [{ type: 2, style: 1, custom_id: 'yes' }] }])).toBe(true)
  expect(actionable([{ type: 1, components: [{ type: 3, custom_id: 'pick' }] }])).toBe(true)
  expect(actionable([{ type: 1, components: [{ type: 2, style: 5, url: 'https://example.test' }] }])).toBe(false)
  expect(actionable([{ type: 1, components: [{ type: 2, style: 1, custom_id: 'yes', disabled: true }] }])).toBe(false)
  expect(actionable([{ type: 17, components: [{ type: 9, components: [{ type: 10, content: 'x' }], accessory: { type: 2, style: 2, custom_id: 'go' } }] }])).toBe(true)
  expect(actionable([{ type: 17, components: [{ type: 10, content: 'just text' }] }])).toBe(false)
  expect(actionable(undefined)).toBe(false)
})

test('asks: the last line that says something is a question; the footer does not count', () => {
  expect(asks('Found two ways.\n**Question:** Should the docs move too?')).toBe(true)
  expect(asks('Should the docs move too?\n-# *kimaki ⋅ main ⋅ 1m*')).toBe(true)
  expect(asks('Is it frozen? It restarted itself and is fine now.')).toBe(false)
  expect(asks('Prices are 3 days old')).toBe(false)
})

test('a callout or a table asks by its last line too: its words are in its components', () => {
  const box = (...texts: string[]) => mention('t1', 'bot', '', { components: [{ type: 17, components: texts.map((content) => ({ type: 10, content })) }] })
  expect(isAsk(box('**Two boats are free.**', 'Which one goes out?'))).toBe(true)
  expect(isAsk(box('Which one goes out? Ida does.', '**All is lit.**'))).toBe(false)
})

test('needs you: buttons or a question, unread or still awaited; a mention alone is not enough', () => {
  const list = [
    mention('t1', 'bot', 'Pick one', { components: [{ type: 1, components: [{ type: 2, style: 1, custom_id: 'a' }] }] }),
    mention('t2', 'bot', 'Shall I merge it?'),
    mention('t3', 'bot', 'Shall I deploy?'), // read
    mention('t4', 'bot', 'Status: all green'), // an alert: unread, mentions him, asks nothing
    mention('t5', 'bot', 'Which one?', { components: [{ type: 1, components: [{ type: 3, custom_id: 's' }] }] }), // read, still awaited
    mention('t6', 'bot', 'Still waiting, but on another message'), // read, its thread waits
  ]
  const read = new Set([list[2]!, list[4]!, list[5]!].map((m) => m.message.id))
  const awaited = new Set([list[4]!.message.id])
  const needs = needsYou(list, (m) => !read.has(m.message.id), (m) => awaited.has(m.message.id))
  expect([...needs].map((id) => list.find((m) => m.message.id === id)!.message.content)).toEqual(['Pick one', 'Shall I merge it?', 'Which one?'])
})

test('a folded line goes where its newest goes', () => {
  const list = [mention('a', 'bot', 'Disk at 91%, clear it?'), mention('a', 'bot', 'Disk at 90%, clear it?'), mention('a', 'bot', 'Other')]
  const { asking, others } = splitNeeds(list, new Set([list[0]!.message.id]))
  expect(asking.map((g) => g.folds.map((f) => [f.latest.message.content, f.rest.length]))).toEqual([[['Disk at 91%, clear it?', 1]]])
  expect(others.map((g) => g.folds.map((f) => f.latest.message.content))).toEqual([['Other']])
})

test('groups: one per chat, by newest mention, repeats folded inside', () => {
  const list = [mention('a', 'bot', 'x 2'), mention('b', 'bot', 'y'), mention('a', 'bot', 'x 1')]
  const groups = groupByChat(list)
  expect(groups.map((g) => [g.channelId, g.folds.length, g.folds[0]!.rest.length])).toEqual([
    ['a', 1, 1],
    ['b', 1, 0],
  ])
  expect(groupByChat(list, false).map((g) => g.folds.length)).toEqual([2, 1])
  expect(firstLine('**Done.** Pushed it\nsecond line')).toBe('Done. Pushed it')
  expect(firstLine('```sh\nmake beds\n```\nDone')).toBe('make beds')
})

test('routine: a bot line folded 3 times or more that asks nothing', () => {
  const daily = foldRepeats([1, 2, 3].map((d) => mention('r', 'bot', `Prices are ${d} days old`)))[0]!
  const twice = foldRepeats([1, 2].map((d) => mention('r', 'bot', `Disk at ${d}0%`)))[0]!
  const person = foldRepeats([1, 2, 3].map((d) => mention('r', 'sam', `ping ${d}`)))[0]!
  const asking = foldRepeats([1, 2, 3].map((d) => mention('r', 'bot', `Disk at ${d}0%. Clear it?`)))[0]!
  expect([routine(daily), routine(twice), routine(person), routine(asking)]).toEqual([true, false, false, false])
})

test('density: All shows everything, Hide routine leaves out routine, Focus only what needs him or asks', () => {
  const list = [
    ...[1, 2, 3].map((d) => mention('a', 'bot', `Prices are ${d} days old`)),
    mention('b', 'bot', 'Deployed the site'),
    mention('c', 'bot', 'Shall I merge it?'), // read: kept, not in needs
    mention('d', 'bot', 'Pick one', { components: [{ type: 1, components: [{ type: 2, style: 1, custom_id: 'x' }] }] }),
  ]
  const needs = new Set([list[5]!.message.id])
  const groups = groupByChat(list)
  const lines = (d: 'all' | 'quiet' | 'focus') => showing(groups, d, needs).flatMap((g) => g.folds.map((f) => f.latest.message.content))
  expect(lines('all')).toEqual(['Prices are 1 days old', 'Deployed the site', 'Shall I merge it?', 'Pick one'])
  expect(lines('quiet')).toEqual(['Deployed the site', 'Shall I merge it?', 'Pick one'])
  expect(lines('focus')).toEqual(['Shall I merge it?', 'Pick one'])
  expect(shown(groups[0]!.folds[0]!, 'quiet', needs)).toBe(false)
})

test('errors: Resume controls, a red callout, or a first line that says it failed; kept in every mode and needing him', () => {
  const resume = mention('e', 'bot', 'The run stopped.', { components: [{ type: 1, components: [{ type: 2, style: 1, custom_id: 'run-resume:a1:network' }] }] })
  const callout = mention('e', 'bot', '', { components: [{ type: 17, accent_color: 0xef4444, components: [{ type: 10, content: 'Build broke' }] }] })
  const amber = mention('e', 'bot', '', { components: [{ type: 17, accent_color: 0xf59e0b, components: [{ type: 10, content: 'Tests still slow' }] }] })
  const said = mention('e', 'bot', '<@1> ❌ Deploy failed on step 3')
  const said2 = mention('e', 'bot', 'The session ended with an error: out of memory')
  const fine = mention('e', 'bot', 'Prices are 3 days old (the refresh is failing)')
  expect([resume, callout, amber, said, said2, fine].map(isError)).toEqual([true, true, false, true, true, false])
  // Repeated daily, an error is still not routine, and Focus shows it.
  const daily = foldRepeats([1, 2, 3].map((d) => mention('f', 'bot', `Error: backup ${d} did not finish`)))
  expect(routine(daily[0]!)).toBe(false)
  expect(shown(daily[0]!, 'focus', new Set())).toBe(true)
  expect([...needsYou([said, fine], () => true, () => false)]).toEqual([said.message.id])
})

test('old FYI: past 2 days and asking nothing; Clear moves each chat below its oldest unread question or failure', () => {
  const now = Date.UTC(2026, 11, 2, 12)
  const ago = (days: number) => ({ timestamp: new Date(now - days * 86_400_000).toISOString() })
  // Ids grow with time, as snowflakes do: older is smaller.
  let id = 100
  const at = (channel: string, content: string, days: number, extra = {}) => { const m = mention(channel, 'bot', content, { ...ago(days), ...extra }); m.message.id = String(id - days * 10 + (id++ % 5)); return m }
  const a1 = at('a', 'Deployed', 5), a2 = at('a', 'Deployed again', 3), a3 = at('a', 'Fresh news', 1)
  const b1 = at('b', 'Old status', 6), b2 = at('b', 'Shall I bump it?', 4), b3 = at('b', 'Old status two', 3)
  const c1 = at('c', 'Read already', 5)
  const d1 = at('d', 'Error: disk full', 5)
  expect([a1, a3, b2, d1].map((m) => isOld(m, now))).toEqual([true, false, false, false])
  const read = new Set([c1.message.id])
  const plan = clearPlan([a3, a2, a1, b3, b2, b1, c1, d1], (m) => !read.has(m.message.id), now)
  // a: up to its newest old FYI; b: only below its unread question; c: nothing unread; d: a failure.
  expect(plan.to).toEqual({ a: a2.message.id, b: b1.message.id })
  expect(plan.cleared.map((m) => m.message.content)).toEqual(['Deployed again', 'Deployed', 'Old status'])
})

// batch500 N1: a spoiler that opens on the first line and closes on a later one is hidden in the row.
test('the first line hides a spoiler that runs over the line\'s end', () => {
  expect(firstLine('||hunter2 is the pin\nand more|| ok')).toBe('Spoiler ok')
  expect(firstLine('the code: ||hunter2\nis the pin||')).toBe('the code: Spoiler')
  expect(firstLine('`a || b`\n|| c')).toBe('a || b')
  expect(allLines('**The code**\nis ||hunter2\n\nand more|| ok')).toBe('The code\nis Spoiler ok')
})
