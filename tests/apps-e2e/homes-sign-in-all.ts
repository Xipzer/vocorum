// "Sign in on all computers" by the window he sees (homes.ts --sign-in-all; web/src/SignInAll.tsx), over the real app and hub.
// homes-sign-in.ts asks the app's calls themselves; here the page makes them. The computers are stand-ins with a bot each,
// and the maker is made up: his browser is never opened, but on an iPhone, where Safari's page finds the maker on the Mac.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { Client, GatewayIntentBits } from 'discord.js'
import type { Kit } from './homes.ts'
import { newPort, type Maker } from './homes-sign-in.ts'

export const login = (who: string, more: object = {}) => ({ id: `claude:${who}@example.com`, provider: 'Claude', kind: 'plan', name: 'Max', account: `${who}@example.com`, status: 'ok', active: false, threads: [], limits: [], read_at: Date.now(), ...more })
const SAM = login('sam').id, HARBOUR = login('harbour').id, mark = (machine: string) => `mark-of-${machine}`
const stateOf = (url: string) => new URL(url).searchParams.get('state')

/** The computers of his: each has a bot at the hub, which does what `heard` says for a step of a sign-in. */
export async function computers(hub: Kit['A'], more: string[], heard: (machine: string, ref: string) => unknown = () => {}) {
  const keys: Record<string, string> = { desk: hub.token }, bots: Client[] = []
  for (const machine of more) keys[machine] = await hub.hub.store.addBot(machine).then((m) => `${m.clientId}:${m.secret}`)
  await hub.hub.reload()
  const call = (machine: string, method: string, at: string, body?: unknown) =>
    fetch(`${hub.hub.localUrl}${at}`, { method, headers: { authorization: `Bot ${keys[machine]}`, 'content-type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }) })
  for (const machine of Object.keys(keys)) {
    const bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${hub.hub.localUrl}/api` } }), up = once(bot, 'clientReady')
    bots.push(bot)
    bot.on('raw', (p: { t: string; d: { ref: string } }) => { if (p.t === 'SIGN_IN') void heard(machine, p.d.ref) })
    await bot.login(keys[machine]); await up
    assert.equal((await call(machine, 'POST', '/hub/hello', { features: ['plan-account', 'sign-in', 'sign-in-all'] })).status, 200)
  }
  return { call, report: async (machine: string, accounts: unknown[]) => assert.equal((await call(machine, 'PUT', '/hub/usage/plans', { accounts })).status, 200), end: () => Promise.all(bots.map((bot) => bot.destroy())) }
}

type More = { maker: Maker | null; opened: () => string[]; curl: string[]; trust: () => unknown; finger: (() => Promise<unknown>) | null; picture: (name: string) => Promise<unknown>; written: () => string; secret: string }
export async function signInAll({ A, work, on, until, sleep, check, maker, opened, curl, trust, finger, picture, written, secret }: Kit & More) {
  let steps: string[] = [], ends: Record<string, object> = {}, port = 0, before = 0, led: string[] = []
  const signIns = A.hub.planUsage.signIns
  const all = await computers(A, ['garden', 'shed'], async (machine, ref) => {
    const step = (await (await all.call(machine, 'GET', `/hub/usage/sign-ins/${ref}`)).json()) as { step?: string; answer?: string }
    steps.push(`${machine} ${step.step}${step.answer ? ` ${step.answer}` : ''}`)
    // The hub takes the pages of real makers alone from a computer, so this one goes in behind that check. Both computers have
    // the same address for the answer, as with a real one.
    if (step.step === 'begin') [...signIns['open'].values()].find((one) => one.ref === ref)!.began!({ paste: true, url: `https://other-maker.example/authorize?${new URLSearchParams({ response_type: 'code', redirect_uri: `http://localhost:${port}/callback`, state: mark(machine) })}` })
    if (step.step !== 'finish') return
    const end = ends[machine] ?? { state: 'done', account: SAM }
    await all.report(machine, [login('account' in end && end.account === HARBOUR ? 'harbour' : 'sam')])
    await all.call(machine, 'PUT', `/hub/usage/sign-ins/${ref}`, end)
  })

  const FIND = `const vis = (el) => el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'; const all = (css, has = '') => [...document.querySelectorAll(css)].filter((el) => vis(el) && el.innerText.includes(has)); const named = (el) => (el.getAttribute('aria-label') || el.innerText || '').trim();`
  const ui = <T>(body: string) => on<T>('own', `(() => { ${FIND} ${body} })()`)
  const press = (what: string, found: string) => until(`press ${what}`, () => ui<number>(`const b = ${found}; if (!b || b.disabled) return 0; setTimeout(() => b.click(), 60); return 1`), 15)
  const button = (name: string) => press(name, `all('[role=dialog] button').find((b) => named(b) === ${JSON.stringify(name)})`)
  const rows = () => ui<string[]>(`return all('.sign-all .usage-limit-row').map((el) => el.innerText.replace(/^\\w\\n/, '').trim().replace(/\\s*\\n\\s*/g, ' | '))`)
  const says = async (...want: string[]) => {
    let last: string[] | null = null
    await until(`the rows ${JSON.stringify(want)}`, async () => JSON.stringify(last = await rows()) === JSON.stringify(want), 40).catch((e: Error) => { throw new Error(`the rows are ${JSON.stringify(last)}. ${e.message}`) })
  }
  const fields = () => ui<number>(`return all('.sign-all-address input').length`)
  const windows = () => ui<number>(`return all('.sign-all').length`)

  /** The browser, on the computer the app is on. Status 0: nobody listens. */
  const get = (target: string) => new Promise<{ status: number; location: string | undefined; body: string }>((resolve) => {
    const [program, ...first] = curl, url = `http://localhost:${port}${target}`, far = program === 'ssh'
    execFile(program!, [...first, '-q', '--noproxy', far ? "'*'" : '*', '-s', '-i', '--max-time', '20', far ? `'${url}'` : url], { encoding: 'utf8' }, (_, out) => {
      const [head = '', body = ''] = out.split('\r\n\r\n')
      resolve({ status: Number(head.split(' ')[1] ?? 0), location: /^location: (.*?)\r?$/im.exec(head)?.[1], body })
    })
  })
  const heard = async () => (await get('/')).status === 404
  /** Whose pages his browser came to, one after another: opened by the app, and sent on in the same tab. */
  const pages = () => [...(maker ? maker.visits : opened()).slice(before), ...led].map(stateOf)
  const at = (...machines: string[]) => until(`the page of ${machines.at(-1)}`, () => JSON.stringify(pages()) === JSON.stringify(machines.map(mark)), 30).catch((e: Error) => { throw new Error(`the pages are ${JSON.stringify(pages())}. ${e.message}`) })
  /** He approves at the page that stands. */
  const approves = async (machine: string) => {
    if (maker) return maker.approves()
    const to = await get(`/callback?code=CODE-ONE&state=${mark(machine)}`)
    if (to.location) led.push(to.location)
    return to
  }
  const finish = (machine: string) => `${machine} finish http://localhost:${port}/callback?code=CODE-ONE&state=${mark(machine)}`

  /** To the login's menu in Usage, and the one press. */
  const begin = async () => {
    steps = []; ends = {}; led = []; port = newPort(); before = (maker ? maker.visits : opened()).length
    await all.report('desk', [login('sam', { active: true }), login('harbour')])
    for (const machine of ['garden', 'shed']) await all.report(machine, [])
    await on('own', `(location.hash = '#/c/${work}', 1)`)
    await sleep(1500)
    if (!(await ui(`return all('.machines-panel').length`))) {
      if (!(await ui(`return all('.machines-button').length`))) { await press('the menu', `all('.chat-header .menu')[0]`); await sleep(800) }
      await press('the computers', `all('.machines-button')[0]`)
    }
    await press('Usage', `all('.machines-panel [role=tab], [role=tab]', 'Usage')[0]`)
    await press("the login's menu", `all('.machines-panel .db-account-row', 'sam')[0]?.querySelector('button')`)
    const item = `all('.sheet-item', 'Sign In on')[0]`
    await until('its line', () => ui(`return ${item} ? 1 : 0`), 15)
    assert.deepEqual((await ui<string>(`return ${item}.innerText`))!.split('\n').map((l) => l.trim()).filter(Boolean), ['Sign In on All Computers', 'Not signed in on Garden, Shed'])
    await press('Sign In on All Computers', item)
  }
  const asksGarden = async () => {
    await at('garden')
    await says('Desk | Signed in', 'Garden | Approve in the browser', 'Shed | Next')
    // The next one says its page while he still approves this one.
    await until('the next one asked', () => steps.length === 2)
    assert.deepEqual(steps, ['garden begin', 'shed begin'])
  }

  if (maker) trust()
  await check('one press for the row: each page comes by itself, and its answer is caught', async () => {
    await begin()
    await asksGarden()
    const field = await fields()
    if (!maker) assert.equal(field, 0, 'nothing is to be pasted')
    await sleep(1000); await picture('1-first')
    await approves('garden')
    await at('garden', 'shed')
    await says('Desk | Signed in', 'Garden | Signed in', 'Shed | Approve in the browser')
    await sleep(1000); await picture('2-second')
    const last = await approves('shed')
    if (last) assert.ok(last.body.includes('Approved for Shed.'), last.body)
    await says('Desk | Signed in', 'Garden | Signed in', 'Shed | Signed in')
    assert.deepEqual([await fields(), await heard()], [0, false])
    await sleep(3000); await picture('3-done')
    assert.deepEqual(steps, ['garden begin', 'shed begin', finish('garden'), finish('shed')])
    assert.deepEqual(pages(), [mark('garden'), mark('shed')])
    await button('Done')
    await until('the window gone', async () => (await windows()) === 0)
    return field ? "beneath Safari's page the field for an address stands, unused" : undefined
  })

  await check('approved with another account: it says which and stops there, and he can try again', async () => {
    await begin()
    ends['garden'] = { state: 'other', account: HARBOUR }
    await asksGarden()
    await approves('garden')
    await says('Desk | Signed in', 'Garden | Signed in as harbour@example.com | Try again', 'Shed | Next')
    // The tab waits five seconds for a next page, and none is to come.
    await sleep(8000); await picture('4-other')
    assert.deepEqual([pages(), await heard(), await fields()], [[mark('garden')], false, 0])
    ends = {}
    await button('Try again on Garden')
    await at('garden', 'garden')
    await approves('garden')
    await at('garden', 'garden', 'shed')
    await approves('shed')
    await says('Desk | Signed in', 'Garden | Signed in', 'Shed | Signed in')
    await sleep(3000); await picture('5-again')
    await button('Done')
    await until('the window gone', async () => (await windows()) === 0)
  })

  await check('Stop closes what is open: here and on both computers', async () => {
    await begin()
    await asksGarden()
    assert.equal(await heard(), true)
    // On an iPhone Safari's page covers the button: he closes that first.
    if (finger) {
      const pressed = await finger()
      await sleep(1000); await picture('6-closed')
      assert.ok(pressed, "a button to close Safari's page")
      await until(`nobody listens after ${pressed}`, async () => !(await heard()))
      await says('Desk | Signed in', 'Garden | Approve in the browser', 'Shed | Next')
    }
    await button('Stop')
    await until('the window gone', async () => (await windows()) === 0)
    await until('both computers told', () => steps.length === 4)
    assert.deepEqual([...steps].sort(), ['garden begin', 'garden cancel', 'shed begin', 'shed cancel'])
    await until('nobody listens', async () => !(await heard()))
    await sleep(3000); await picture('7-stopped')
    assert.deepEqual([pages(), [...signIns['open'].values()].filter((one) => one.now.state === 'waiting').length], [[mark('garden')], 0])
  })

  await check('nothing of an address is written down', async () => {
    const said = written()
    assert.ok(said.length > 0)
    assert.equal(new RegExp(`${secret}|mark-of-`).exec(said)?.[0], undefined)
  })
  await all.end()
}
