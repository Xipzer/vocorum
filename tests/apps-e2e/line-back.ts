// How soon the hub's events are there again once the line carries something again, in a real app (Linux). The app meets its hub
// through a relay on the hub's own ports of another address; while the line is gone it takes every connection and carries
// nothing, and those made then stay without an answer for good, as after lost packets.
//
//   node --import tsx tests/apps-e2e/line-back.ts <the app's program> [times] [asks|alone|refused|dies|stands|tunnel|works|upload|press|change|message|why|start] [hidden] [seconds gone]
//
// asks: the page puts small questions meanwhile, as it does while the line is down: one every 0.5 s, every 3 s after 3 minutes,
// each given up after 4 s. refused: the hub no longer
// knows the device; how often the app comes back to it within 40 s. dies: the connections there are die without a word and new ones
// work; from his opening a chat until the app has noticed (a new connection), is back, and has the chat's messages.
// stands: the hub stands still for ten seconds with a read, a change and a message under way; tunnel: the line is gone without a word for twelve.
// works: the same as stands, and the hub works on the change for twenty seconds. upload: files go up over a slow line as the event
// stream begins anew. press: an agent's button in the tunnel, each second time heard by the hub, whose answer is lost.
// change: he makes a new channel private in its settings; what the hub got and what the page says. After it which of the above
// it is: stands, works, tunnel, dies, or wakes: as works, and the hub stands still for two seconds again once it woke.
// message: he sends one on a line that died. press takes dies too, and works: the hub is at work on it for fifteen
// seconds and stands still from the second to the eleventh; `joined`: how many more came for it meanwhile.
// start: the app is started with the hub off (each second time with a hub that takes the connection and says nothing), and he
// writes a message in the chat he had open; then the hub is back. How long until its events and the message are there, and how
// often the message is there in the end.
// why: what the page hears of the hub, asked every half second, as nothing listens there, as nobody there says a word, as the
// hub stands still and as it is there again; each change of the answer with its time.

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import net from 'node:net'
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, type AnyThreadChannel } from 'discord.js'
import { asPage } from './as-page.ts'
import { throwawayHub } from './hub.ts'
import { launchLinux } from './linux.ts'
import { nobodyAt, WATCHES } from './why.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const [app, times = '10', page = 'asks', seen = '', away = ''] = process.argv.slice(2)
const ELSEWHERE = '127.0.0.2'

async function relay(port: number) {
  const open = new Set<net.Socket>()
  const dead = new Set<net.Socket>(), unheard = new Set<net.Socket>()
  let carries = true
  let held: Array<{ from: net.Socket; goes: () => void }> | undefined, late: Set<net.Socket> | undefined
  let came = 0, bytes = 0, up = 0, rate = 0, free = 0
  const server = net.createServer((from) => {
    came++
    const hub = net.connect(port, '127.0.0.1')
    const lost = !carries
    if (lost) hub.destroy()
    for (const [a, b] of [[from, hub], [hub, from]] as const) {
      const goes = (part: Buffer) => {
        if (held && (!late || late.has(from))) held.push({ from, goes: () => b.write(part) })
        else if (!lost && (a === from && unheard.has(from) || carries && !dead.has(from))) b.write(part)
      }
      a.on('data', (part) => {
        bytes += part.length
        if (a !== from) return goes(part)
        up += part.length
        if (!rate) return goes(part)
        // A slow line: all connections take their turn on it.
        a.pause()
        free = Math.max(free, performance.now()) + (part.length / rate) * 1000
        setTimeout(() => { goes(part); a.resume() }, free - performance.now())
      })
      a.on('error', () => {}).on('close', () => { if (!lost) b.destroy() })
    }
    open.add(from)
    from.on('close', () => open.delete(from))
  })
  const opens = () => new Promise<void>((resolve) => server.listen(port, ELSEWHERE, resolve))
  await opens()
  return {
    opens,
    /** Nothing listens there any more. */
    async shuts() { const shut = once(server, 'close'); server.close(); for (const s of open) s.resetAndDestroy(); await shut },
    count: () => ({ came, bytes, up }),
    /** At most so many bytes a second go up; 0: as fast as it goes. */
    slow(to: number) { rate = to },
    goes() { carries = false; for (const s of open) s.resetAndDestroy() },
    comes() { carries = true },
    /** What comes meanwhile is kept, and goes on after `ms`: a hub that stands still. */
    async stands(ms: number, first?: () => Promise<unknown>) {
      const was = new Set(open)
      held = []
      await sleep(ms)
      // The connections made meanwhile go on before those that were there, until `first` ends: a hub answers them in any order.
      if (first) {
        const all = held
        late = was
        held = all.filter((one) => was.has(one.from))
        for (const one of all) if (!was.has(one.from)) one.goes()
        await first()
        late = undefined
      }
      const all = held
      held = undefined
      for (const one of all) one.goes()
    },
    /** Neither what is open nor what is new carries anything, without a word. */
    leaves(heard = false) { for (const s of open) { dead.add(s); if (heard) unheard.add(s) } carries = false },
    dies() { for (const s of open) dead.add(s) },
    buries() { for (const s of dead) s.destroy(); dead.clear(); unheard.clear() },
    stop() { for (const s of open) s.destroy(); server.close() },
  }
}

