// The message box's inset, measured in the page: from the centre of the first and of the last button
// on the box's top row to the box's edges, left, right, and for each, top and bottom. One expression
// (a string), so Chromium tests and the Mac's web view (tests/apps-e2e/mac-webkit.ts) run the same,
// on the same scene: a hub with an ordinary channel and a busy agent's thread (its ways in the box).

import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { startTestHub, waitFor } from './helpers.ts'
import { Hub } from '../src/hub.ts'

export type Insets = { left: number; right: number; firstTop: number; lastTop: number; firstBottom: number; lastBottom: number; last: string | null }

export const COMPOSER_INSETS = `(() => {
  const phone = innerWidth < 768
  const box = document.querySelector(phone ? '.composer-box' : '.footer').getBoundingClientRect()
  const rule = phone ? 0 : 1
  const shown = [...document.querySelectorAll('.composer button')].filter((b) => b.offsetParent && b.closest('.composer') && !b.closest('.spoken-ways') && b.getBoundingClientRect().width >= 24)
  const rects = shown.map((b) => b.getBoundingClientRect())
  const first = rects.reduce((a, b) => (b.left < a.left ? b : a)), last = rects.reduce((a, b) => (b.right > a.right ? b : a))
  const mid = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
  const r = (n) => Math.round(n)
  const a = mid(first), b = mid(last)
  return {
    left: r(a.x - box.left - rule), right: r(box.right - rule - b.x),
    firstTop: r(a.y - box.top - rule), lastTop: r(b.y - box.top - rule),
    firstBottom: r(box.bottom - rule - a.y), lastBottom: r(box.bottom - rule - b.y),
    last: shown[rects.indexOf(last)].getAttribute('aria-label'),
  }
})()`

export const even = (g: Insets) => [g.left, g.right, g.firstTop, g.lastTop, g.firstBottom, g.lastBottom]

// `open`: this computer's own browsers are signed in with no pairing (localhost only), for a web view
// that cannot be handed a cookie or a header.
export async function composerScene(webDir: string, { open = false } = {}) {
  const machine = 'fixture-runner'
  const t = await startTestHub()
  await t.hub.stop()
  const empty = path.join(t.paths.root, 'no-kimaki')
  fs.mkdirSync(empty)
  process.env['VOCORUM_KIMAKI_DIRS'] = empty
  process.env['VOCORUM_SYSTEMCTL'] = '/bin/false'
  const hub = new Hub({ paths: t.paths, config: { ...t.config, ...(open && { localAccess: 'open' as const }) }, port: 0, webDir })
  await hub.start()
  const minted = await hub.store.addBot(machine)
  const token = `${minted.clientId}:${minted.secret}`
  await hub.reload()
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${hub.localUrl}/api` } })
  const up = once(client, 'clientReady')
  await client.login(token)
  await up
  const bot = client as Client<true>
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })
  const project = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
  const busy = await project.threads.create({ name: 'Speed up cold start' })
  await busy.send('Looking at the start timeline.')
  await waitFor(() => hub.sessions.summaryOf(busy.id)?.machine === machine)
  const hello = await fetch(`${hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ features: ['delivery'] }) })
  if (hello.status !== 200) throw new Error(`the bot's hello got ${hello.status}`)
  await busy.send('-# ┣ read src/startup.ts')
  await waitFor(() => hub.sessions.summaryOf(busy.id)?.sendChoice === true && hub.sessions.summaryOf(busy.id)?.state === 'busy')
  return {
    hub,
    plain: project.id,
    busy: busy.id,
    /** The agent posts in its thread. */
    say: (words: string) => busy.send(words),
    async stop() {
      await bot.destroy()
      await hub.stop()
      fs.rmSync(t.paths.root, { recursive: true, force: true })
    },
  }
}
