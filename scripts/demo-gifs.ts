// Short looping GIFs of the desktop app for the README and docs, filmed on the throwaway demo hub
// (scripts/demo-hub.ts): invented people, machines and sessions only. Each journey drives the app's
// window as a person would (scripts/app-window.ts) and scripts/gif-kit.ts films it.
//   VOCORUM_APP=<Vocorum AppImage> node --import tsx scripts/demo-gifs.ts [outDir]
// GIF_ONLY=hover-card,model-menu films some of them. Needs what the Linux app tests need
// (tests/apps-e2e/linux.ts: tauri-driver, WebKitWebDriver, a display) and ffmpeg.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type TextChannel } from 'discord.js'
import { AppWindow } from './app-window.ts'
import { FOOTER, startDemoHub } from './demo-hub.ts'
import { film, glide, press, showPointer, type } from './gif-kit.ts'

const out = path.resolve(process.argv[2] ?? 'docs/images')
const only = process.env['GIF_ONLY']?.split(',')
const want = (name: string) => !only || only.includes(name)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const app = process.env['VOCORUM_APP']
if (!app) throw new Error('Set VOCORUM_APP to the Vocorum AppImage to film')
const demo = await startDemoHub(process.env['DEMO_WEB'] ? path.resolve(process.env['DEMO_WEB']) : undefined, { apps: true })
const { hub, desk, lap, vocorum, recipes, website } = demo
const origin = `http://localhost:${hub.port}`
const using = (model: string, level?: string) => `-# *using ${model}${level ? ` ${level}` : ''} ⋅ build*`
const step = (tool: string, what: string) => `-# ┣ ${tool} _${what}_`

// Kimaki's /model on the workstation: models by provider (one of them a model on a local GPU), each with its
// thinking levels, answered as its autocomplete answers them.
const MODELS = [
  { value: 'anthropic/claude-opus-5-5', name: 'Anthropic · Claude Opus 5.5', label: 'Claude Opus 5.5', levels: ['low', 'medium', 'high', 'max'] },
  { value: 'anthropic/claude-fable-5-2', name: 'Anthropic · Claude Fable 5.2', label: 'Claude Fable 5.2', levels: ['low', 'medium', 'high', 'max'] },
  { value: 'anthropic/claude-sonnet-5-5', name: 'Anthropic · Claude Sonnet 5.5', label: 'Claude Sonnet 5.5', levels: ['low', 'medium', 'high'] },
  { value: 'openai/gpt-6.2-astra', name: 'OpenAI · GPT-6.2 Astra', label: 'GPT-6.2 Astra', levels: ['low', 'medium', 'high'] },
  { value: 'studio-gpu/qwen-4-32b', name: 'Studio GPU · Qwen 4 32B', label: 'Qwen 4 32B', levels: [] },
]
/** The model each session runs on now, as Kimaki keeps it. */
const current = new Map<string, string>()
await desk.guild.commands.set([
  {
    name: 'model',
    description: 'Set the model for this session, channel or all channels',
    options: [
      { name: 'model', description: 'Model', type: 3, autocomplete: true },
      { name: 'variant', description: 'Thinking level, or none', type: 3, autocomplete: true },
      { name: 'scope', description: 'Where it applies', type: 3, choices: [{ name: 'This session', value: 'session' }, { name: 'This channel', value: 'channel' }, { name: 'All channels', value: 'global' }] },
    ],
  },
  { name: 'new-session', description: 'Start a new session', options: [{ name: 'prompt', description: 'Prompt', type: 3, required: true }] },
  { name: 'resume', description: 'Resume a past session', options: [{ name: 'session', description: 'Session', type: 3, required: true, autocomplete: true }] },
  { name: 'queue', description: 'Send after the current run', options: [{ name: 'message', description: 'Message', type: 3, required: true }] },
  { name: 'abort', description: 'Stop the current run' },
  { name: 'share', description: 'Share this session as a page' },
])
desk.bot.on('interactionCreate', async (i) => {
  if (i.isAutocomplete() && i.commandName === 'model') {
    const focused = i.options.getFocused(true)
    const typed = String(focused.value).toLowerCase()
    if (focused.name === 'model') return void (await i.respond(MODELS.filter((m) => m.name.toLowerCase().includes(typed) || m.value.includes(typed)).map((m) => ({ name: m.name, value: m.value }))).catch(() => {}))
    const model = MODELS.find((m) => m.value === (i.options.getString('model') ?? current.get(i.channelId)))
    return void (await i.respond(model ? [{ name: 'None (default)', value: 'none' }, ...model.levels.map((l) => ({ name: l, value: l }))] : []).catch(() => {}))
  }
  if (i.isAutocomplete() && i.commandName === 'resume') {
    return void (await i.respond(['Alt text for attachments', 'Fix flaky gateway test', 'Speed up the test suite'].map((n) => ({ name: n, value: n }))).catch(() => {}))
  }
  if (i.isChatInputCommand() && i.commandName === 'model') {
    // Reasoning alone keeps the session's model.
    const model = MODELS.find((m) => m.value === (i.options.getString('model') ?? current.get(i.channelId))) ?? MODELS[0]!
    const variant = i.options.getString('variant')
    const effort = variant && variant !== 'none' ? variant : null
    current.set(i.channelId, model.value)
    await i.reply({ content: `Model set for this session:\n**${model.name.split(' · ')[0]}** / **${model.label}**${effort ? ` (${effort})` : ''}\nApplies from the next step.` })
    await (i.channel as TextChannel | null)?.send(`-# Switched model to ${model.label}${effort ? ` (${effort})` : ''}`).catch(() => {})
  }
})