const hub = await throwawayHub()
const { port, httpPort } = hub.hub.privateListener!
const [line, setup] = [await relay(port), await relay(httpPort!)]
const link = new URL(await hub.pairLink('line back'))
link.searchParams.set('a', ELSEWHERE)
let run = await launchLinux({ app: app!, link: link.href })
const sockets = () => [...(hub.hub.events as unknown as { sockets: Map<unknown, unknown> }).sockets.keys()]
const streams = () => sockets().length
/** Waits for an event stream that is not among those there now. */
const anew = () => {
  const old = sockets()
  return () => until('a new event stream', 5_000, () => sockets().some((one) => !old.includes(one)), 2).then(() => sleep(20), () => {})
}
// What is asked with `works` in its address the hub begins to answer twenty seconds later, and all else at once.
const [tls] = (hub.hub.privateListener as unknown as { servers: import('node:http').Server[] }).servers
const answers = tls!.listeners('request') as Array<(...of: unknown[]) => void>
tls!.removeAllListeners('request')
const changes: string[] = []
tls!.on('request', (request, response) => { if (request.method === 'PUT' && request.url?.endsWith('/private')) changes.push(request.url) })
tls!.on('request', (request, response) => void setTimeout(() => { for (const one of answers) one.call(tls, request, response) }, request.url?.includes('&works') || (seen === 'works' || seen === 'wakes') && request.url?.endsWith('/private') ? 20_000 : 0))
const until = async (what: string, ms: number, is: () => boolean | Promise<boolean>, step = 5) => {
  const began = performance.now()
  while (!(await is())) {
    if (performance.now() - began > ms) throw new Error(`${what}: not within ${ms / 1000} s`)
    await sleep(step)
  }
  return performance.now() - began
}
try {
  await until('the channel list', 90_000, () => run.eval<boolean>(`Boolean(document.querySelector('.sidebar .channel'))`).catch(() => false), 500)
  if (seen === 'hidden') await run.eval(`window.__TAURI_INTERNALS__.invoke('set_focus', { focus: { channel_id: null, visible: false } })`)
  await run.eval(`(window.fresh = [], ['vocorum:hub-fresh', 'vocorum:network', 'vocorum:resumed', 'online'].forEach((sign) => addEventListener(sign, (e) => window.fresh.push(sign + ' ' + JSON.stringify(e.detail ?? '') + ' ' + Math.round(performance.now())))), 1)`)
  if (page === 'asks') {
    await run.eval(`(window.down = 0, window.told = {}, (async () => { for (;;) {
      const down = window.down && performance.now() - window.down
      if (down) fetch('/client/auth/status', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(4000) }).then((r) => r.status + (r.headers.get('x-vocorum-app') ?? ''), (e) => e.name).then((said) => { window.told[said] = (window.told[said] ?? 0) + 1 })
      await new Promise((r) => setTimeout(r, !down ? 20 : down < 180_000 ? 500 : 3000))
    } })(), 1)`)
  }
  if (page === 'message') {
    // Sent on a line that died, with new ones that work.
    await run.eval(`(location.hash = '#/c/${hub.demo.kimaki.id}', 1)`)
    await until('the message box', 20_000, () => run.eval<boolean>(`Boolean(document.querySelector('.chat .composer textarea'))`), 200)
    for (let i = 0; i < Number(times); i++) {
      await sleep(6_000)
      line.dies()
      await run.eval(`(() => {
        const box = document.querySelector('.chat .composer textarea')
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'message ${i}')
        box.dispatchEvent(new Event('input', { bubbles: true }))
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }))
        return 1
      })()`)
      const count = () => hub.hub.twin.prisma.message.count({ where: { content: `message ${i}` } })
      const there = Math.round(await until('the message', 90_000, async () => (await count()) > 0, 20))
      await sleep(8_000)
      console.log(JSON.stringify({ page, there, messages: await count(), said: await run.eval('[...document.querySelectorAll("[role=alert]")].map((e) => e.textContent.trim()).filter(Boolean)') }))
      line.buries()
    }
  } else if (page === 'change') {
    for (let i = 0; i < Number(times); i++) {
      const channel = await hub.demo.kimaki.guild.channels.create({ name: `change-${i}` })
      await run.eval(`(location.hash = '#/c/${channel.id}', 1)`)
      const add = `[...document.querySelectorAll('.chat button')].find((b) => b.textContent.includes('Add members or roles'))`
      const choice = `document.querySelector('.settings-layer [role=switch][aria-label="Private Channel"], .settings-layer label [role=switch]')`
      // The page can be drawn anew between the look and the press.
      await until('the switch', 50_000, () => run.eval<boolean>(`(!${choice} && ${add}?.click(), Boolean(${choice}))`), 400)
      await sleep(5_000)
      const heard = seen === 'tunnel' && i % 2 === 1, had = changes.length
      // Awake for as long as the new event stream needs, or longer.
      const awake = [0, 5, 20, 50, 200, 1_000][i % 6]!
      const newer = anew()
      if (seen === 'works') void sleep(1_000).then(() => line.stands(10_000, newer))
      else if (seen === 'wakes') void sleep(1_000).then(() => line.stands(10_000, newer)).then(() => awake && sleep(awake)).then(() => line.stands(2_000))
      else if (seen === 'stands') void line.stands(10_000)
      else if (seen === 'dies') line.dies()
      else { line.leaves(heard); void sleep(12_000).then(() => line.comes()) }
      await run.eval(`(window.words = [], ((began) => { const look = () => { for (const one of document.querySelectorAll('[role=alert]')) { const said = one.textContent.trim(); if (said && !window.words.some((w) => w[1] === said)) window.words.push([Math.round(performance.now() - began), said]) } }; clearInterval(window.looks); window.looks = setInterval(look, 50) })(performance.now()), ${choice}.click(), 1)`)
      await sleep(30_000)
      const isPrivate = await run.eval(`${choice}?.getAttribute('aria-checked')`)
      console.log(JSON.stringify({ page, seen, ...(seen === 'wakes' && { awake }), heard, hubGot: changes.length - had, said: await run.eval('window.words'), shows: isPrivate, off: await run.eval(`Boolean(${choice}?.disabled)`) }))
      line.buries()
      await run.eval(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), location.reload(), 1)`)
      await sleep(4_000)
    }
  } else if (page === 'press') {
    let pressed = 0
    hub.demo.bot.removeAllListeners(Events.InteractionCreate)
    hub.demo.bot.on(Events.InteractionCreate, (i) => {
      if (!i.isButton()) return
      pressed++
      void i.deferUpdate().catch(() => {})
    })
    // The hub is not done with the first press as the page asks for it again: that one joins it.
    let joined = 0, busy = 0
    const { attempts } = hub.hub, interaction = attempts.interaction.bind(attempts)
    if (seen === 'works') attempts.interaction = ((user, attempt, asked, what, start, answer) => {
      if (busy) joined++
      return interaction(user, attempt, asked, what, start, async (id, before) => {
        busy++
        const said = await answer(id, before)
        await sleep(15_000)
        busy--
        return said
      })
    }) as typeof interaction
    const ask = new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('ask:tunnel').setLabel('Go on then').setStyle(ButtonStyle.Primary))
    await ((await hub.demo.bot.channels.fetch(hub.demo.thread.id)) as AnyThreadChannel).send({ content: 'Shall I?', components: [ask] })
    await run.eval(`(location.hash = '#/c/${hub.demo.thread.id}', 1)`)
    const rows: unknown[] = []
    for (let i = 0; i < Number(times); i++) {
      await sleep(5_000)
      const press = `[...document.querySelectorAll('.message button:not([disabled])')].find((b) => b.textContent.includes('Go on then'))`
      await until('the button', 20_000, () => run.eval<boolean>(`Boolean(${press})`), 200)
      const [before, heard, newer] = [pressed, i % 2 === 1, anew()]
      joined = 0
      if (seen === 'dies') line.dies()
      else if (seen === 'works') void sleep(1_000).then(() => line.stands(10_000, newer))
      else line.leaves(heard)
      await run.eval(`(${press}.click(), 1)`)
      if (seen !== 'dies') await sleep(12_000)
      const inside = pressed - before
      line.comes()
      const began = performance.now()
      await until('the press', 60_000, () => pressed > before).catch(() => {})
      const at = Math.round(performance.now() - began)
      // Long enough for a second one, if there were any.
      await sleep(25_000)
      rows.push({ ...(seen === 'works' && { joined }), heardInTheTunnel: inside, afterLine: at, pressed: pressed - before, said: await run.eval('[...document.querySelectorAll("[role=alert]")].map((e) => e.textContent)') })
      line.buries()
    }
    for (const row of rows) console.log(JSON.stringify({ page, ...(row as object) }))
  } else if (page === 'upload') {
    await run.eval(`(location.hash = '#/c/${hub.demo.kimaki.id}', 1)`)
    await until('the message box', 20_000, () => run.eval<boolean>(`Boolean(document.querySelector('.chat .composer textarea'))`), 200)
    for (const [size, rate] of [[24, 2.2], [24, 2.2], [240, 8], [240, 8]] as const) {
      await sleep(4_000)
      const name = `file-${size}-${Math.round(performance.now())}.bin`, before = line.count().up
      line.slow(rate * 1024)
      await run.eval(`(() => {
        const input = document.querySelector('.chat .composer input[type=file][multiple]') ?? document.querySelector('.composer input[type=file]')
        const bytes = new Uint8Array(${size} * 1024); crypto.getRandomValues(bytes.subarray(0, 65536 < bytes.length ? 65536 : bytes.length))
        const all = new DataTransfer(); all.items.add(new File([bytes], '${name}', { type: 'application/octet-stream' })); input.files = all.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
        return 1
      })()`)
      await sleep(1_500)
      const began = performance.now()
      for (const socket of [...sockets()]) (socket as { terminate(): void }).terminate()
      await run.eval(`(() => { const box = document.querySelector('.chat .composer textarea'); box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true })); return 1 })()`)
      const files = () => hub.hub.twin.prisma.message.findMany({ where: { attachments: { contains: name } } })
      const there = await until('the file', 240_000, async () => (await files()).length > 0, 50).then(() => Math.round(performance.now() - began), () => 'not there')
      await sleep(3_000)
      line.slow(0)
      await sleep(6_000)
      console.log(JSON.stringify({ page, kB: size, kBs: rate, there, times: (await files()).length, kBUp: Math.round((line.count().up - before) / 1024) }))
    }
  } else if (page === 'stands' || page === 'tunnel' || page === 'works') {
    // He reads and changes something and sends a message as the hub stands still for ten seconds, or the line is gone for twelve.
    const rows: unknown[] = []
    await run.eval(`(location.hash = '#/c/${hub.demo.kimaki.id}', 1)`)
    await until('the message box', 20_000, () => run.eval<boolean>(`Boolean(document.querySelector('.chat .composer textarea'))`), 200)
    const kept = (content: string) => hub.hub.twin.prisma.message.count({ where: { content } })
    for (let i = 0; i < Number(times); i++) {
      await sleep(5_000)
      const old = sockets(), text = `change ${i}`, message = `message ${i}`
      let over = 0
      const back = page === 'works' ? sleep(1_000).then(() => line.stands(10_000)) : page === 'stands' ? line.stands(10_000) : (line.leaves(), sleep(12_000).then(() => line.comes()))
      void back.then(() => { over = performance.now() })
      await run.eval(`(window.said = {}, ((asks) => { for (const [what, init] of Object.entries(asks)) { const began = performance.now(); fetch('/client/channels/${hub.demo.kimaki.id}/messages?limit=5&n=' + began + (init.method && '${page}' === 'works' ? '&works' : ''), { cache: 'no-store', ...init }).then(async (r) => { const text = await r.text(); return r.ok ? r.status : r.status + ' ' + text }, (e) => e.name).then((status) => { window.said[what] = [status, Math.round(performance.now() - began)] }) } })({ read: {}, write: { method: 'POST', headers: ${asPage(hub.hub, hub.ownerId)}, body: JSON.stringify({ content: '${text}' }) } }), 1)`)
      await run.eval(`(() => {
        const box = document.querySelector('.chat .composer textarea')
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, '${message}')
        box.dispatchEvent(new Event('input', { bubbles: true }))
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }))
        return 1
      })()`)
      const began = performance.now()
      const sent = until('the message', 90_000, async () => (await kept(message)) > 0, 20).then(() => Math.round(performance.now() - over), () => 'not there')
      await back
      await until('the stream', 40_000, () => page !== 'tunnel' ? streams() > 0 : sockets().some((one) => !old.includes(one)))
      const stream = Math.round(performance.now() - began)
      await until('both answers', 70_000, () => run.eval<boolean>('Object.keys(window.said).length === 2'), 100).catch(() => {})
      const messageAfterLine = await sent
      // What was on its way is there by now, or never.
      await sleep(page === 'works' ? 12_000 : 2_000)
      rows.push({ stream, ...(await run.eval<object>('window.said')), kept: await kept(text), messageAfterLine, messages: await kept(message) })
      line.buries()
    }
    for (const row of rows) console.log(JSON.stringify({ page, ...(row as object) }))
  } else if (page === 'refused') {
    await hub.hub.store.revokeDevice('line back')
    line.goes()
    line.comes()
    const at: string[] = [], began = performance.now()
    for (let was = line.count().came; performance.now() - began < 40_000; await sleep(20)) {
      const { came } = line.count()
      if (came > was) at.push(`${((performance.now() - began) / 1000).toFixed(1)} s: ${came - was}`)
      was = came
    }
    console.log(`refused; new connections: ${at.join(', ')}`)
  } else if (page === 'start') {
    await run.eval(`(location.hash = '#/c/${hub.demo.kimaki.id}', 1)`)
    const box = `document.querySelector('.chat .composer textarea')`
    const rows: unknown[] = []
    for (let i = 0; i < Number(times); i++) {
      // Kept on this device, and shown at the next start.
      await until('the message box', 60_000, () => run.eval<boolean>(`Boolean(${box})`), 200)
      await sleep(7_000)
      await run.stop()
      await until('the app is gone', 20_000, () => streams() === 0)
      const silent = i % 2 === 1, message = `written before the hub was there ${i}`
      if (silent) line.leaves()
      else await line.shuts()
      run = await launchLinux({ app: app!, link: link.href, profile: run.profile, args: [] })
      const began = performance.now()
      await until('the kept chat', 60_000, () => run.eval<boolean>(`Boolean(${box})`).catch(() => false), 200)
      await run.eval(`(() => {
        const box = ${box}
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, '${message}')
        box.dispatchEvent(new Event('input', { bubbles: true }))
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }))
        return 1
      })()`)
      await sleep(Math.max(0, 9_000 + ((i * 1_370) % 9_000) - (performance.now() - began)))
      const off = Math.round(performance.now() - began)
      if (silent) line.comes()
      else await line.opens()
      const back = performance.now(), since = () => Math.round(performance.now() - back)
      const count = () => hub.hub.twin.prisma.message.count({ where: { content: message } })
      const sent = until('the message', 120_000, async () => (await count()) > 0, 20).then(since, () => 'not there')
      const events = await until('the stream', 120_000, () => streams() > 0, 5).then(since, () => 'not there')
      const written = await sent
      await sleep(8_000)
      rows.push({ hub: silent ? 'says nothing' : 'off', off, events, written, messages: await count() })
      console.log(JSON.stringify({ page, ...(rows.at(-1) as object) }))
      line.buries()
    }
  } else if (page === 'why') {
    const phase = async (what: string, ms: number) => {
      const from = await run.eval<number>('performance.now()')
      await sleep(ms)
      const heard = await run.eval<[number, string][]>(`window.heard.filter(([at]) => at >= ${from})`)
      const news = heard.filter(([, said], n) => said !== heard[n - 1]?.[1]).map(([at, said]) => `${((at - from) / 1000).toFixed(1)} s: ${said}`)
      console.log(JSON.stringify({ page, what, answers: heard.length, news }))
    }
    await run.eval(WATCHES)
    await phase('there', 3_000)
    await line.shuts()
    await phase('nothing listens', 8_000)
    const nobody = spawn('python3', ['-c', nobodyAt(ELSEWHERE, port, 25)], { stdio: ['ignore', 'pipe', 'inherit'] })
    await once(nobody.stdout, 'data')
    await phase('nobody says a word', 25_000)
    if (nobody.exitCode === null) await once(nobody, 'exit')
    await phase('nothing listens again', 6_000)
    await line.opens()
    const still = line.stands(12_000)
    await phase('it stands still', 11_000)
    await still
    await phase('there again', 8_000)
  } else if (page === 'dies') {
    const rows: number[][] = []
    for (let i = 0; i < Number(times); i++) {
      await sleep(5_000 + ((i * 1_370) % 9_000))
      line.dies()
      const [was, old, began] = [line.count().came, sockets(), performance.now()]
      await run.eval(`(window.chat = 0, (async (began) => { const r = await fetch('/client/channels/${hub.demo.kimaki.id}/messages?limit=20&n=' + began, { cache: 'no-store' }); await r.arrayBuffer(); window.chat = [performance.now() - began, r.status] })(performance.now()), 1)`)
      const noticed = await until('a new connection', 90_000, () => line.count().came > was)
      await until('the stream', 30_000, () => sockets().some((one) => !old.includes(one)))
      const back = performance.now() - began
      await until('the messages', 90_000, () => run.eval<boolean>('Boolean(window.chat)'), 50)
      const [ms, status] = await run.eval<[number, number]>('window.chat')
      if (status !== 200) console.log(`the messages: ${status}`)
      rows.push([noticed, back, ms].map(Math.round))
      line.buries()
    }
    const middle = [0, 1, 2].map((n) => rows.map((row) => row[n]!).sort((a, b) => a - b)[Math.floor(rows.length / 2)])
    console.log(JSON.stringify({ page, 'noticed, back, messages': rows, middle }))
  } else {
    const took: number[] = [], cost: string[] = [], most: number[] = []
    for (let i = 0; i < Number(times); i++) {
      await sleep(3_000)
      line.goes()
      await until('the stream is lost', 5_000, () => streams() === 0)
      await run.eval(`(window.down = performance.now(), 1)`)
      const [before, gone] = [line.count(), (Number(away) * 1000 || 4_000) + ((i * 1_370) % 9_000)]
      await sleep(gone)
      const spent = line.count()
      cost.push(`${spent.came - before.came} connections, ${spent.bytes - before.bytes} bytes in ${(gone / 1000).toFixed(1)} s`)
      line.comes()
      took.push(Math.round(await until('the stream', 40_000, () => streams() > 0, 2)))
      let two = 0
      for (let t = performance.now(); performance.now() - t < 2_000; await sleep(2)) if (streams() > 1) two += 2
      most.push(two)
      await run.eval(`(window.down = 0, 1)`)
    }
    const sorted = [...took].sort((a, b) => a - b)
    console.log(JSON.stringify({ page, seen, ms: took, middle: sorted[Math.floor(sorted.length / 2)], worst: sorted.at(-1), twoStreamsMs: most }))
    console.log(cost.join('\n'))
    console.log(`new connections for the page, and why: ${JSON.stringify(await run.eval('window.fresh'))}`)
    if (page === 'asks') console.log(`the page heard: ${JSON.stringify(await run.eval('window.told'))}`)
  }
} finally {
  await run.stop()
  line.stop()
  setup.stop()
  await hub.stop()
}
process.exit(0)
