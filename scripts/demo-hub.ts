// The throwaway hub the README's pictures and GIFs are taken from: invented people, machines,
// channels and sessions, served from a temporary folder that stop() deletes. Nothing here reads
// your own hub. scripts/demo-screenshots.ts takes stills of it; scripts/demo-gifs.ts films it.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  GatewayIntentBits,
  MessageFlags,
  StringSelectMenuBuilder,
  type TextChannel,
} from 'discord.js'
import { hubPaths, initHub, readSecret, saveConfig, snowflake } from '../src/config.ts'
import { ADMIN_GUILD_NAME, ADMIN_MACHINE, shieldPng } from '../src/admin.ts'
import { Hub } from '../src/hub.ts'
import { appPairLink } from '../src/private-listener.ts'
import { ownTmp } from '../tests/run-tmp.ts'

export const LOGIN = 'you@example.com'
export const FOOTER = (time: string, pct: number) => `-# *kimaki ⋅ main ⋅ ${time} ⋅ ${pct}% ⋅ claude-opus-5-5*`
const CALLOUT = (accent: number, text: string) => ({ type: 17, accent_color: accent, components: [{ type: 10, content: text }] })

export function findChromium() {
  if (process.env['PLAYWRIGHT_CHROMIUM']) return process.env['PLAYWRIGHT_CHROMIUM']
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])) : []
  for (const dir of dirs) {
    const bin = path.join(cache, dir, 'chrome-linux64/chrome')
    if (fs.existsSync(bin)) return bin
  }
  throw new Error('No Chromium found. Set PLAYWRIGHT_CHROMIUM.')
}

export async function machineBot(hub: Hub, name: string, guildId = hub.options.config.guildId) {
  const minted = await hub.store.addBot(name)
  if (guildId !== hub.options.config.guildId) await hub.store.setBotGuilds(name, [guildId])
  await hub.reload()
  const bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  return { bot, guild: await bot.guilds.fetch(guildId), credential: `${minted.clientId}:${minted.secret}` }
}

/** Starts the demo hub with its machines, channels, sessions, a friend and the Admin server. */
/** An id whose colour (own-colour.ts) is the fourth: he looks the same on every demo hub, and in every film of Help. */
const orange = (id: string) => { const at = BigInt(id) >> 22n; return String(((at - (at % 6n) + 3n) << 22n) | (BigInt(id) & 0x3fffffn)) }

