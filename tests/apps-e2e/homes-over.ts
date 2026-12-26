// An alert leaves the desktop's list once what it is about is over, and none before (homes.ts --over, Linux). Both hubs carry
// the same chats, so what is read at one says nothing about the other's.
import assert from 'node:assert/strict'
import WebSocket from 'ws'
import { memberDevice, pairedDevice } from '../helpers.ts'
import { saysNumber } from './says-number.ts'
import type { Kit } from './homes.ts'

export async function over({ A, B, work, ownerUserId, on, until, state, list, seen, sleep, check, signedIn, stands, press }: Kit) {
  const me = `<@${ownerUserId}>`
  const invoke = (page: 'own' | 'further', cmd: string, args: object = {}) => on(page, `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}).then((v) => v ?? null)`)
  const phone = await pairedDevice(A.hub), hers = await pairedDevice(B.hub)
  const chat = async (name: string) => (await A.hub.twin.simulateChannelCreate({ guildId: A.hub.options.config.guildId, name, type: 0 })).id
  const read = (device: typeof phone, channel: string, message: string) => device.fetch('/client/read', { method: 'PUT', json: { read: { [channel]: message } } }).then((r) => assert.equal(r.status, 204))
  const shown = (text: string) => until(`"${text}" shown`, () => stands(text))
  const gone = (text: string) => until(`"${text}" gone`, () => !stands(text), 10)
  // The page looks again a second after each change.
  const stays = async (...texts: string[]) => { await sleep(4000); for (const text of texts) assert.ok(stands(text), `"${text}" was taken away`) }
  // A page that says it is out of sight, as one below another window: it goes on, and its hub alerts for every chat.
  const away = (page: 'own' | 'further') => on(page, `(Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }), document.dispatchEvent(new Event('visibilitychange')), 1)`)
  await on('own', `(location.hash = '#/c/${work}', 1)`)
  await sleep(2000)
  await away('own')
  await until('the hub to see him away', () => !A.hub.events.connections().some((c) => c.kind === 'app' && c.visible))

  const [one, two] = [await chat('one'), await chat('two')]
  await check('read on another device: that one goes, the later one of the chat and that of another chat stay', async () => {
    const first = await A.post(one, `${me} FIRST`)
    await A.post(two, `${me} ELSEWHERE`)
    await shown('FIRST'); await shown('ELSEWHERE')
    await sleep(3500)
    const later = await A.post(one, `${me} LATER`)
    await shown('LATER')
    await stays('FIRST', 'ELSEWHERE', 'LATER')
    await read(phone, one, first)
    await gone('FIRST')
    await stays('ELSEWHERE', 'LATER')
    await read(phone, one, later)
    await gone('LATER')
    await stays('ELSEWHERE')
  })

  await check('a question stands while its session waits, and goes when it does not, read or not', async () => {
    const thread = (await A.api('POST', `channels/${work}/threads`, { name: 'Pick a database', type: 11 })).id
    const ask = (await A.api('POST', `channels/${thread}/messages`, { content: 'POSTGRES OR SQLITE', components: [{ type: 1, components: [{ type: 2, style: 2, label: 'Postgres', custom_id: 'a' }] }] })).id
    await until('the session waits', () => A.hub.sessions.summaryOf(thread)?.state === 'waiting')
    await shown('POSTGRES OR SQLITE')
    await stays('POSTGRES OR SQLITE')
    await A.api('PATCH', `channels/${thread}/messages/${ask}`, { content: 'Postgres it is.', components: [] })
    await until('the session waits no more', () => A.hub.sessions.summaryOf(thread)?.state !== 'waiting')
    await gone('POSTGRES OR SQLITE')
  })

  await check('a reminder about a message he read long ago stands until it is done', async () => {
    const message = await A.post(two, 'The kiln is warm.')
    await read(phone, two, message)
    await gone('ELSEWHERE')
    const { id } = await phone.json('/client/schedules', { method: 'POST', json: { kind: 'reminder', channel_id: two, message_id: message, content: 'OPEN THE KILN', at: Date.now() + 3000 } })
    await shown('OPEN THE KILN')
    await stays('OPEN THE KILN')
    await phone.json(`/client/schedules/${id}`, { method: 'DELETE' })
    await gone('OPEN THE KILN')
  })

  await check('a call stands while it rings, then "Missed call" in its place until it is read', async () => {
    const sam = await memberDevice(A.hub, 'sam')
    const dm = (await sam.device.json('/client/dms', { method: 'POST', json: { recipient_id: ownerUserId } })).id
    const ring = new WebSocket(`ws://127.0.0.1:${A.hub.port}/client/voice?channel=${dm}`, { headers: { origin: sam.device.origin, cookie: sam.device.cookie!, 'tailscale-user-login': sam.device.tailscaleLogin } })
    await new Promise((resolve, reject) => { ring.once('open', resolve); ring.once('error', reject) })
    const calls = () => stands('call') && !stands('Missed call')
    await until('it calls', calls)
    const line = await until('its line', async () => (await phone.json(`/client/channels/${dm}/messages`)).messages.find((m: { type: number }) => m.type === 3)?.id as string)
    await read(phone, dm, line)
    await sleep(4000)
    assert.ok(calls(), 'it was taken away while it rang')
    ring.close()
    await until('the call to be over in the list', () => !calls(), 10)
  })

  await check('about a page and no chat: nothing he reads takes it away, and pressed it opens that page', async () => {
    await A.hub.notifications.tellOwner({ title: 'Sign in to Claude again', body: 'sam@example.com has ended', tag: 'login:a', url: '/#/x/usage' }, () => true)
    await shown('Sign in to Claude again')
    await read(phone, two, await A.post(two, 'Read at once.'))
    await stays('Sign in to Claude again')
    assert.ok(await press('Sign in to Claude again'), 'it leads nowhere')
    await until('its page', async () => (await on('own', 'location.hash')) === '#/x/usage')
    await on('own', `(location.hash = '#/c/${work}', 1)`)
  })

  await check('the window closed: with no page to judge it stays, and goes once the window is open again', async () => {
    const message = await A.post(one, `${me} WINDOW CLOSED`)
    await shown('WINDOW CLOSED')
    await on('own', `(setTimeout(() => window.__TAURI_INTERNALS__.invoke('window_control', { action: 'close' }), 50), 1)`)
    await until('the page to end', async () => !(await state('own').catch(() => null)))
    await read(phone, one, message)
    await stays('WINDOW CLOSED')
    await on('app', '0')
    await signedIn()
    await gone('WINDOW CLOSED')
  })

  await check("read at his own hub, the other hub's alert for the same chat stays; its number is what waits there, up and down", async () => {
    await invoke('own', 'hub_add', { link: await B.link('of B'), name: 'Bob' })
    await until('the further hub signed in', async () => (await state('further'))?.text.includes('work'), 60)
    await invoke('further', 'hub_show', { id: 'own' }).catch(() => null)
    await until('his own page in front', async () => (await seen('own')) === 'visible')
    const its = async () => (await list()).find((h) => !h.own)!.unread
    const before = await its()
    await on('own', `(location.hash = '#/c/${one}', 1)`)
    await sleep(1500)
    await away('own')
    const [atA, atB] = [await A.post(work, `${me} AT HIS OWN`), await B.post(work, `${me} AT THE OTHER`)]
    await shown('AT HIS OWN'); await shown('AT THE OTHER')
    await until('counted there', async () => (await its()) > before)
    await read(phone, work, atA)
    await gone('AT HIS OWN')
    await stays('AT THE OTHER')
    assert.equal(await its(), before + 1)
    await read(hers, work, atB)
    await gone('AT THE OTHER')
    await until('its number to fall', async () => (await its()) === before)
    // Its page let go: each alert counts one, and the page says the true number when it is there again.
    await on('rested', '')
    await until('its page to end', async () => !(await state('further')))
    await sleep(3500)
    const last = await B.post(work, `${me} WITH NO PAGE`)
    await shown('WITH NO PAGE')
    await until('counted', async () => (await its()) === before + 1)
    await read(hers, work, last)
    await stays('WITH NO PAGE')
    await invoke('own', 'hub_show', { id: (await list()).find((h) => !h.own)!.id })
    await gone('WITH NO PAGE')
    await until('its number to fall', async () => (await its()) === before)
  })

  await check('alerts turned off on this device: none is shown, and with no page there each counts all the same, also in a chat set to Nothing', async () => {
    const further = (await list()).find((h) => !h.own)!.id
    const muted = (await B.hub.twin.simulateChannelCreate({ guildId: B.hub.options.config.guildId, name: 'muted', type: 0 })).id
    await hers.json(`/client/notifications/${muted}`, { method: 'PUT', json: { level: 'nothing' } })
    await invoke('further', 'set_alerts', { on: false })
    await invoke('further', 'hub_show', { id: 'own' })
    await until('his own page in front', async () => (await seen('own')) === 'visible')
    await on('rested', '')
    await until('its page to end', async () => !(await state('further')))
    const its = async () => (await list()).find((h) => !h.own)!.unread
    const before = await its()
    await sleep(3500)
    await B.post(muted, `${me} IN THE MUTED CHAT`)
    await B.post(work, `${me} IN SILENCE`)
    await until('counted', async () => (await its()) > before)
    await sleep(3000)
    assert.equal(await its(), before + 2)
    assert.ok(!stands('IN SILENCE') && !stands('IN THE MUTED CHAT'), 'an alert was shown')
    await invoke('own', 'hub_show', { id: further })
    await until('its page', async () => (await state('further'))?.text.includes('work'))
    await invoke('further', 'set_alerts', { on: true })
  })

  await check('a hub that says its number: it stands while no page counts, no alert adds to it, and it ends with its line', async () => {
    const hub = saysNumber(B.hub)
    const further = (await list()).find((h) => !h.own)!.id, its = async () => (await list()).find((h) => !h.own)!.unread
    const drawn = async () => until('its page', async () => (await state('further'))?.text.includes('work'))
    try {
      await until('to hear that this app takes it', hub.asked, 30)
      await sleep(1500)
      const page = await its()
      hub.says(7); await sleep(1500)
      assert.equal(await its(), page, 'its page is there, and that counts')
      await invoke('further', 'hub_show', { id: 'own' })
      await until('his own page in front', async () => (await seen('own')) === 'visible')
      await on('rested', '')
      await until("the hub's number, its page gone", async () => (await its()) === 7)
      await sleep(3500)
      await B.post(work, `${me} IN THAT NUMBER`); await shown('IN THAT NUMBER'); await sleep(1000)
      assert.equal(await its(), 7, 'the alert was counted beside it')
      hub.says(3); await until('its next one', async () => (await its()) === 3)
      // Again on a line of its own, on which the hub says none, as an older one: the app counts.
      await hub.again(); await sleep(3500)
      await B.post(work, `${me} AT AN OLDER HUB`)
      await until('one more', async () => (await its()) === 4)
    } finally { hub.end() }
    await invoke('own', 'hub_show', { id: further }); await drawn()
  })
}