// Sessions at work, so the list, the hover card and the Agents panel have something live.
async function session(channel: TextChannel, prompt: string, name: string) {
  const start = await demo.say(channel.id, prompt)
  return channel.threads.create({ name, startMessage: start.id })
}
const tests = await session(vocorum, 'The test suite takes four minutes. Make it faster without dropping tests', 'Speed up the test suite')
await tests.send(using('anthropic/claude-opus-5-5', 'high'))
await tests.send('I will time each suite first, then split the slow ones across workers.')
await tests.send(step('shell', 'Time each test suite on its own'))
current.set(tests.id, 'anthropic/claude-opus-5-5')
const docs = await session(website, 'Check every page for broken links and fix them', 'Fix broken links')
await docs.send(using('openai/gpt-6.2-astra', 'medium'))
await docs.send(step('read', 'content/guides/install.md'))
const icons = await session(vocorum, 'Draw the new app icons at every size', 'App icons at every size')
await icons.send(using('anthropic/claude-sonnet-5-5'))
await icons.send(`The icons are drawn. Which corner radius should the tray icon use?\n${FOOTER('2m 40s', 12)}`)

// Each machine reports what it is using, as Kimaki does while its Machines panel is watched.
const machines = [
  { bot: desk, cpu: () => [38, 61, 22, 47, 55, 30, 72, 41].map((c) => Math.min(100, c + Math.round(Math.random() * 14))), mem: { used: 21.4e9, total: 64e9 }, disk: { used: 612e9, total: 2e12 } },
  { bot: lap, cpu: () => [12, 18, 9, 15].map((c) => c + Math.round(Math.random() * 8)), mem: { used: 9.1e9, total: 32e9 }, disk: { used: 301e9, total: 1e12 } },
]
const stats = setInterval(() => {
  for (const m of machines) void fetch(`${origin}/hub/machines/stats`, { method: 'PUT', headers: { authorization: `Bot ${m.bot.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ cpu: m.cpu(), mem: m.mem, disk: m.disk }) }).catch(() => {})
}, 1000)

async function device(name: string) {
  const page = await AppWindow.open(app!, await demo.pairLink(name))
  await page.present({ theme: process.env['GIF_THEME'] ?? 'dark' })
  await showPointer(page)
  return page
}
const open = async (page: AppWindow, channel: { id: string }, text?: string) => {
  await page.goto(`#/c/${channel.id}`)
  if (text) await page.getByText(text).first().waitFor()
  await page.waitForTimeout(700)
}
const row = (page: AppWindow, name: string) => page.locator('.sidebar .channel[data-thread-row][data-nav]', { hasText: name }).first()
// The whole window, its own title bar and all, as the app shows it.
const WIDTH = 880
const gif = (name: string) => path.join(out, `${name}.gif`)
const sizes: Record<string, number> = {}

const desktop = await device('Desktop')

// 0. The flow at the top of the README: ask the laptop's agent, it works, asks with two buttons, one click, it finishes.
if (want('flow')) {
  const toggle = await session(recipes, 'Add a dark mode toggle to the settings page', 'Dark mode toggle')
  await toggle.send(`Starting. I will look at how the settings page picks its colours.\n${FOOTER('9s', 6)}`)
  lap.bot.on('messageCreate', async (m) => {
    if (m.author.bot || m.channelId !== toggle.id) return
    await toggle.sendTyping()
    await wait(2500)
    await toggle.send({
      content: ['The settings page reads the theme in one place, so a toggle is small. One choice first:', FOOTER('1m 12s', 8)].join('\n'),
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId('dark_system').setLabel('Follow the system').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId('dark_always').setLabel('Always dark').setStyle(ButtonStyle.Secondary),
        ),
      ] as never,
    })
  })
  lap.bot.on('interactionCreate', async (i) => {
    if (!i.isButton() || !i.customId.startsWith('dark_')) return
    await i.deferUpdate().catch(() => {})
    await toggle.sendTyping()
    await wait(2000)
    await toggle.send(['Done. The toggle follows the system by default and remembers a choice.', '- `ThemeToggle.tsx` added to Settings', '- `pnpm test` passes (96 tests)', FOOTER('2m 03s', 10)].join('\n'))
  })
  await open(desktop, toggle, 'Starting. I will look')
  await desktop.mouse.move(900, 200)
  sizes['flow'] = await film(desktop, { out: gif('flow'), width: 1100 }, async () => {
    await desktop.waitForTimeout(500)
    await press(desktop, desktop.getByPlaceholder(/^Message /), { ms: 700 })
    await type(desktop, 'Make it follow the system unless I pick one', { each: 45 })
    await desktop.waitForTimeout(300)
    await desktop.keyboard.press('Enter')
    const go = desktop.getByRole('button', { name: 'Follow the system' })
    await go.waitFor()
    await desktop.waitForTimeout(900)
    await press(desktop, go, { ms: 700 })
    await desktop.getByText('remembers a choice').waitFor()
    await glide(desktop, { x: 900, y: 200 }, { ms: 600 })
    await desktop.waitForTimeout(1800)
  })
}

// 1. The hover card: a session's live state, its current step and its model, as it works.
if (want('hover-card')) {
  await open(desktop, demo.t1, 'Pushed, and added')
  await desktop.mouse.move(700, 500)
  const target = row(desktop, 'Speed up the test suite')
  sizes['hover-card'] = await film(desktop, { out: gif('hover-card'), width: WIDTH }, async () => {
    await desktop.waitForTimeout(400)
    await glide(desktop, target, { ms: 700 })
    await desktop.locator('.thread-peek').waitFor()
    await desktop.waitForTimeout(1300)
    for (const [tool, what] of [['read', 'tests/setup.ts'], ['edit', 'Split the four slow suites across workers'], ['shell', 'pnpm test: 134 passed in 58 s']] as const) {
      await tests.send(step(tool, what))
      await desktop.waitForTimeout(1400)
    }
    await desktop.waitForTimeout(600)
  })
  await desktop.mouse.move(900, 600)
}

// 2. A session's model and reasoning, switched from its own menu.
if (want('model-menu')) {
  await open(desktop, vocorum, 'Draw the new app icons')
  await desktop.mouse.move(700, 500)
  const target = row(desktop, 'Speed up the test suite')
  await desktop.waitForTimeout(700)
  const item = (name: string | RegExp) => desktop.getByRole('menuitem', { name, exact: typeof name === 'string' })
  // It works all through: a run that ends under the open menu has the pick refused.
  await tests.sendTyping()
  const working = setInterval(() => void tests.sendTyping(), 4000)
  sizes['model-menu'] = await film(desktop, { out: gif('model-menu'), width: WIDTH }, async () => {
    await desktop.waitForTimeout(300)
    await press(desktop, target, { button: 'right', ms: 600 })
    await item(/^Model/).waitFor()
    await desktop.waitForTimeout(250)
    await glide(desktop, item(/^Model/))
    await desktop.waitForTimeout(300)
    // Across, then down the providers: the local GPU is one of them.
    const anthropic = (await item('Anthropic').boundingBox())!, gpu = (await item('Studio GPU').boundingBox())!
    const fly = desktop.locator('.sheet-fly')
    await glide(desktop, { x: anthropic.x + 40, y: anthropic.y + anthropic.height / 2 })
    await fly.getByRole('menuitemradio', { name: 'Claude Fable 5.2' }).waitFor()
    await desktop.waitForTimeout(500)
    await glide(desktop, { x: gpu.x + 40, y: gpu.y + gpu.height / 2 }, { ms: 300 })
    await fly.getByRole('menuitemradio', { name: 'Qwen 4 32B' }).waitFor()
    await desktop.waitForTimeout(800)
    await glide(desktop, { x: anthropic.x + 40, y: anthropic.y + anthropic.height / 2 }, { ms: 220 })
    const fable = fly.getByRole('menuitemradio', { name: 'Claude Fable 5.2' })
    await fable.waitFor()
    await desktop.waitForTimeout(400)
    // Straight across into the models first, as a hand does: a slant would pass over the next provider.
    await glide(desktop, { x: (await fable.boundingBox())!.x + 40, y: anthropic.y + anthropic.height / 2 }, { ms: 350 })
    await press(desktop, fable)
    await desktop.waitForTimeout(600)
    await press(desktop, target, { button: 'right' })
    await item(/^Reasoning/).waitFor()
    await glide(desktop, item(/^Reasoning/))
    const max = desktop.getByRole('menuitemradio', { name: /^Max/ }), from = (await item(/^Reasoning/).boundingBox())!
    await max.waitFor()
    await desktop.waitForTimeout(400)
    await glide(desktop, { x: (await max.boundingBox())!.x + 40, y: from.y + from.height / 2 }, { ms: 300 })
    await press(desktop, max)
    await desktop.getByText('Max reasoning from the next step').waitFor()
    await desktop.waitForTimeout(400)
    // The session's card says what it runs on now.
    await glide(desktop, { x: 520, y: 470 })
    await desktop.waitForTimeout(300)
    await glide(desktop, target, { ms: 500 })
    await desktop.locator('.thread-peek', { hasText: 'Claude Fable 5.2' }).waitFor()
    await desktop.waitForTimeout(1800)
  })
  clearInterval(working)
  await desktop.mouse.move(900, 600)
}

// 3. A live job card: a long job reports its progress into the session, in place.
if (want('job-card')) {
  const job = await session(recipes, 'Download the photo set and make thumbnails', 'Thumbnails for the photo set')
  await job.send(using('anthropic/claude-opus-5-5', 'medium'))
  await job.send('Downloading the 480 photos, then making three sizes of each.')
  const bar = await job.send('**Photo set** · 0 of 480 photos · 0%')
  const put = (body: object) => fetch(`${origin}/hub/jobs/${job.id}/photos`, { method: 'PUT', headers: { authorization: `Bot ${lap.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  await put({ label: 'Photo set', value: 0, max: 480, unit: 'photos', detail: 'downloading', message_id: bar.id, state: 'running' })
  await open(desktop, job, 'Downloading the 480 photos')
  await desktop.mouse.move(1100, 700)
  sizes['job-card'] = await film(desktop, { out: gif('job-card'), width: WIDTH }, async () => {
    await desktop.waitForTimeout(700)
    for (let n = 20; n <= 480; n += 20) {
      await put({ value: n, detail: n < 240 ? 'downloading' : 'making thumbnails' })
      await desktop.waitForTimeout(220)
    }
    await put({ state: 'done', detail: '1,440 thumbnails' })
    await desktop.waitForTimeout(700)
    await job.send(`Done. All 480 photos have small, medium and large thumbnails in \`public/photos\`.\n${FOOTER('3m 02s', 14)}`)
    await desktop.waitForTimeout(1500)
  })
}

// 4. Slash commands: the machine's own commands, with choices it answers live.
if (want('slash-commands')) {
  await open(desktop, docs, 'content/guides/install.md')
  const box = desktop.getByPlaceholder(/^Message /)
  await desktop.mouse.move(1100, 300)
  sizes['slash-commands'] = await film(desktop, { out: gif('slash-commands'), width: WIDTH }, async () => {
    await press(desktop, box, { ms: 500 })
    await desktop.waitForTimeout(300)
    await type(desktop, '/', { each: 300 })
    await desktop.locator('.slash-item').first().waitFor()
    await desktop.waitForTimeout(1000)
    await type(desktop, 'mo', { each: 170 })
    await desktop.waitForTimeout(800)
    await desktop.keyboard.press('Enter')
    await desktop.locator('.slash-head').waitFor()
    await desktop.waitForTimeout(700)
    await press(desktop, desktop.locator('.slash-pills').getByText('model', { exact: true }))
    await desktop.waitForTimeout(500)
    await type(desktop, 'fab', { each: 170 })
    await desktop.getByText('Claude Fable 5.2').first().waitFor()
    await desktop.waitForTimeout(1200)
    await desktop.keyboard.press('Enter')
    await desktop.waitForTimeout(600)
    await desktop.keyboard.press('Enter')
    await desktop.getByText('Switched model to Claude Fable 5.2').waitFor()
    await desktop.waitForTimeout(1800)
  })
}

// 5. A page beside the session: what an agent published to its Workspace, opened from the thread.
if (want('workspace')) {
  const work = await session(website, 'Make me a dashboard of this week’s deploys', 'Deploy dashboard')
  await work.send(using('anthropic/claude-opus-5-5', 'high'))
  await work.send('Building the deploy dashboard.')
  for (let i = 0; i < 50 && !hub.sessions.summaryOf(work.id)?.machine; i++) await wait(100)
  const html = fs.readFileSync(path.resolve(import.meta.dirname, '../web/workspace-kit/sample.html'), 'utf8').replaceAll('/kit/v1/', '/kit/v3/')
  const res = await fetch(`${origin}/hub/workspace/${work.id}/items/deploys`, { method: 'PUT', headers: { authorization: `Bot ${desk.credential}`, 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': encodeURIComponent('Deploys this week') }, body: html })
  if (!res.ok) throw new Error(`Workspace: ${res.status} ${await res.text()}`)
  await work.send(`The dashboard is in the Workspace: 23 deploys, 2 rolled back.\n${FOOTER('2m 05s', 7)}`)
  await hub.sessions.recompute(work.id)
  await open(desktop, work, 'The dashboard is in the Workspace')
  await desktop.mouse.move(700, 400)
  sizes['workspace'] = await film(desktop, { out: gif('workspace'), width: WIDTH }, async () => {
    await desktop.waitForTimeout(500)
    await press(desktop, desktop.locator('.app > .chat .chat-header').getByRole('button', { name: /^Workspace/ }), { ms: 800 })
    await desktop.locator('.wsp-frame').waitFor()
    await desktop.waitForTimeout(1200)
    await glide(desktop, { x: 1100, y: 560 }, { ms: 700 })
    await desktop.waitForTimeout(2200)
  })
  await desktop.keyboard.press('Escape')
}

// 6. Agents and Machines: every session that works or waits, and what each machine is doing.
if (want('agents-machines')) {
  await tests.send(step('shell', 'pnpm test --shard 2/4'))
  await docs.send(step('read', 'content/blog/2024/moving-house.md'))
  await open(desktop, vocorum, 'Draw the new app icons')
  await desktop.mouse.move(700, 500)
  sizes['agents-machines'] = await film(desktop, { out: gif('agents-machines'), width: WIDTH }, async () => {
    await desktop.waitForTimeout(400)
    await press(desktop, desktop.getByRole('button', { name: /^Agents/ }).first(), { ms: 700 })
    const agents = desktop.locator('.agents-panel')
    await agents.waitFor()
    await press(desktop, agents.getByRole('tab', { name: /^Running/ }))
    await desktop.waitForTimeout(900)
    await docs.send(step('edit', 'Point 14 old links at their new pages'))
    await desktop.waitForTimeout(900)
    await tests.send(step('shell', 'pnpm test: 134 passed in 58 s'))
    await desktop.waitForTimeout(1200)
    await press(desktop, agents.getByRole('tab', { name: /^Waiting/ }))
    // The panel is shorter now: the pointer goes with it rather than resting on the list behind.
    await glide(desktop, agents.getByText('Open to answer'), { ms: 400 })
    await desktop.waitForTimeout(1200)
    await press(desktop, desktop.getByRole('button', { name: /^Machines/ }).first())
    await desktop.locator('.machines-panel').waitFor()
    await desktop.waitForTimeout(2600)
  })
  await desktop.keyboard.press('Escape')
}

// 7. A Briefing: every decision an agent needs, on one page beside the session, answered in place and sent once.
if (want('briefing')) {
  const release = await session(website, 'Get the new site ready to go live', 'New site, ready to go live')
  await release.send(using('anthropic/claude-opus-5-5', 'high'))
  await release.send('Gathering where things stand and what I need from you.')
  for (let i = 0; i < 50 && !hub.sessions.summaryOf(release.id)?.machine; i++) await wait(100)
  const res = await fetch(`${origin}/hub/workspace/${release.id}/items/go-live`, { method: 'PUT', headers: { authorization: `Bot ${desk.credential}`, 'content-type': 'application/json', 'x-ws-kind': 'briefing' }, body: JSON.stringify({
    title: 'New site: ready to go live', subtitle: 'Two decisions, then I publish it.',
    sections: [
      { title: 'Needs you', items: [
        { id: 'when', title: '1. When should it go live?', text: ['Every old link is checked: 212 of 212 work.'], choices: [{ label: 'Tonight, 22:00', primary: true }, { label: 'Monday morning' }] },
        { id: 'old', title: '2. What happens to the old site?', text: ['It costs a little each month and is the way back.'], choices: [{ label: 'Keep it for a month', primary: true }, { label: 'Take it down' }] },
      ] },
      { title: 'Done', items: [{ id: 'speed', title: 'Pages open in 0.4 s', badge: 'was 1.9 s', tone: 'ok' }] },
    ],
    stats: [{ value: '212', label: 'links checked' }, { value: '0.4 s', label: 'to open a page' }],
  }) })
  if (!res.ok) throw new Error(`Briefing: ${res.status} ${await res.text()}`)
  await release.send(`Built and checked. Two decisions are left,\nboth in the Briefing.\n${FOOTER('6m 20s', 18)}`)
  await hub.sessions.recompute(release.id)
  // The one Send comes to the agent as a click on its own item, which it takes.
  desk.bot.on('interactionCreate', async (i) => {
    if (!i.isButton() || !i.customId.startsWith('ws:go-live:')) return
    await i.deferUpdate().catch(() => {})
    await release.sendTyping()
    await wait(1600)
    await release.send(`Got both. Live tonight at 22:00.\nThe old site stays for a month.\n${FOOTER('8s', 19)}`)
  })
  await open(desktop, release, 'Two decisions are left')
  await desktop.mouse.move(700, 400)
  const page = '.wsp-frame'
  sizes['briefing'] = await film(desktop, { out: gif('briefing'), width: WIDTH }, async () => {
    await desktop.waitForTimeout(500)
    await press(desktop, desktop.locator('.app > .chat .chat-header').getByRole('button', { name: /^Workspace/ }), { ms: 800 })
    await desktop.locator(page).waitFor()
    const tonight = await desktop.inFrame(page, '.vk-brief-choice', 'Tonight, 22:00')
    await desktop.waitForTimeout(1500)
    await press(desktop, tonight, { ms: 700, framed: true })
    await desktop.waitForTimeout(900)
    await press(desktop, await desktop.inFrame(page, '.vk-brief-choice', 'Keep it for a month'), { ms: 600, framed: true })
    await desktop.waitForTimeout(900)
    await press(desktop, await desktop.inFrame(page, '.vk-brief-send'), { ms: 700, framed: true })
    await desktop.getByText('Live tonight at 22:00').first().waitFor()
    await desktop.waitForTimeout(2200)
  })
  await desktop.keyboard.press('Escape')
}

// 8. Talking to an agent: the app records what its microphone hears. SAY is a spoken sound file (with its words in SAY_WORDS),
// played into a sound server of its own (PULSE_SERVER) whose only microphone hears it; without one this clip is not filmed.
const say = process.env['SAY']
if (want('voice') && say) {
  const shop = await session(website, 'Look over the shop before the sale starts', 'Shop check before the sale')
  await shop.send(using('anthropic/claude-opus-5-5', 'high'))
  await shop.send(`The shop is ready for the sale: every page opens and the prices are right.\n${FOOTER('1m 12s', 9)}`)
  // As Kimaki answers a voice note.
  desk.bot.on('messageCreate', async (m) => {
    if (m.author.bot || m.channelId !== shop.id) return
    await shop.send('🎤 Transcribing voice message...')
    await wait(900)
    await shop.send(`📝 **Transcribed message:** ${process.env['SAY_WORDS'] ?? ''}`)
    await shop.sendTyping()
    await wait(1100)
    await shop.send(using('anthropic/claude-opus-5-5', 'high'))
    await shop.send(step('shell', 'Time the checkout on a slow phone'))
  })
  await open(desktop, shop, 'The shop is ready for the sale')
  await desktop.mouse.move(900, 500)
  sizes['voice'] = await film(desktop, { out: gif('voice'), width: WIDTH }, async () => {
    await desktop.waitForTimeout(500)
    await press(desktop, desktop.locator('.composer .mic'), { ms: 700 })
    await desktop.locator('.recording-label[aria-busy=false]').waitFor()
    await new Promise<void>((done, fail) => spawn('paplay', [say], { stdio: 'inherit' }).on('error', fail).on('close', () => done()))
    await press(desktop, desktop.getByRole('button', { name: 'Send voice message' }), { ms: 200 })
    await glide(desktop, { x: 620, y: 120 }, { ms: 500 })
    await desktop.getByText('Time the checkout on a slow phone').first().waitFor()
    await desktop.waitForTimeout(1800)
  })
}

clearInterval(stats)
await desktop.close()
await demo.stop()
const total = Object.values(sizes).reduce((a, b) => a + b, 0)
console.log(`GIFs in ${out}: ${Object.keys(sizes).length}, ${(total / 1024).toFixed(0)} KB in all`)
process.exit(0)
