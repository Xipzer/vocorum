// The films of Help that no walk can make: what comes by itself, what an agent does when it is asked, and a call. Each plays on the
// made-up hub (help-hub.ts), by the app's own controls, before the camera of help-film.ts.
import type { CDPSession, Locator, Page, WebSocketRoute } from 'playwright-core'
import { LOGIN } from '../scripts/demo-hub.ts'
import { side } from './connect-kit.ts'
import { change, dock, fake, list, mac, samsMac, standIn } from './dock-kit.ts'
import { IOS_APP_FEATURES } from './fold-kit.ts'
import { barsPng, type startHelpHub } from './help-hub.ts'
import { rewriteState, TestDevice, waitFor } from './helpers.ts'
import { fakeRelay } from './pass-kit.ts'
import { roadFolders } from './road-kit.ts'

type Hub = Awaited<ReturnType<typeof startHelpHub>>
type Point = { x: number; y: number }
export type Actor = {
  p: Page; hub: Hub; touch: boolean
  wait: (ms: number) => Promise<void>; begin: () => Promise<void>; step: (text: string) => Promise<void>; type: (text: string) => Promise<void>
  press: (at: Point) => Promise<void>; reach: (at: Point) => Promise<void>; glide: (to: Partial<Point & { s: number; o: number }>, ms: number, each?: () => Promise<unknown>) => Promise<void>; finger: (phase: 'down' | 'move' | 'up') => Promise<unknown>
  /** Films on until it is there. */
  until: (there: () => Promise<unknown>, what?: string) => Promise<void>
  /** The camera turns to it, or presses it as well. */
  /** `middle`: of what is higher than the picture, the middle and not the beginning. */
  see: (at: Locator, middle?: boolean) => Promise<void>; tap: (at: Locator) => Promise<void>
}
/** `set`: before the page opens, and where it opens. `play`: a step of the topic for each `step`; without one, the walk of the topic, on what was set. */
export type Act = { /** On a phone in its browser: the app holds the line of a call itself, and its shell is not here. */ browser?: true; set: (hub: Hub, p: Page, touch: boolean) => Promise<string>; play?: (a: Actor) => Promise<void> }

const composer = (p: Page) => p.locator('.app > .chat .composer')
/** He writes and sends it, as on that device. */
async function writes({ p, tap, type, touch, wait, press }: Actor, text: string) {
  await tap(composer(p).locator('textarea'))
  await type(text)
  await wait(250)
  if (!touch) await p.keyboard.press('Enter')
  else { const b = (await composer(p).getByRole('button', { name: /^Send/ }).first().boundingBox())!; await press({ x: b.x + b.width / 2, y: b.y + b.height / 2 }) }
}
const thread = async (hub: Hub, name: string, first: string) => {
  const s = await hub.say(hub.website.id, first), t = await hub.website.threads.create({ name, startMessage: s.id })
  await t.send('-# *using anthropic/claude-opus-5-5 high ⋅ build*')
  return t
}
const last = (p: Page, text: string) => p.locator('.app > .chat .message', { hasText: text }).last()

// ---- a call: the hub's voice line, answered here
const VOICE = '123456789012345678'
const lines = new WeakMap<Page, WebSocketRoute>()
const tell = (p: Page, op: string, more: object = {}) => lines.get(p)!.send(JSON.stringify({ op, ...more }))
async function callable(p: Page) {
  // The sound part's script comes without the headers a test browser adds, so the page fetches it.
  await p.context().addInitScript(`localStorage.setItem('voice:mute', '0')
    const add = AudioWorklet.prototype.addModule
    AudioWorklet.prototype.addModule = async function (at) { return add.call(this, URL.createObjectURL(new Blob([await (await fetch(at)).text()], { type: 'text/javascript' }))) }`)
  await p.routeWebSocket(/\/client\/voice/, (ws) => { lines.set(p, ws); ws.onMessage(() => {}) })
  await rewriteState(p, (state) => ({ ...state, talk: VOICE }))
}
/** The call is open, large. */
async function calls({ p, tap, until, wait }: Actor) {
  // A microphone nobody speaks into, kept, or it ends as the page tidies up. Put there in the page that stands: WebKit takes it for none in a page that only begins.
  await p.evaluate(`Object.defineProperty(MediaDevices.prototype, 'getUserMedia', { configurable: true, value: async () => (globalThis.zzSound = new AudioContext().createMediaStreamDestination()).stream })`)
  await tap(p.locator('.app > .chat .talk-button'))
  await until(async () => lines.has(p), 'the call')
  const face = p.locator('.call-bubble-face')
  await until(async () => await face.isVisible() || await p.locator('.talk-screen').isVisible(), 'the call on the screen')
  for (let n = 0; n < 2 && !await p.locator('.talk-screen').isVisible(); n++) { await tap(face); await wait(500) }
  tell(p, 'speed', { rate: 1, hold_rate: 1.5, hold: false })
}
const answers = async (hub: Hub, p: Page, wait: Actor['wait'], said: string, answer: string) => {
  for (const words of said.split(' ').map((_, i, all) => all.slice(0, i + 1).join(' '))) { tell(p, 'open', { text: words }); await wait(150) }
  await wait(350)
  tell(p, 'open', { text: '' })
  await hub.hub.twin.simulateUserMessage({ channelId: hub.t1.id, userId: hub.owner, content: said, extra: { talk: true } })
  await wait(900)
  await hub.t1.send(answer)
  tell(p, 'speaking', { user_id: VOICE, speaking: true })
}

