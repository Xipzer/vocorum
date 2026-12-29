import { expect, test } from 'vitest'
import { activeText, asOf, byUse, changesAt, device, hasRoom, headline, kindLine, lineName, named, onMachine, shortName, resets, signedOutOn, slots, stateOf, stateText, lastLimited, withRoom, creditPage, type PlanAccount } from '../web/src/plans.ts'

test('a key past the amount set for its month has no room, though it can still be used', () => {
  const key = (name: string, month: number | undefined, limit?: number) => ({ id: name, provider: 'Claude', kind: 'key', name, machines: ['desk'], status: 'ok', limits: [], threads: [], read_at: 0, ...(month !== undefined && { spend: { month } }), ...(limit && { spend_limit: { month: limit } }) }) as PlanAccount
  const over = key('Film', 1284.5, 1200), at = key('Shop', 25, 25), under = key('Video', 7, 9), unread = key('New', undefined, 50), free = key('Old', 900)
  expect([over, at, under, unread, free].map(hasRoom)).toEqual([false, false, true, true, true])
  expect(stateOf(over)).toBe('ok')
  expect(headline([over, under, unread], 1)).toBe('2 of 3 accounts have room.')
  expect(headline([over], 1)).toBe('Your key is past its monthly limit.')
  expect(headline([over, at], 1)).toBe('None of your 2 accounts has room.')
})

test('already branded plans and provider limit codes read naturally everywhere', () => {
  const a: PlanAccount = { id: 'a', provider: 'Claude', name: 'Claude Pro', account: 'demo@example.org', kind: 'plan', machines: [], status: 'limited', limits: [], threads: [], read_at: 0, limited_by: { limit: 'seven_day' }, last_limited: { at: 1, limit: 'five_hour' } }
  expect(kindLine(a)).toBe('Claude Pro login')
  expect(kindLine({ ...a, name: a.account! })).toBe('Claude login')
  expect(stateText(a, 2)).toBe('Limited · Weekly')
  expect(lastLimited(a, 2)).toContain('5-hour')
})

test('a login numbered "(2)" by its store loses the number once its machine tells it apart, and keeps it beside a copy on the same machine', () => {
  const login = (id: string, hint: string, machines: string[]): PlanAccount => ({ id, provider: 'Claude', name: 'Max', hint, kind: 'plan', machines, status: 'login', limits: [], threads: [], read_at: 0 })
  const here = login('a', 'pat@example.com', ['Studio']), there = login('b', 'pat@example.com (2)', ['Mac'])
  const twin = login('c', 'kim@example.com', ['Mac']), copy = login('d', 'kim@example.com (2)', ['Mac'])
  const all = [here, there, twin, copy]
  expect([here, there, twin, copy].map((a) => [named(a, all), device(a, all)])).toEqual([['pat@example.com', 'Studio'], ['pat@example.com', 'Mac'], ['kim@example.com', 'Mac'], ['kim@example.com (2)', 'Mac']])
  // One machine only: no tag, and nothing to tell the copies apart by, so the number stays.
  expect([named(there, [there]), device(there, [there])]).toEqual(['pat@example.com (2)', ''])
  // On a line: the name before the @, however often that login is saved.
  expect(all.map((a) => lineName(a, all))).toEqual(['pat', 'pat', 'kim', 'kim (2)'])
  // Another login with the same name before the @: both in full.
  const other = login('e', 'pat@example.org', ['Mac'])
  expect([here, other, twin].map((a) => lineName(a, [here, other, twin]))).toEqual(['pat@example.com', 'pat@example.org', 'kim'])
})

test('each machine with what its agents use now: by the machines that say so, else only an account on one machine', () => {
  const acct = (id: string, kind: 'plan' | 'key', name: string, machines: string[], more: Partial<PlanAccount> = {}): PlanAccount => ({ id, provider: 'Claude', name, kind, machines, status: 'ok', limits: [], threads: [], read_at: 0, ...more })
  const work = acct('w', 'plan', 'Max', ['Mac', 'Studio'], { account: 'work@example.com', active: true, active_on: ['Studio'] })
  const home = acct('h', 'plan', 'Pro', ['Mac'], { account: 'home@example.com', active: true })
  const key = acct('k', 'key', 'Agents key', ['Studio'], { hint: 'sk-…4f2a', active: true, active_on: ['Studio'] })
  const spare = acct('s', 'plan', 'Max', ['Mac', 'Studio'], { account: 'spare@example.com', active: true })
  const using = (all: PlanAccount[]) => slots(all).map(({ machine, slots }) => [machine, slots.flatMap((s) => s.using).map(shortName)] as const)
  const shown = using([work, home, key, spare])
  // Mac uses the login saved only there; Studio the work login and the key. The spare one says
  // it is in use but not where (an older hub): it is not placed.
  expect(shown).toEqual([['Mac', ['home']], ['Studio', expect.arrayContaining(['work', 'Agents key'])]])
  expect(using([{ ...work, active_on: [] }]).map(([, names]) => names.length)).toEqual([0, 0])
})