export async function startDemoHub(webDir = path.resolve(import.meta.dirname, '../web/dist'), { apps = false } = {}) {
  // The demo hub never lists this machine's own services, nor reads its Kimaki.
  process.env['VOCORUM_SYSTEMCTL'] = 'false'
  process.env['VOCORUM_THEIR_KIMAKI'] = '/nonexistent'

  ownTmp()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-demo-'))
  const paths = hubPaths(root)
  // apps: a private listener on 127.0.0.1 too, so the native apps can pair (pairLink).
  const config = initHub(paths, { tailscaleLogin: LOGIN, ownerUserId: orange(snowflake()), ...(apps && { privateListener: { address: '127.0.0.1', port: 0, httpPort: 0, names: ['hub.home.arpa'], allowedCidrs: ['127.0.0.0/8'] } }) })
  const hub = new Hub({ paths, config, port: 0, webDir })
  await hub.start()
  const owner = config.ownerUserId
  const say = (channelId: string, content: string) => hub.twin.simulateUserMessage({ channelId, userId: owner, content })

  const desk = await machineBot(hub, 'workstation')
  const lap = await machineBot(hub, 'laptop')

  // Owner channels at the top.
  const general = (await desk.guild.channels.fetch()).find((c) => c?.type === ChannelType.GuildText) as TextChannel

  const deskCat = await desk.guild.channels.create({ name: 'workstation', type: ChannelType.GuildCategory })
  const vocorum = (await desk.guild.channels.create({ name: 'vocorum', type: ChannelType.GuildText, parent: deskCat.id, topic: '~/code/vocorum' })) as TextChannel
  const website = (await desk.guild.channels.create({ name: 'website', type: ChannelType.GuildText, parent: deskCat.id, topic: '~/code/website' })) as TextChannel
  const lapCat = await lap.guild.channels.create({ name: 'laptop', type: ChannelType.GuildCategory })
  const dotfiles = (await lap.guild.channels.create({ name: 'dotfiles', type: ChannelType.GuildText, parent: lapCat.id, topic: '~/dotfiles' })) as TextChannel
  const recipes = (await lap.guild.channels.create({ name: 'recipe-app', type: ChannelType.GuildText, parent: lapCat.id, topic: '~/code/recipe-app' })) as TextChannel

  // An archived session for history.
  const old = await vocorum.threads.create({ name: 'Fix flaky gateway test', autoArchiveDuration: 60 })
  await old.send(`Fixed. The test waited on a timer instead of the READY event.\n${FOOTER('4m 02s', 9)}`)
  await old.setArchived(true)

  // A finished session.
  const s1 = await say(vocorum.id, 'Add alt text to image attachments, like Discord does')
  const t1 = await vocorum.threads.create({ name: 'Alt text for attachments', startMessage: s1.id })
  await t1.send(
    [
      '## Done',
      'Images now carry **alt text** from the composer to the message and the lightbox.',
      '```ts',
      "const alt = attachment.description?.trim() || attachment.filename",
      '```',
      '- added `description` to the upload form',
      '- the lightbox shows it under the image',
      '- `pnpm test` passes (134 tests)',
      FOOTER('6m 41s', 18),
    ].join('\n'),
  )
  await t1.send({ flags: MessageFlags.IsComponentsV2, components: [CALLOUT(0x22c55e, 'Committed `4e1c9a2` on `main`. Not pushed.') as never] })
  await say(t1.id, 'Looks good. Push it and update the changelog.')
  await t1.send(`Pushed, and added a line under **Unreleased** in \`CHANGELOG.md\`.\n${FOOTER('38s', 19)}`)

  // A session waiting on you.
  const s2 = await say(website.id, 'Move the site off the old host, keep the URLs')
  const t2 = await website.threads.create({ name: 'Move site to static hosting', startMessage: s2.id })
  await t2.send(
    [
      'I built the site as static files and checked every old URL against the new build: **212 of 212** resolve.',
      '',
      'Two ways to keep the old blog links:',
      '1. **Redirects file** at the host. Simple, one file.',
      '2. **Copy pages** to the old paths. No host config, but duplicate pages.',
      FOOTER('3m 15s', 22),
    ].join('\n'),
  )
  const question = await t2.send({
    content: '**Question:** How should old blog links keep working?',
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId('links').setPlaceholder('Pick one').addOptions({ label: 'Redirects file', value: 'redirects', description: 'Recommended' }, { label: 'Copy pages', value: 'copy' }),
      ),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('go').setLabel('Use redirects').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('other').setLabel('Other…').setStyle(ButtonStyle.Secondary),
      ),
    ] as never,
  })

  // The laptop's channels.
  const s3 = await say(dotfiles.id, 'Why is my shell slow to start?')
  const t3 = await dotfiles.threads.create({ name: 'Slow shell startup', startMessage: s3.id })
  await t3.send(`Most of the 1.4 s goes to loading the version manager on every start. I made it load on first use: startup is now **0.18 s**.\n${FOOTER('2m 50s', 11)}`)
  await t3.send({ flags: MessageFlags.IsComponentsV2, components: [CALLOUT(0xf59e0b, 'One plugin still prints a warning on start. I left it alone: it comes from the plugin, not your config.') as never] })
  await say(t3.id, 'Can you silence that warning anyway?')
  await t3.send(`Done. It now loads with \`--quiet\`, so the start is clean.\n${FOOTER('41s', 12)}`)
  await recipes.send(`Nightly tests passed 96 tests, 41 s.`)

  await say(general.id, 'Morning. Anything blocked overnight?')
  await general.send({ content: 'Morning. One thing needs you: the site move is waiting on how to handle old blog links. Everything else finished.' })
  await website.send('Preview build ready: 212 pages, 0 broken links')

  await desk.guild.commands.set([
    { name: 'model', description: 'Change the model for this session', options: [{ name: 'model', description: 'Model', type: 3, required: true, autocomplete: true }] },
    { name: 'new-session', description: 'Start a new session', options: [{ name: 'prompt', description: 'Prompt', type: 3, required: true }] },
    { name: 'abort', description: 'Stop the current run' },
  ])

  const token = readSecret(paths.adminToken)
  const admin = async (method: string, route: string, body?: unknown) => {
    const res = await fetch(`${hub.localUrl}${route}`, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined && { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    return (await res.json()) as any
  }

  // A friend on the hub, and a direct message with them.
  const alex = (await admin('POST', '/admin/people', { username: 'alex', guilds: [config.guildId] })).user as { id: string }
  await hub.twin.simulateUserUpdate({ userId: alex.id, globalName: 'Alex' })

  // Reminders and a scheduled message.
  const hour = 3600_000

  // The Admin server: only you and your admin agent.
  const adminGuild = (await hub.store.addGuild(ADMIN_GUILD_NAME)).id
  saveConfig(paths, { ...config, adminGuildId: adminGuild, adminBotReady: true })
  await hub.reload()
  await fetch(`${hub.localUrl}/admin/mirror/guilds/${adminGuild}/icon`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' }, body: new Uint8Array(shieldPng()) })
  const adminBot = await machineBot(hub, ADMIN_MACHINE, adminGuild)
  const adminChannel = (await adminBot.guild.channels.create({ name: 'admin', type: ChannelType.GuildText })) as TextChannel
  await say(adminChannel.id, 'Let Robin into the server to review the docs, and sign out the old laptop. It was stolen.')
  const robin = await admin('POST', '/admin/requests', { method: 'POST', route: `/client/guilds/${config.guildId}/invites`, body: { username: 'robin' }, reason: 'Robin reviews the docs before the release', origin: 'admin' })
  await adminChannel.send(`I asked to invite robin. Approve it here: https://hub.example/#/requests/${robin.id}`)
  await adminChannel.send('The old laptop was last seen 3 days ago. Revoking it signs it out at once.')
  await adminChannel.send({
    content: '⚠️ **Permission Required**\n**Type:** `bash`\n**Pattern:** `vocorum devices revoke old-laptop`',
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('permission_once:demo').setLabel('Accept').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('permission_always:demo').setLabel('Accept Always').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('permission_reject:demo').setLabel('Deny').setStyle(ButtonStyle.Secondary),
      ),
    ] as never,
  })

  const stop = async () => {
    await desk.bot.destroy()
    await lap.bot.destroy()
    await adminBot.bot.destroy()
    await hub.stop()
    fs.rmSync(root, { recursive: true, force: true })
  }
  /** A link that pairs a native app as `device` (needs apps: true). */
  const pairLink = async (device: string) => {
    const listener = hub.privateListener
    const link = listener && appPairLink({ ...config.privateListener!, port: listener.port, httpPort: listener.httpPort }, listener.files.caCert, await hub.store.createPairing(device))
    if (!link) throw new Error('the demo hub has no enrolment port: start it with apps: true')
    return link
  }
  return { hub, paths, config, owner, say, pairLink, admin, desk, lap, adminBot, general, vocorum, website, dotfiles, recipes, t1, t2, t3, question, alex, adminChannel, hour, stop }
}
