import { expect, test, vi } from 'vitest'
import { topicText } from '../web/src/text.ts'

test("a project channel's topic reads as its folder, not as the bot's tags", () => {
  expect(topicText('<kimaki><directory>/home/alice/code/site</directory><app>123456789012345678</app></kimaki>')).toBe('~/code/site')
  expect(topicText('<kimaki><directory>/Users/alice/site</directory></kimaki>')).toBe('~/site')
  expect(topicText('<kimaki><directory>/srv/site</directory><app>1</app></kimaki>')).toBe('/srv/site')
  expect(topicText('Docs live here <kimaki><directory>/home/alice</directory></kimaki>')).toBe('Docs live here ~')
  expect(topicText('<kimaki><app>1</app></kimaki>')).toBe('')
  expect(topicText('~/code/kimaki')).toBe('~/code/kimaki')
  expect(topicText('Use <b> for bold')).toBe('Use <b> for bold')
  expect(topicText(null)).toBe('')
})

test('a message with no text of its own is summed up by what its components say, else by what it carries', async () => {
  const { summary } = await import('../web/src/text.ts')
  const base = { content: '', attachments: [], flags: 0, components: [] }
  expect(summary({ ...base, content: '**Done** <@1>' }, () => 'alice')).toBe('Done @alice')
  expect(summary({ ...base, components: [{ type: 17, components: [{ type: 10, content: '## Deploy' }, { type: 9, components: [{ type: 10, content: 'All **green**' }], accessory: { type: 2, label: 'Open' } }] }] })).toBe('Deploy All green')
  expect(summary({ ...base, attachments: [{ filename: 'a.png', content_type: 'image/png' }, { filename: 'b.png', content_type: 'image/png' }] as never })).toBe('Image and 1 more')
  expect(summary({ ...base, flags: 1 << 13, attachments: [{ filename: 'v.ogg', content_type: 'audio/ogg', duration_secs: 75 }] as never })).toBe('Voice message, 1:15')
  expect(summary(base)).toBe('Message')
})

test('a one-line preview keeps list markers: typed numbers and bullets, items run on with " · "', async () => {
  const { plain, summary } = await import('../web/src/text.ts')
  const base = { content: '', attachments: [], flags: 0, components: [] }
  expect(summary({ ...base, content: '6. B\n7. A\n8. Yes? Does it **work**\n14. C\n18. D\n20. E' })).toBe('6. B · 7. A · 8. Yes? Does it work · 14. C · 18. D · 20. E')
  expect(plain('My answers:\n- one\n* two\n\n- three\nThanks')).toBe('My answers: • one · • two · • three Thanks')
  expect(plain('1. a\n  - b\n2. c')).toBe('1. a · • b · 2. c')
  expect(plain('> 3. quoted')).toBe('3. quoted')
  expect(plain('## Plan\n-# small print\n> quote\n**bold** 2 * 3')).toBe('Plan small print quote bold 2 * 3')
  expect(plain('*just italic*')).toBe('just italic')
})

test('a page in a window that is not shown still tells the app it loaded', async () => {
  const { atNextFrame } = await import('../web/src/fresh.ts')
  vi.useFakeTimers()
  try {
    // A hidden window: frames never come. The app waits 20 s for the page's word before it gives the interface up.
    let told = 0
    atNextFrame(() => told++, () => {}, (cb, ms) => setTimeout(cb, ms))
    vi.advanceTimersByTime(900)
    expect(told).toBe(0)
    vi.advanceTimersByTime(200)
    expect(told).toBe(1)
    // On screen the frame comes first, and the second does not tell it again.
    let frames: (() => void)[] = []
    told = 0
    atNextFrame(() => told++, (cb) => frames.push(cb), (cb, ms) => setTimeout(cb, ms))
    frames[0]!()
    vi.advanceTimersByTime(2000)
    expect(told).toBe(1)
  } finally {
    vi.useRealTimers()
  }
})