// Machines > Usage ("how do you change the active account?"): each machine, per provider, the
// one login or key its agents use, the others saved there to switch to, and one to switch to when it is out.
const H = 3_600_000
const at = (id: string, provider: string, kind: 'plan' | 'key', machines: string[], more: Partial<PlanAccount> = {}): PlanAccount =>
  ({ id, provider, name: kind === 'key' ? id : 'Ultra', kind, machines, status: 'ok', limits: [], threads: [], read_at: 0, ...(kind === 'plan' && { account: `${id}@example.test` }), ...more })
const weekly = (used: number) => [{ id: 'w', label: 'Weekly limit', used, window: 168 * H, resets_at: 100 * H }]
const avery = at('avery', 'Claude', 'plan', ['beta', 'gamma'], { active: true, active_on: ['beta', 'gamma'], limits: weekly(54) })
const blake = at('blake', 'Claude', 'plan', ['alpha', 'beta'], { active: true, active_on: ['alpha'], limits: weekly(0) })
const out = at('Anthropic 5', 'Anthropic', 'key', ['beta'], { status: 'credit' })
const spare = at('Anthropic', 'Anthropic', 'key', ['beta'])
const pro = at('casey', 'ChatGPT', 'plan', ['beta'], { active: true, active_on: ['beta'], status: 'limited', until: 60 * H, limits: weekly(100) })
const free = at('free', 'ChatGPT', 'plan', ['gamma'], { active: true, active_on: ['gamma'], limits: weekly(0) })
const fleet = [out, pro, avery, blake, spare, free]

test('usable accounts come first, those in use first among them; out of credit and at a limit go below', () => {
  expect(byUse(fleet).map((a) => a.id)).toEqual(['free', 'blake', 'avery', 'Anthropic', 'casey', 'Anthropic 5'])
})

test('each machine, per provider: the one in use, and what else is saved there to switch to', () => {
  const lines = slots(fleet).map(({ machine, slots }) => [machine, slots.map((s) => [s.maker, s.active?.id ?? null, s.choices.map((c) => c.id), s.switchTo?.id ?? null])])
  // A Claude login and an Anthropic key are one provider on a machine: OpenCode keeps one of them in use.
  // The choices: usable first, the one in use on that machine first among them.
  expect(lines).toEqual([
    ['alpha', [['anthropic', 'blake', ['blake'], null]]],
    ['beta', [['anthropic', 'avery', ['avery', 'blake', 'Anthropic', 'Anthropic 5'], null], ['openai', 'casey', ['casey'], null]]],
    ['gamma', [['anthropic', 'avery', ['avery'], null], ['openai', 'free', ['free'], null]]],
  ])
  // The one in use on beta runs out: switch beta to the usable login with the most room, a key only after logins.
  const spent = { ...avery, status: 'limited' as const, until: 50 * H }
  const beta = slots([out, pro, spent, blake, spare, free]).find((m) => m.machine === 'beta')!.slots[0]!
  expect([beta.active?.id, beta.switchTo?.id]).toEqual(['avery', 'blake'])
  // No other login saved there, only a usable key: a key is paid by use, so it is never the suggestion.
  expect(slots([out, pro, spent, { ...blake, machines: ['alpha'] }, spare, free]).find((m) => m.machine === 'beta')!.slots[0]!.switchTo).toBeNull()
  // Gamma has nothing else saved for it: nothing to suggest.
  expect(slots([spent]).find((m) => m.machine === 'gamma')!.slots[0]!.switchTo).toBeNull()
})