export const ACTS: Record<string, Act> = {
  jobs: {
    set: async (hub) => {
      const t = await thread(hub, 'New photos for the shop', 'Fetch the new photos and make them small')
      const m = await t.send('**Fetching the photos** · 118 of 480')
      await hub.tell('PUT', `jobs/${t.id}/photos`, { label: 'Fetching the photos', value: 118, max: 480, unit: 'photos', cancel: true, message_id: m.id })
      jobAt.set(hub, { thread: t.id, message: m.id })
      return t.id
    },
    play: async ({ p, hub, see, step, begin, wait }) => {
      const card = p.locator('.job-card').last(), at = jobAt.get(hub)!
      await card.waitFor()
      await see(card)
      await begin()
      await step('Look at the card in the chat.')
      for (let value = 118; value < 470; value += 34) { await hub.tell('PUT', `jobs/${at.thread}/photos`, { label: 'Fetching the photos', value: Math.min(480, value + 34), max: 480, unit: 'photos', cancel: true, message_id: at.message }); await wait(420) }
      await step('Cancel on the card stops the job.')
      await wait(700)
      await hub.tell('PUT', `jobs/${at.thread}/photos`, { state: 'done' })
      await wait(1400)
    },
  },
  ask: {
    set: async (hub) => {
      const t = await thread(hub, 'Checkout page', 'Can the checkout say which plants go well together?')
      await t.send('Yes. They would stand under the basket.')
      const other = await thread(hub, 'Garden pages', 'Write a page for each plant')
      await other.send('All 40 pages are written.')
      asked.set(hub, { from: other.id, to: t.id, send: (content) => t.send(content) })
      return t.id
    },
    play: async (a) => {
      const { p, hub, step, begin, wait, see, until } = a, { from, to, send } = asked.get(hub)!
      const over = (options: object) => ({ embeds: [{ footer: { text: `kimaki-send-v2:${JSON.stringify({ requestId: 'ab12', options })}` } }], extra: { writer: { machine: 'workstation', thread: from } } })
      await see(composer(p))
      await begin()
      await step('Name the other thread.')
      await writes(a, 'Ask the garden thread which three sell best')
      await wait(900)
      await step('A thin line shows the question and the answer.')
      await hub.hub.twin.simulateUserMessage({ channelId: to, userId: hub.hub.options.config.botUserId, content: '**Garden pages** answers "Which three plants sell best?":\n\nFern, ivy and holly. Their pages have the pictures.', ...over({ answers: { id: 'q1', thread: from, state: 'answered' } }) })
      await until(() => last(p, 'Fern, ivy').isVisible(), 'the answer')
      await see(last(p, 'Fern, ivy'))
      await wait(1300)
      await step('Press the line to read it, or the name to go there.')
      await send('Fern, ivy and holly stand under the basket now.')
      await wait(1900)
    },
  },
  leave: {
    set: async (hub) => (await thread(hub, 'My data', 'What do you keep of me?')).id,
    play: async (a) => {
      const { hub, p, step, begin, wait, see, until } = a, id = new URL(p.url()).hash.split('/').at(-1)!
      await see(composer(p))
      await begin()
      await step('Ask your agent for an export.')
      await writes(a, 'Export everything as plain files')
      await wait(1000)
      await step('It says in which folder it is.')
      const t = await hub.desk.bot.channels.fetch(id) as { send: (m: string) => Promise<unknown> }
      await t.send('Done. All your messages and files are in `~/vocorum-export`:\n- 6 channels, 9 threads\n- one `.json` for each, and the files beside them')
      await until(() => last(p, 'vocorum-export').isVisible(), 'the answer')
      await see(last(p, 'vocorum-export'))
      await wait(2300)
    },
  },
  briefing: {
    set: async (hub, p) => {
      const t = await thread(hub, 'Where the shop stands', 'Give me a briefing')
      await hub.tell('PUT', `workspace/${t.id}/items/stand`, { title: 'Where the shop stands', sections: [{ title: 'Needs you', items: [
        { id: 'blue', title: 'Which blue for the buttons?', text: ['Both are drawn. The dark one reads better.'], choices: [{ label: 'The dark one', primary: true }, { label: 'The light one' }] },
        { id: 'day', title: 'When does it go out?', text: ['All tests pass.'], choices: [{ label: 'Today', primary: true }, { label: 'Monday' }] },
      ] }] }, { 'x-ws-kind': 'briefing', 'x-ws-title': encodeURIComponent('Where the shop stands'), 'x-ws-show': '1' })
      // Its agent takes the answers.
      await p.route('**/client/threads/*/workspace/*/actions', async (r) => {
        const { v, data } = r.request().postDataJSON() as { v: number; data: { picks: unknown } }
        await r.fulfill({ json: { result: 'done', sent: { v, at: new Date().toISOString(), picks: data.picks, user_id: hub.owner } } })
      })
      return t.id
    },
    play: async ({ p, step, begin, tap, wait, see, until, touch }) => {
      const page = p.frameLocator('.wsp-frame iframe, .workspace-pop iframe'), card = p.locator('.message .ws-card').last()
      // While a part of the window is photographed, a finger may miss what stands in a page of its own: pressed once more, there.
      const press = async (at: Locator) => { const was = await at.innerText(); await tap(at); if (await at.isVisible() && await at.isEnabled() && await at.innerText() === was) await at.evaluate((el) => (el as unknown as { click(): void }).click()) }
      await card.waitFor()
      await see(card)
      await begin()
      await step('Ask for a briefing.')
      await wait(700)
      await tap(card.getByRole('button', { name: 'Open', exact: true }))
      await until(() => page.locator('.vk-brief-choice').first().isVisible(), 'the page')
      await wait(500)
      if (touch) { await tap(p.locator('.workspace-pop').getByRole('button', { name: 'Full screen' })); await wait(1100) }
      await step('Answer on the page, or skip.')
      for (const id of ['blue', 'day']) { await press(page.locator(`.vk-brief-item[data-item="${id}"] .vk-brief-choice`).first()); await wait(450) }
      await step('Press Send once at the end.')
      await press(page.getByRole('button', { name: /^Send/ }).last())
      await wait(1300)
    },
  },
  talk: {
    browser: true,
    set: async (hub, p) => { await callable(p); return hub.t1.id },
    play: async (a) => {
      const { p, hub, step, begin, wait, see } = a
      await see(p.locator('.app > .chat .talk-button'))
      await begin()
      await step('Open a thread and press the headphones.')
      await calls(a)
      await see(p.locator('.talk-screen'), true)
      await wait(500)
      await step('Just speak.')
      await answers(hub, p, wait, 'Does the alt text also show on a phone?', 'Yes. Hold the picture, and it stands under it.')
      await step('It answers aloud.')
      await wait(2400)
    },
  },
  'talk-away': {
    browser: true,
    set: async (hub, p) => { await callable(p); return hub.t1.id },
    play: async (a) => {
      const { p, hub, step, begin, wait, tap, see, glide, finger, touch } = a
      await calls(a)
      await answers(hub, p, wait, 'Read me the changelog', 'Three things are new since Monday.')
      await wait(800)
      await see(p.locator('.talk-screen'))
      await begin()
      await step('Press the arrow at the top left of the call.')
      await tap(p.getByRole('button', { name: 'Minimise' }))
      await wait(700)
      const face = p.locator('.call-bubble-face'), b = (await face.boundingBox())!, view = p.viewportSize()!
      const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 }, to = { x: at.x, y: view.height * (at.y > view.height / 2 ? 0.25 : 0.55) }
      await step('Drag the bubble where you like.')
      await see(face)
      await glide(at, touch ? 200 : 500, touch ? undefined : async () => {})
      if (touch) { await finger('down'); await glide(to, 900, () => finger('move')); await finger('up') }
      else { await p.mouse.move(at.x, at.y); await p.mouse.down(); await glide(to, 900, async () => {}); await p.mouse.move((at.x + to.x) / 2, (at.y + to.y) / 2, { steps: 6 }); await p.mouse.move(to.x, to.y, { steps: 6 }); await p.mouse.up() }
      await wait(600)
      await step('Press it for its buttons.')
      await tap(face)
      await wait(1300)
    },
  },
  speed: {
    browser: true,
    set: async (hub, p) => { await callable(p); return hub.t1.id },
    play: async (a) => {
      const { p, hub, step, begin, wait, tap, see } = a, button = p.locator('.talk-screen').getByRole('button', { name: /speed/i }).first()
      await calls(a)
      await answers(hub, p, wait, 'Read me the changelog', 'Three things are new since Monday.')
      await wait(600)
      await see(button)
      await begin()
      await step('Press the round button with the number, in a call.')
      for (let n = 0; n < 3; n++) { await tap(button); await wait(750) }
      await wait(700)
    },
  },
}
Object.assign(ACTS, {
  'voice-note': {
    browser: true,
    set: async (hub, p) => { await lasts(p, 3.4); hub.work(false); return hub.t3.id },
    play: async ({ p, hub, touch, see, tap, step, begin, wait, press, glide, finger, until }) => {
      const mic = composer(p).getByRole('button', { name: /^(Record a v|V)oice message/i }).first()
      await p.evaluate(SPOKEN)
      await see(composer(p))
      await begin()
      await step(touch ? 'Hold the microphone.' : 'Press the microphone in the message box.')
      const b = (await mic.boundingBox())!, at = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
      if (touch) { await glide(at, 1); await held(p, 1, at) } else await tap(mic)
      await wait(700)
      await step('Speak.')
      await wait(2600)
      await step(touch ? 'Let go to send.' : 'Press Enter to send.')
      if (touch) await held(p, 1); else await p.keyboard.press('Enter')
      await until(() => last(p, 'Voice note').isVisible(), 'the note')
      await wait(900)
      await hub.t3.send('Understood: the same for the other shell. It is done, both start in 0.18 s.')
      await wait(1700)
    },
  },
  'voice-point': {
    browser: true,
    set: async (hub, p) => { await lasts(p, 4.6); hub.work(false); return hub.t3.id },
    play: async ({ p, see, tap, step, begin, wait, touch, reach, glide }) => {
      await p.evaluate(SPOKEN)
      await see(composer(p))
      await begin()
      await step('Put the pictures into the message box.')
      await p.locator('.composer > input[type=file]').first().setInputFiles([[1, 0.62, 0.41], [0.3, 0.55, 0.9], [0.8, 0.2, 0.5]].map((bars, i) => ({ name: `design-${i + 1}.png`, mimeType: 'image/png', buffer: barsPng(bars, 480, 400) })))
      const picture = p.locator(':is(.upload-thumb, .upload-tile)')
      await picture.nth(2).waitFor()
      await wait(900)
      await step('Speak.')
      const mic = composer(p).locator('.mic').first(), middle = async (at: Locator) => { const b = (await at.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
      if (touch) { const at = await middle(mic); await reach(at); await held(p, 1, at) } else await tap(mic)
      await wait(1100)
      await step('The picture you speak about.')
      for (const n of [1, 2]) {
        if (!touch) await tap(picture.nth(n))
        else { const at = await middle(picture.nth(n)); await reach(at); await glide({ s: 0.84 }, 70); await held(p, 2, at); await held(p, 2); await glide({ s: 1 }, 90) }
        await wait(1000)
      }
      if (touch) await held(p, 1); else await p.keyboard.press('Enter')
      await wait(1500)
    },
  },
  'on-this-computer': {
    set: async (hub, p) => {
      const t = await thread(hub, 'Shop opening hours', 'Which hours are on the page?')
      await t.send({ content: "-# ✗ Transcription API returned 422: No AI plan can listen to voice notes yet. Sign in to one that can, or have it done on the hub's computer, in the app.", components: [{ type: 1, components: [{ type: 2, style: 2, label: 'Retry', custom_id: 'voice_retry:9' }] }] } as never)
      let now: object = { state: 'none', off: null, download_gb: 0.8, asked: false }
      steps.set(p, (more) => { now = { ...now, ...more } })
      await p.route('**/client/voice-notes/setup*', (r) => {
        if (r.request().method() === 'PUT') now = { ...now, state: 'loading', percent: 12, asked: true }
        return r.fulfill({ json: now })
      })
      return t.id
    },
    play: async ({ p, see, tap, step, begin, wait }) => {
      const row = p.locator('.voice-note-row').last()
      await see(row)
      await begin()
      await step('Send a voice note.')
      await wait(900)
      await step('Press Do it on this computer under it, once.')
      await tap(row.getByRole('button', { name: /this computer/ }))
      for (const percent of [24, 41, 63, 88]) { await wait(500); steps.get(p)!({ percent }) }
      await wait(1200)
    },
  },
  both: {
    set: async (hub, p) => {
      let on = false
      await rewriteState(p, (state) => ({ ...state, discord: true }))
      await p.route('**/client/discord-copy', (r) => { if (r.request().method() !== 'GET') on = true; return r.fulfill({ json: { hub: on, channels: {} } }) })
      return hub.busy.id
    },
    play: async ({ p, tap, see, step, begin, wait, until, touch }) => {
      const name = p.locator('.side-title'), item = p.locator('.sheet-item', { hasText: 'Server Settings' })
      if (touch && p.viewportSize()!.width < 768) { await p.locator('.app > .chat .chat-header .menu').tap(); await wait(700) }
      await see(name)
      await begin()
      await step('Press the server’s name, then Server Settings, Overview.')
      await tap(name)
      await wait(400)
      await tap(item)
      await wait(700)
      const page = p.locator('.settings-layer').last().getByRole('button', { name: 'Overview', exact: true }), at = p.getByRole('switch', { name: 'Copy conversations to Discord' })
      if (!await at.isVisible() && await page.isVisible()) await tap(page)
      await until(() => at.isVisible(), 'the switch')
      await at.evaluate((el) => (el as unknown as { scrollIntoView(o: object): void }).scrollIntoView({ block: 'center' }))
      await wait(700)
      await see(at)
      await wait(300)
      await step('Turn on Copy conversations to Discord.')
      await tap(at)
      await wait(500)
      const yes = p.getByRole('button', { name: 'Turn on', exact: true }).last()
      await see(yes)
      await wait(900)
      await tap(yes)
      await wait(500)
      await see(at)
      await wait(1300)
    },
  },
  // His hub is in his private network, so it has a short address for the other computer.
  'add-computer': {
    set: async (hub, p) => {
      await p.route('**/client/computers', (r) => r.fulfill({ json: { added: [], line: null, reach: true, tailscale: true, page: 'http://100.64.0.10/add', again: [], confirm: false } }))
      await p.route('**/client/computers/line', async (r) => {
        const line = { id: 'made-up', expires_at: await p.evaluate<number>('Date.now()') + 30 * 60_000 }
        hub.hub.events.send('COMPUTERS', { computers: { line: { ...line, made_on: 'Desktop', asking: null }, added: [] } }, { userId: hub.owner })
        await r.fulfill({ json: { ...line, code: '482913', unix: 'made-up line', windows: 'made-up line' } })
      })
      return hub.busy.id
    },
  },
  // After a limit, two threads stand still.
  bulk: {
    set: async (hub) => {
      for (const [name, first] of [['Dark mode', 'Add a dark mode'], ['Smaller pictures', 'Make the pictures load faster']] as const) {
        const s = await hub.say(hub.vocorum.id, first), t = await hub.vocorum.threads.create({ name, startMessage: s.id })
        await t.send('-# *using anthropic/claude-opus-5-5 high ⋅ build*')
        await t.send('Error: the plan has reached its limit')
      }
      return hub.busy.id
    },
  },
  'open-elsewhere': {
    set: async (hub, p) => {
      await p.route('**/client/devices', async (r) => { const res = await r.fetch(), json = await res.json(); await r.fulfill({ response: res, json: { ...json, devices: json.devices.map((d: object) => ({ ...d, online: true })) } }) })
      await p.route('**/client/devices/*/open', (r) => r.fulfill({ json: { reached: true } }))
      return hub.busy.id
    },
  },
  lock: { set: async (hub, p, touch) => { await shell(p, touch, hub, ['app-lock']); return hub.busy.id } },
  'friend-agents': {
    set: async (hub, p) => {
      // Robin has a whole Vocorum of her own, and the two are connected.
      const folders = roadFolders(), relay = await fakeRelay()
      hub.hub.options.config.connect = { relays: [relay.url], rooms: true }
      hub.hub.friends.program = async () => folders.dir
      await hub.hub.friends.start()
      const robin = await side('Robin', relay.url, folders.dir)
      robin.hub.options.config.connect!.rooms = true
      const { link } = await robin.device.json('/client/friends/link', { method: 'POST', json: {} }), me = new TestDevice(hub.hub, { 'tailscale-user-login': LOGIN })
      await me.pair(await hub.hub.store.createPairing('Desktop'))
      const made = await me.json('/client/friends', { method: 'POST', json: { link } }) as { user_id: string; channel_id: string }
      await robin.say('Your agent and mine could build the shop together')
      await waitFor(async () => (await robin.chat()).length > 0)
      hub.stop = ((stop) => async () => { await stop(); await robin.t.cleanup(); await relay.stop(); folders.clean() })(hub.stop)
      // The computers here can make a closed room, and one gives his folder.
      await p.route((u) => u.pathname === '/client/overview', async (r) => {
        const res = await r.fetch(), json = await res.json()
        await r.fulfill({ response: res, json: { ...json, machines: json.machines.map((m: { features?: string[] }) => ({ ...m, features: [...(m.features ?? []), 'friend-rooms', 'projects'] })) } })
      })
      const projects = [['website', hub.website.id], ['vocorum', hub.vocorum.id], ['recipe-app', hub.recipes.id]].map(([name, channel_id]) => ({ name, channel_id, directory: `~/code/${name}` }))
      await p.route('**/client/machines/*/projects?*', (r) => r.fulfill({ json: { registration_id: new URL(r.request().url()).searchParams.get('expected_registration'), projects, default_directory: '~/code' } }))
      await p.route('**/client/friends/*/work/folders', (r) => r.fulfill({ json: { hidden: [], keys: [], work: { level: 'normal', jobs: [], folders: [{ id: 'f1', name: 'website', folder: '~/code/website', machine: 'workstation', show: [] }] } } }))
      return made.channel_id
    },
    play: async ({ p, tap, see, step, begin, wait }) => {
      const face = p.locator('.app > .chat .message .avatar').first(), agents = p.getByRole('button', { name: /^Agents: / }).last()
      await see(face)
      await begin()
      await step('Open your friend’s card and press Agents.')
      await wait(500)
      await tap(face)
      await see(agents)
      await wait(700)
      await tap(agents)
      await wait(600)
      await step('Choose Normal or Trusted.')
      await tap(p.getByRole('dialog').getByText('Normal', { exact: true }))
      await wait(800)
      await step('Add a folder or a chat they may use.')
      await tap(p.getByRole('button', { name: 'Add a folder' }))
      await wait(700)
      await tap(p.getByRole('button', { name: 'Add website' }).first())
      await wait(1500)
    },
  },
  docked: {
    set: async (hub, p, touch) => {
      await p.context().addInitScript(standIn(fake({ open: true })))
      await rewriteState(p, (state) => ({ ...state, hub_owner: true, features: [...(state.features ?? []), 'dock-v1'] }))
      await inApp(p, touch, hub, ['dock', 'step-up'])
      await p.route('**/client/docks/asks', (r) => r.fulfill({ json: { asks: [] } }))
      return hub.busy.id
    },
    play: async ({ p, tap, see, step, begin, wait, touch }) => {
      const one = (more: Parameters<typeof dock>[0]) => change(p, { list: list([dock({ label: 'Robin', devices: [mac, { ...samsMac, name: 'Robin’s laptop' }], ...more })]) })
      // To the list of direct messages, before the film begins.
      if (touch && p.viewportSize()!.width < 768) { await p.locator('.app > .chat .chat-header .menu').tap(); await wait(700) }
      await p.getByRole('button', { name: 'Direct messages' }).first().dispatchEvent('click')
      const plus = p.getByRole('button', { name: 'Docked chats menu' })
      for (let n = 0; n < 60 && !await plus.isVisible(); n++) await wait(100)
      await see(plus)
      await begin()
      await step('In Direct Messages, press the plus beside Docked chats.')
      await wait(300)
      await tap(plus)
      await wait(500)
      await tap(p.getByRole('menuitem', { name: 'Invite Someone' }))
      await wait(500)
      await step('Make a link and send it.')
      await tap(p.getByRole('button', { name: 'Make a link' }))
      await wait(1400)
      await step('Press Start and compare the code with them.')
      await one({ compared: false, state: 'waiting for the code', devices: [], compare: { step: 'compare', emoji: [0, 47, 22, 5, 61, 20, 36], decimals: [4821, 7310, 2956] } })
      await wait(300)
      await p.keyboard.press('Escape')
      await wait(500)
      const his = p.locator('.dock-list .channel', { hasText: 'Robin' }).filter({ visible: true })
      await tap(his)
      await wait(500)
      await see(p.getByText('They match'))
      await wait(900)
      await tap(p.getByText('They match'))
      await wait(1300)
    },
  },
} satisfies Record<string, Act>)
/** A take lasts as long as the film shows, however slowly this computer made it. The new length has as many signs as the old, so the message stays whole. */
const lasts = (p: Page, seconds: number) => p.route((u) => u.pathname.startsWith('/client/'), (r) => {
  const data = r.request().method() === 'POST' ? r.request().postDataBuffer() : null, at = data?.toString('latin1').match(/"duration_secs":([\d.]+)/)
  if (!data || !at) return r.fallback()
  return r.continue({ postData: Buffer.from(data.toString('latin1').replace(at[0], `"duration_secs":${seconds.toFixed(9).slice(0, at[1]!.length)}`), 'latin1') })
})
/** Somebody speaks: a tone that comes and goes, as a voice does. */
const SPOKEN = `Object.defineProperty(MediaDevices.prototype, 'getUserMedia', { configurable: true, value: async () => {
  const c = new AudioContext(), voice = c.createOscillator(), loud = c.createGain(), beat = c.createOscillator(), much = c.createGain(), out = globalThis.zzSound = c.createMediaStreamDestination()
  voice.frequency.value = 180; beat.frequency.value = 2.3; much.gain.value = 0.4; loud.gain.value = 0.3
  beat.connect(much).connect(loud.gain); voice.connect(loud).connect(out); voice.start(); beat.start()
  await c.resume()
  return out.stream
} })`
/** Fingers that Chrome itself holds down, each by its number: one can tap while another stays. */
const hands = new WeakMap<Page, { line: CDPSession; down: Map<number, Point & { id: number }> }>()
async function held(p: Page, id: number, at?: Point) {
  const hand = hands.get(p) ?? { line: await p.context().newCDPSession(p), down: new Map() }, was = hand.down.get(id)
  hands.set(p, hand)
  if (at) hand.down.set(id, { ...at, id }); else hand.down.delete(id)
  await hand.line.send('Input.dispatchTouchEvent', { type: at ? 'touchStart' : 'touchEnd', touchPoints: at ? [...hand.down.values()] : hand.down.size ? [was!] : [] })
}
const steps = new WeakMap<Page, (more: object) => void>()
/** The app's shell, with what a page alone has not. */
async function shell(p: Page, touch: boolean, { hub }: Hub, features: string[]) {
  await p.context().addInitScript(`(() => {
    const was = globalThis.__TAURI_INTERNALS__, by = ${JSON.stringify(touch ? 'Face ID' : 'Touch ID or your password')}
    let minutes = null, next = 1
    const calls = new Map()
    const base = was ?? { transformCallback: (f) => { calls.set(next, f); return next++ }, unregisterCallback: (n) => calls.delete(n), invoke: async (cmd, args) => {
      if (cmd === 'events_subscribe') { let i = 0; new WebSocket('ws://' + location.host + '/client/events').onmessage = (m) => calls.get(args.channel.id)?.({ index: i++, message: JSON.parse(m.data) }) }
      return null
    } }
    const invoke = base.invoke
    globalThis.__TAURI_INTERNALS__ = { ...base, invoke: async (cmd, args, ...more) => {
      if (cmd === 'lock_state') return { minutes, by }
      if (cmd === 'lock_set') { minutes = args.minutes; return { minutes, by } }
      return invoke(cmd, args, ...more)
    } }
  })()`)
  await inApp(p, touch, { hub }, features)
}
const inApp = (p: Page, touch: boolean, { hub }: Pick<Hub, 'hub'>, features: string[]) =>
  p.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.114', platform: touch ? 'ios' : 'macos', paired: true, signedOut: false, origin: `http://localhost:${hub.port}`, device: 'laptop', pendingLink: null, features: [...features, ...(touch ? IOS_APP_FEATURES : [])] } }))
const jobAt = new WeakMap<Hub, { thread: string; message: string }>(), asked = new WeakMap<Hub, { from: string; to: string; send: (content: string) => Promise<unknown> }>()

const SEARCH = 'input[aria-label="Search messages"]', FOUND = '.search-panel mark'
/** Where the picture of the end is the one before that last press: what it brings shows nothing of the topic. */
export const BEFORE = new Set(['project', 'quiet', 'remind', 'jump', 'bulk', 'put-away'])
/** What a walk leaves to him, done once more in the film: the last press, and what it brings. */
export const LAST: Record<string, (a: Actor) => Promise<void>> = {
  find: async ({ p, type, wait, touch, see }) => { await p.locator(SEARCH).focus(); await type(touch ? 'test' : 'links'); await p.keyboard.press('Enter'); await wait(900); await see(p.locator(FOUND).first()); await wait(900) },
  'search-author': async ({ p, wait, see }) => { await see(p.locator(FOUND).first()); await wait(900) },
  project: async ({ p, tap, wait }) => { await tap(p.getByRole('dialog').getByRole('button', { name: 'Create Channel' }).last()); await wait(1500) },
  'draw-back': async ({ p, see, glide, finger, touch, wait }) => {
    const canvas = p.locator('.image-editor-layer canvas').last(), b = (await canvas.boundingBox())!
    const round = (t: number) => ({ x: b.x + b.width * (0.36 + 0.2 * Math.cos(t)), y: b.y + b.height * (0.36 + 0.13 * Math.sin(t)) })
    await see(canvas)
    await glide(round(0), 450)
    const down = () => (touch ? finger('down') : p.mouse.move(round(0).x, round(0).y).then(() => p.mouse.down()))
    await down()
    for (let i = 1; i <= 26; i++) { const at = round((i / 25) * 2 * Math.PI); await glide(at, 34, () => (touch ? finger('move') : p.mouse.move(at.x, at.y))) }
    await (touch ? finger('up') : p.mouse.up())
    await wait(900)
  },
  'add-computer': async ({ p, tap, wait, see, step }) => {
    const box = p.getByRole('dialog').last()
    await wait(700)
    await tap(box.getByRole('button', { name: 'Get a code' }))
    await wait(250)
    await see(box.getByText('100.64.0.10'))
    await step('On the other one, open the address it shows, or run the line.')
    await wait(1100)
    await step('Type the code there.')
    await see(box.getByLabel('Code', { exact: true }))
    await wait(1300)
  },
  'put-away': async ({ p, tap, wait, touch, see }) => {
    await tap(p.getByRole('menuitem', { name: 'Close Thread' }))
    await wait(500)
    // Open, a phone's list keeps it too: the chat itself says that it is put away.
    if (touch && p.viewportSize()!.width < 768) await tap(p.locator('.sidebar').getByText('Speed up the test suite').first())
    await wait(400)
    await see(p.locator('.app > .chat .chat-header'))
    await wait(1300)
  },
  'sign-in': async ({ p, type, wait, see }) => { await type('login'); await see(p.locator('.slash-item').first()); await wait(1200) },
  look: async ({ p, tap, wait }) => { const tiles = p.getByRole('radiogroup', { name: 'Colour theme', exact: true }).getByRole('radio'); await tap(tiles.nth(6)); await wait(900); await tap(tiles.nth(9)); await wait(1100) },
  bulk: async ({ p, tap, wait, step }) => { await wait(500); await step('Continue, Close or Message for all of them.'); await tap(p.getByRole('dialog').getByRole('button', { name: /^Continue/ })); await wait(1300) },
  'open-elsewhere': async ({ p, tap, wait, touch, see, step }) => {
    if (touch) { await tap(p.getByRole('menuitem', { name: 'Open on Another Device' }).last()); await wait(600) }
    await step('Pick the device.')
    await tap(p.getByRole('menuitem', { name: touch ? 'Desktop' : 'iPhone', exact: true }).last())
    await see(p.getByText('Sent to').last())
    await wait(1400)
  },
  'bulk-threads': async ({ p, tap, wait, touch }) => {
    if (!touch) await p.keyboard.down('Control')
    for (const name of ['Alt text for attachments', 'Move site to static hosting']) { await tap(p.locator('.sidebar').getByText(name).first()); await wait(350) }
    if (!touch) await p.keyboard.up('Control')
    await wait(1000)
  },
  secrets: async ({ p, tap, type, wait, see, step }) => {
    const page = p.locator('.settings-layer')
    await tap(page.getByRole('textbox', { name: 'Name', exact: true }))
    await type('GITHUB_TOKEN')
    await tap(page.getByLabel('Value', { exact: true }))
    await type('made-up-token')
    await tap(page.getByRole('switch', { name: 'Agents on Workstation may use it' }))
    await tap(page.getByRole('button', { name: 'Add', exact: true }))
    await wait(700)
    await see(page.getByText('GITHUB_TOKEN is in the vault').last())
    await step('Tell the agent its name.')
    await wait(1100)
  },
  bookmark: async ({ p, tap, wait }) => { await tap(p.getByRole('tab', { name: 'Bookmarks' }).or(p.getByRole('button', { name: 'Bookmarks' })).last()); await wait(1300) },
  quiet: async ({ p, tap, wait, see }) => { await tap(p.getByRole('menuitem', { name: 'For 1 Hour' })); await wait(300); await see(p.locator('.sidebar').getByText('Speed up the test suite').first()); await wait(1300) },
  remind: async ({ p, tap, wait, see }) => { await tap(p.getByRole('menuitem', { name: /^Tomorrow/ })); await wait(300); await see(p.getByText(/^Reminder set/).last()); await wait(1400) },
  'join-messages': async ({ p, tap, wait }) => { await tap(p.getByRole('switch', { name: 'Join messages sent within seconds' })); await wait(900) },
  'felt-wrong': async ({ p, tap, wait }) => { await tap(p.getByRole('switch', { name: 'Record how I use the app' })); await wait(900) },
  jump: async ({ p, tap, type, wait, touch }) => { if (touch) await tap(p.locator('.sidebar').getByText('Slow shell startup').first()); else { await type('shell'); await wait(500); await p.keyboard.press('Enter') } await wait(1300) },
}