test('a page moves to a newer build only when that costs the person nothing', async () => {
  const { entryOf, mayReload } = await import('../web/src/fresh.ts')
  expect(entryOf('<head><script src="/theme.js"></script><script type="module" crossorigin src="/assets/index-AbC123.js"></script></head>')).toBe('/assets/index-AbC123.js')
  expect(entryOf('<script type="module" src="/src/main.tsx"></script>')).toBeNull()
  const minute = 60_000
  // Hidden: yes, unless a call, recording or upload would be cut off.
  expect(mayReload({ hidden: true, busy: false, sinceTouch: 0, sinceShown: 10 * minute })).toBe(true)
  expect(mayReload({ hidden: true, busy: true, sinceTouch: 10 * minute, sinceShown: 10 * minute })).toBe(false)
  // In view and in use: no. Untouched for five minutes: yes.
  expect(mayReload({ hidden: false, busy: false, sinceTouch: 20_000, sinceShown: 10 * minute })).toBe(false)
  expect(mayReload({ hidden: false, busy: false, sinceTouch: 5 * minute, sinceShown: 10 * minute })).toBe(true)
  // Just come back to the page and not yet touched it: yes. Touched since arriving: no.
  expect(mayReload({ hidden: false, busy: false, sinceTouch: 2 * minute, sinceShown: 1_000 })).toBe(true)
  expect(mayReload({ hidden: false, busy: false, sinceTouch: 400, sinceShown: 1_000 })).toBe(false)
  expect(mayReload({ hidden: false, busy: false, sinceTouch: 2 * minute, sinceShown: 4_000 })).toBe(false)
  // An app back at the front: yes, unless he is writing in a box or a call, recording or upload runs.
  const { mayReloadOnResume } = await import('../web/src/fresh.ts')
  expect(mayReloadOnResume({ busy: false, typing: false })).toBe(true)
  expect(mayReloadOnResume({ busy: false, typing: true })).toBe(false)
  expect(mayReloadOnResume({ busy: true, typing: false })).toBe(false)
  // A moment away (a system menu or dialog had focus) is not a return; a switch to another app is.
  expect(mayReloadOnResume({ busy: false, typing: false, hiddenMs: 400 })).toBe(false)
  expect(mayReloadOnResume({ busy: false, typing: false, hiddenMs: 2_000 })).toBe(true)
})

test("a linked session's line names this session, the threads he can see, and calls the rest another session", async () => {
  const { sessionLine } = await import('../web/src/text.ts')
  const user = (id: string) => (id === '7' ? 'alice' : null)
  const channel = (id: string) => (id === '200000000000000002' ? 'Release notes page' : null)
  const line = (text: string) => sessionLine(text, '100000000000000001', user, channel)
  expect(line('Reporting to <#100000000000000001>: ready.')).toBe('Reporting to this session: ready.')
  expect(line('Thanks <#200000000000000002>, <@7>.')).toBe('Thanks #Release notes page, @alice.')
  expect(line('Asked <#300000000000000003> for the build.')).toBe('Asked another session for the build.')
  expect(line('Asked <#300000000000000003>.')).not.toMatch(/<#|#channel|\u0001/)
})

test("a message head shows its time as Discord's does: the time today, Yesterday at the time, else the date and the time", async () => {
  const { clock, headTime, shortDate } = await import('../web/src/text.ts')
  const now = new Date(2026, 11, 1, 12, 0)
  const at = (d: Date) => d.toISOString()
  const today = new Date(2026, 11, 1, 0, 19), yesterday = new Date(2026, 10, 30, 19, 38), before = new Date(2026, 10, 28, 7, 5)
  expect(headTime(at(today), now)).toBe(clock(at(today)))
  expect(headTime(at(yesterday), now)).toBe(`Yesterday at ${clock(at(yesterday))}`)
  expect(headTime(at(before), now)).toBe(`${shortDate(before)} ${clock(at(before))}`)
  // Across a month and a year.
  expect(headTime(at(new Date(2026, 11, 31, 23, 0)), new Date(2027, 0, 1, 1, 0))).toMatch(/^Yesterday at /)
})