// A sign-in is one machine's, a limit the account's: sam is signed in on alpha, his old sign-in on beta has expired and
// gamma cannot reach the provider for him now.
test('a login signed out on one machine is so there alone: its row, the picker, the offer and its name', () => {
  const sam = at('sam', 'Claude', 'plan', ['alpha', 'beta', 'gamma'], { active: true, active_on: ['alpha'], limits: weekly(90), out: [{ machine: 'beta', status: 'login', since: 5 }, { machine: 'gamma', status: 'unreachable' }] })
  const robin = at('robin', 'Claude', 'plan', ['beta', 'gamma'], { active: true, active_on: ['beta', 'gamma'], limits: weekly(7) })
  const there = (all: PlanAccount[], machine: string) => slots(all).find((m) => m.machine === machine)!.slots[0]!
  const states = (all: PlanAccount[], machine: string) => there(all, machine).choices.map((c) => `${c.id} ${c.status}`)
  expect(['alpha', 'beta', 'gamma'].map((m) => states([sam, robin], m))).toEqual([['sam ok'], ['robin ok', 'sam login'], ['robin ok', 'sam unreachable']])
  expect([there([sam], 'alpha').active, signedOutOn(sam)]).toEqual([sam, ['beta']])
  // The numbers are the account's everywhere; a limit it is at is not what stands in the way on beta.
  const spent = { ...sam, status: 'limited' as const, since: 3, until: 50 * H, limited_by: { limit: 'seven_day' }, limits: weekly(100) }
  expect(onMachine(sam, 'beta')).toMatchObject({ id: 'sam', limits: weekly(90), machines: sam.machines })
  expect([onMachine(spent, 'alpha'), onMachine(spent, 'beta')].map((a) => stateText(a, 0).split(' ')[0])).toEqual(['Limited', 'Signed'])
  expect(onMachine(spent, 'beta').until).toBeUndefined()
  // In use where it is signed out: that row alone, and there it is something to switch away from.
  const stuck = { ...sam, active_on: ['alpha', 'beta'] }
  const free = { ...robin, active_on: ['gamma'] }
  expect([there([stuck, free], 'alpha').active!.status, there([stuck, free], 'beta').active!.status, there([stuck, free], 'beta').switchTo?.id]).toEqual(['ok', 'login', 'robin'])
  // The one in use on beta and gamma runs out. Sam has room, but not there: he is not offered.
  const out = { ...robin, status: 'limited' as const, until: 60 * H }
  expect(['beta', 'gamma'].map((m) => there([sam, out], m).switchTo)).toEqual([null, null])
  expect(there([{ ...sam, out: undefined }, out], 'beta').switchTo?.id).toBe('sam')
  // An account as one machine has it is still the same one: its name does not look doubled.
  const work: PlanAccount = { ...sam, id: 'work', account: undefined, hint: 'Work (2)', machines: ['beta'], active_on: ['beta'], out: [{ machine: 'beta', status: 'login' }] }
  expect(['work', 'beta'].map((m) => named(onMachine(work, m), [work, robin]))).toEqual(['Work', 'Work'])
})

test('an older hub says one state for every machine, and it stands on each of them', () => {
  const gone = at('sam', 'Claude', 'plan', ['alpha', 'beta'], { active: true, active_on: ['alpha'], status: 'login', since: 5 })
  expect(['alpha', 'beta'].map((m) => onMachine(gone, m))).toEqual([gone, gone])
  expect(slots([gone]).flatMap((m) => m.slots.flatMap((s) => s.choices))).toEqual([gone, gone])
  // Signed out on all of them is said once, for the account.
  expect([signedOutOn(gone), signedOutOn({ ...gone, status: 'ok' }), signedOutOn({ ...gone, out: [{ machine: 'alpha', status: 'login' }, { machine: 'beta', status: 'login' }] })]).toEqual([[], [], []])
})

test('a card says where it is active, not just "in use"', () => {
  expect(activeText(avery)).toBe('Active on beta, gamma')
  expect(activeText(blake)).toBe('Active on alpha · also saved on beta')
  expect(activeText(spare)).toBe('Saved on beta, not active')
  // An older hub says it is in use but not where.
  expect(activeText({ ...spare, active: true })).toBe('Active on beta')
  expect(activeText({ ...spare, machines: ['a', 'b'], active: true })).toBe('Active')
})

test('a limit past its reset has no number, and a refusal past its end no longer stands, before the machine reports again', () => {
  const H = 3_600_000, now = 100 * H
  const five = { id: 'five_hour', label: '5-hour limit', used: 96, window: 5 * H, resets_at: now + H }
  const week = { id: 'seven_day', label: 'Weekly limit', used: 40, window: 168 * H, resets_at: now + 50 * H }
  const a: PlanAccount = { id: 'a', provider: 'Claude', name: 'Max', kind: 'plan', machines: ['Mac'], status: 'ok', limits: [five, week], threads: [], read_at: now }
  const refused: PlanAccount = { ...a, id: 'b', status: 'limited', since: now - H, until: now + H, limited_by: { limit: 'five_hour' }, limits: [{ ...five, used: 100 }, week] }
  // Nothing has passed: the report itself.
  expect(asOf([a, refused], now)).toEqual([a, refused])
  expect(changesAt([a, refused], now)).toBe(now + H)
  const [after, back] = asOf([a, refused], now + H)
  expect(after!.limits).toEqual([{ ...five, used: 0, resets_at: null, last_read: now }, week])
  expect([stateOf(a), stateOf(after!)]).toEqual(['close', 'ok'])
  // Worked out, not read: no number and no "Fine", but how old the reading is.
  expect(resets(after!.limits[0]!, now + H)?.words).toBe('Reset · read 1h ago')
  expect(resets(after!.limits[0]!, now + 72 * H)?.words).toBe('Reset · read 3d ago')
  expect([stateOf(refused), stateOf(back!), stateText(back!, now + H), stateText(after!, now + H)]).toEqual(['stopped', 'ok', '', ''])
  expect(back).not.toHaveProperty('limited_by')
  // The one that had room when read still counts as having it; the one that had none is not claimed to.
  expect([hasRoom(after!), hasRoom(back!)]).toEqual([true, false])
  expect(headline([after!, back!], now + H)).toMatch(/^1 of 2 accounts has room\./)
  expect(headline([back!], now + H)).toContain('Your account has reset since it was last read.')
  // A refusal with no known end stands, whatever else has reset.
  const open: PlanAccount = { ...refused, until: null }
  expect(asOf([open], now + 60 * H)[0]).toMatchObject({ status: 'limited', until: null, limited_by: { limit: 'five_hour' } })
  expect(changesAt([after!], now + 60 * H)).toBeNull()
})

test('the login offered in place of a stopped one is one read to have room, before one that only reset since', () => {
  const H = 3_600_000, now = 100 * H
  const login = (id: string, used: number, resets_at: number, more: Partial<PlanAccount> = {}): PlanAccount => ({ id, provider: 'Claude', name: 'Max', account: `${id}@example.test`, kind: 'plan', machines: ['Mac'], status: 'ok',
    limits: [{ id: 'five_hour', label: '5-hour limit', used, window: 5 * H, resets_at }], threads: [], read_at: now - 2 * H, ...more })
  const stuck = login('stuck', 100, now + H, { status: 'limited', until: null, active: true, active_on: ['Mac'] })
  const read = login('read', 90, now + H), since = login('since', 100, now - H)
  const offer = (list: PlanAccount[]) => slots(asOf(list, now))[0]!.slots[0]!.switchTo?.id
  expect(offer([stuck, since, read])).toBe('read')
  expect(offer([stuck, since])).toBe('since')
})

test('room is claimed only where something tells of it: not of a key, nor of a plan that keeps its limits to itself', () => {
  const one = (more: object) => ({ id: 'a', provider: 'Claude', kind: 'plan', name: 'Pro', machines: ['laptop'], status: 'ok', limits: [], threads: [], read_at: 0, ...more }) as PlanAccount
  const key = one({ id: 'k', kind: 'key', spend: { month: 1.1 } }), told = one({ id: 't', limits: [{ id: 'w', label: 'Weekly limit', used: 12 }] })
  expect(headline([key], 1)).toBe('Your key can be used. Its credit is not known.')
  expect(headline([one({})], 1)).toBe('Your account can be used. Its limits are not known.')
  expect(headline([one({}), key], 1)).toBe('Your 2 accounts can be used. What is left of them is not known.')
  expect(headline([told], 1)).toBe('Your account has room.')
  expect(headline([one({ balance: { amount: 40 } })], 1)).toBe('Your account has room.')
  expect(headline([{ ...key, status: 'credit' }], 1)).toBe('Your account cannot be used now.')
  // Of one alone no count is made.
  expect([[key], [told], [key, one({})], [key, told]].map(withRoom)).toEqual([null, null, null, 2])
})

test('a login that has run out names the page its provider sells more on, where there is one', () => {
  const at = (provider: string, kind: 'plan' | 'key', name: string, status: PlanAccount['status']) => creditPage({ provider, kind, name, status })
  expect(at('Anthropic', 'key', 'Shop key', 'credit')).toBe('https://platform.claude.com/spending/billing')
  expect(at('OpenAI', 'key', 'Shop key', 'credit')).toBe('https://platform.openai.com/settings/organization/billing/overview')
  expect(at('Claude', 'plan', 'Claude Max', 'limited')).toBe('https://claude.ai/settings/usage')
  expect(at('ChatGPT', 'plan', 'ChatGPT Plus', 'limited')).toBe('https://chatgpt.com/codex/settings/usage')
  // One that works, a rate limit of a key, a plan without it, a team's, a provider not known, one to sign in to.
  expect([at('Anthropic', 'key', 'Shop key', 'ok'), at('Anthropic', 'key', 'Shop key', 'limited'), at('Claude', 'plan', 'Claude Max', 'ok'), at('Claude', 'plan', 'Claude Free', 'limited'),
    at('ChatGPT', 'plan', 'ChatGPT Go', 'limited'), at('ChatGPT', 'plan', 'ChatGPT Business', 'limited'), at('elsewhere', 'key', 'Key', 'credit'), at('Claude', 'plan', 'Claude Pro', 'login')]).toEqual(Array(8).fill(undefined))
})
