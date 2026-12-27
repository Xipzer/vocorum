// Whatever is pushed or laid over the app and goes again (a page of Settings, a sheet, a panel, a dialog, the picture viewer)
// is drawn on no frame after the move that took it off, and stands in its place on no frame before the move that brings it: on
// the phone, the iPad and the computer, by every way out it has, with an app that answers late (flash-kit.ts): once from rest,
// and once again while it is still on its way in, from where it is. And on a phone it is opaque from the first frame it is drawn
// in: what comes over the app slides in whole, only the dark behind it fades. What a design has come up by a fade says so
// (`fades`).
// All of it takes many minutes: a run by itself takes the few that stand for the rest, a round before a release six of those in
// turn, FLASH=all every one, FLASH=<words> those whose name has them.
import fs from 'node:fs'
import path from 'node:path'
import type { Interaction } from 'discord.js'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { answersLate, flashedSoFar, flashes, slower, thinSoFar, watchFlashes, type Flash, type Thin } from './flash-kit.ts'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { kimakiModel, seedThreads } from './kimaki-model-bot.ts'
import { fillSurfaces, fleet, kept, noAgent, people, SCREENS, type Filled, type Screen, type Walk } from './surfaces-kit.ts'
import { allOfIt } from './thread-menu.ts'
import { finger, settle, stroke } from './touch-kit.ts'

const LATE = Number(process.env['LATE'] ?? 100), ASKED = process.env['FLASH']
let f: Fold, s: Filled, onModel: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  s = await fillSurfaces(f)
  // The bot that switches models answers for the demo's, but its buttons and forms stay as they are.
  const { bot } = f.demo, before = bot.listeners('interactionCreate') as Array<(i: Interaction) => void>
  await kimakiModel(f.demo)
  bot.on('interactionCreate', (i) => { if (i.isMessageComponent() || i.isModalSubmit()) for (const heard of before) heard(i) })
  onModel = (await seedThreads(f.demo, [{ name: 'On a model', model: 'anthropic/claude-opus-5-5', level: 'high' }]))[0]!.id
  // Another place for a channel to go to.
  await f.demo.kimaki.guild.channels.create({ name: 'archive', type: 4 })
}, 180_000)
afterAll(async () => { if (behaviour) await f.stop() })

type At = Walk & { touch: boolean }
const WAYS = ['Back', 'its button', 'Escape', 'beside', 'swiped', 'pulled'] as const
type Way = (typeof WAYS)[number] | 'swiped to the left'
type Over = {
  name: string
  on?: Screen[]
  /** One of those a run by itself takes. */
  few?: true
  /** A page: it follows a finger across, from the edge. */
  page?: true
  /** What the hub says of it here, asked for before the page opens. */
  hub?: (at: At) => Promise<unknown>
  /** To where it is opened from, in a page that has just loaded. */
  from: (at: At) => Promise<unknown>
  /** What he presses to open it. `held`: a long press, a right click. */
  by: (at: At) => Locator
  held?: true
  /** It, on the page. */
  is: string
  /** Its own way out, where that is none of those every surface has (`way`). */
  out?: (at: At) => Locator
  /** What closes with a menu's item, or with its page, has only these ways of its own. */
  ways?: Way[]
  /** What of it he takes hold of and presses beside, where that is not its card. */
  card?: string
  /** It comes up by a fade on a phone too, and is meant to: what it is that does. */
  fades?: string
}
const TOUCH: Screen[] = ['phone', 'iPad'], WIDE: Screen[] = ['computer', 'iPad']

const chat = (id: () => string) => async ({ p }: At) => { await f.go(p, `#/c/${id()}`); await p.locator('.app > .chat .message').last().waitFor() }
const list = (id: () => string) => async (at: At) => {
  await chat(id)(at)
  if (at.screen === 'phone') { await at.p.getByRole('button', { name: 'Channels' }).first().tap(); await at.p.locator('.sidebar.open').waitFor() }
}
const website = () => f.demo.website.id, kimaki = () => f.demo.kimaki.id, footer = () => f.demo.thread.id
const row = ({ p }: At, id: string) => p.locator(`.sidebar [data-nav="${id}"]`).first()
const message = ({ p }: At, text: string) => p.locator('.app > .chat .message', { hasText: text }).last()
const hold = async ({ p, touch }: At, on: Locator) => {
  await on.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await settle(p)
  await (touch ? on.dispatchEvent('contextmenu') : on.click({ button: 'right' }))
}
const item = ({ p }: At, name: string | RegExp) => p.getByRole('menuitem', { name }).first()
/** A row's menu with all that is in it. */
const menuOf = (id: () => string, from = kimaki, whole = true) => async (at: At) => { await list(from)(at); await hold(at, row(at, id())); if (whole) await allOfIt(at.p); await settle(at.p) }
const his = async (at: At) => { await list(website)(at); await at.press(at.p.locator('.user-panel-me')); await at.p.locator('.profile-dock button').first().waitFor() }
const settings = async (at: At) => {
  if (at.screen === 'computer') { await list(website)(at); await at.press(at.p.locator('.user-panel').getByRole('button', { name: 'Settings', exact: true })); await at.press(at.p.getByRole('button', { name: 'User settings' })) }
  else { await his(at); await at.press(at.p.locator('.profile-dock button').first()) }
  await at.p.locator('.settings-layer').waitFor()
}
const section = (at: At, name: string) => at.p.locator(at.screen === 'phone' ? '.settings-phone-row' : '.settings-nav-item', { hasText: name }).first()
const inSettings = (name: string) => async (at: At) => { await settings(at); await at.press(section(at, name)) }
const serverSettings = async (at: At) => { await list(website)(at); await at.press(at.p.locator('.side-title')); await at.press(item(at, 'Server Settings')); await at.p.locator('.settings-layer').waitFor() }
const page = (id: () => string) => async (at: At) => { await chat(id)(at); await at.press(at.p.locator('.chat-header .chat-title')); await at.p.locator('.channel-panel').waitFor() }
/** The options of a thread, in its header or on its page. */
const options = async (at: At) => {
  if (at.screen === 'computer') { await chat(footer)(at); return at.press(at.p.locator('.app > .chat > .chat-header').getByRole('button', { name: 'More', exact: true })) }
  await page(footer)(at)
  await at.press(at.p.locator('.channel-panel').getByRole('button', { name: 'More options' }))
}
const dash = (kind: 'agents' | 'machines', tab: string) => async (at: At) => { await list(website)(at); await at.press(at.p.locator(`.${kind}-button`)); await at.press(at.p.locator(`.${kind}-panel`).getByRole('tab', { name: new RegExp(`^${tab}\\b`) })) }
const workspace = ({ p }: At) => p.locator('.chat-header [aria-label^="Workspace"]').filter({ visible: true }).first()
const picture = ({ p }: At) => p.locator('.app > .chat img[alt="The harbour at dawn"]').first()
/** Brought into view by his own hand: what a script scrolls the chat takes back. */
const scrolled = (on: Locator) => on.evaluate((el) => { el.closest('.messages')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true })); el.scrollIntoView({ block: 'center' }) })
/** One he is about to send, in the message box. */
const photo = async (at: At) => {
  await chat(website)(at)
  await at.p.locator('input[type=file]').first().setInputFiles([{ name: 'harbour.png', mimeType: 'image/png', buffer: fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png')) }])
}
const press = (label: string) => (at: At) => at.p.getByRole('button', { name: label, exact: true }).filter({ visible: true }).first()
const said = async (at: At) => { await chat(website)(at); await hold(at, message(at, 'Track the importer rollout').locator('.markdown').first()); await allOfIt(at.p); await settle(at.p) }

/** The arrow in the head of Settings: a page within a page goes with it. */
const head = ({ p, screen }: At) => p.locator(screen === 'phone' ? '.settings-push.page .settings-phone-head button' : '.settings-back, .settings-content [aria-label="Back"]').first()

const OVERS: Over[] = [
  // --- Settings and what stands on it
  { name: 'his own card', is: '.sheet-layer:has(.self-sheet)', on: TOUCH, from: list(website), by: ({ p }) => p.locator('.user-panel-me') },
  { name: 'Settings', few: true, is: '.settings-layer', on: TOUCH, from: his, by: ({ p }) => p.locator('.profile-dock button').first() },
  { name: 'Settings on a computer', is: '.settings-layer', on: ['computer'], from: async (at) => { await list(website)(at); await at.press(at.p.locator('.user-panel').getByRole('button', { name: 'Settings', exact: true })) }, by: ({ p }) => p.getByRole('button', { name: 'User settings' }) },
  { name: 'a section of Settings', few: true, page: true, is: '.settings-push.page', on: ['phone'], from: settings, by: (at) => section(at, 'Appearance') },
  { name: 'Updates, a section with a fold', page: true, is: '.settings-push.page', on: ['phone'], from: settings, by: (at) => section(at, 'Updates') },
  { name: 'server settings', is: '.settings-layer', from: async (at) => { await list(website)(at); await at.press(at.p.locator('.side-title')) }, by: (at) => item(at, 'Server Settings') },
  { name: 'Members of a server', page: true, is: '.settings-push.page', on: ['phone'], from: serverSettings, by: (at) => section(at, 'Members') },
  { name: 'an invite', page: true, on: ['phone'], is: '.settings-content form, .settings-content [class*=invite]', from: async (at) => { await serverSettings(at); await at.press(section(at, 'Members')) }, by: press('Invite a person'), out: head, ways: ['Back', 'its button', 'swiped'] },
  { name: 'a role', page: true, is: '.settings-content:has(> .settings-back)', from: async (at) => { await serverSettings(at); await at.press(section(at, 'Roles')) }, by: ({ p }) => p.locator('.settings-content [aria-label^="Edit "]').first(), out: head, ways: ['Back', 'its button', 'swiped'] },
  { name: 'Devices, a section that asks the hub as it comes', page: true, is: '.settings-push.page', on: ['phone'], from: settings, by: (at) => section(at, 'Devices') },
  { name: 'a channel’s settings from the list', few: true, is: '.settings-layer', from: menuOf(website, website), by: (at) => item(at, /^Edit Channel$/i) },
  { name: 'a channel’s settings over its page', few: true, page: true, is: '.settings-layer', on: TOUCH, from: page(website), by: ({ p }) => p.locator('.channel-page-gear').first() },
  { name: 'a thread’s settings over its page', page: true, is: '.settings-layer', on: TOUCH, from: page(footer), by: ({ p }) => p.locator('.channel-page-gear').first() },
  { name: 'a section of a channel’s settings', page: true, is: '.settings-push.page', on: ['phone'], from: async (at) => { await page(website)(at); await at.press(at.p.locator('.channel-page-gear').first()) }, by: (at) => section(at, 'Permissions') },
  { name: 'Log Out', is: '.overlay', from: settings, by: ({ p }) => p.locator('.settings-nav-item, .settings-phone-row, .settings-phone-group button', { hasText: 'Log Out' }).first() },
  // --- a chat's page and the panels
  { name: 'the list over a chat', is: '.sidebar.open', on: ['phone'], from: chat(website), by: ({ p }) => p.getByRole('button', { name: 'Channels' }).first(), out: (at) => row(at, website()), ways: ['its button', 'swiped to the left'] },
  { name: 'a chat over the list', page: true, is: 'html:not(:has(.sidebar.open)) .app > .chat', on: ['phone'], from: list(kimaki), by: (at) => row(at, website()), out: ({ p }) => p.getByRole('button', { name: 'Channels' }).first(), ways: ['its button', 'swiped'] },
  { name: 'a thread over its channel', is: 'html[data-chat-stacked] .app > .chat', on: ['phone'], page: true, from: chat(kimaki), by: ({ p }) => p.locator('.app > .chat .thread-card, .app > .chat [data-opens]').first(), out: ({ p }) => p.getByRole('button', { name: 'Channels' }).first(), ways: ['Back', 'its button', 'swiped'] },
  { name: 'a chat opened from Agents', is: 'html:not(:has(.agents-panel, .sidebar.open)) .app > .chat', on: ['phone'], page: true, from: dash('agents', 'Running'), by: ({ p }) => p.locator('.agents-panel .ov-main').first(), hub: (at) => fleet(at), out: ({ p }) => p.getByRole('button', { name: 'Channels' }).first(), ways: ['its button', 'swiped'] },
  { name: 'a chat opened from Notifications', is: 'html:not(:has(.inbox-panel, .sidebar.open)) .app > .chat', on: ['phone'], page: true, from: async (at) => { await list(website)(at); await at.press(at.p.locator('.inbox-button').first()) }, by: ({ p }) => p.locator('.inbox-panel [data-mention]').first(), out: ({ p }) => p.getByRole('button', { name: 'Channels' }).first(), ways: ['its button', 'swiped'] },
  { name: 'a channel’s page', few: true, is: '.channel-panel', on: TOUCH, from: chat(website), by: ({ p }) => p.locator('.chat-header .chat-title') },
  { name: 'a thread’s page', is: '.channel-panel', on: TOUCH, from: chat(footer), by: ({ p }) => p.locator('.chat-header .chat-title') },
  { name: 'Members', is: '.members-panel', on: ['computer'], from: chat(website), by: ({ p }) => p.locator('.chat-header').getByRole('button', { name: 'Members', exact: true }) },
  { name: 'Agent', is: '.agent-panel', on: ['computer'], from: chat(footer), by: ({ p }) => p.locator('.chat-header').getByRole('button', { name: 'Agent', exact: true }) },
  { name: 'Threads', is: '.threads-panel', on: ['computer'], from: chat(kimaki), by: ({ p }) => p.locator('.chat-header').getByRole('button', { name: 'Threads', exact: true }) },
  { name: 'Threads from a channel’s menu', is: '.threads-panel', from: menuOf(kimaki, website), by: (at) => item(at, 'Threads') },
  { name: 'Threads over a thread’s page', is: '.threads-panel', on: ['phone'], from: options, by: (at) => item(at, 'Threads') },
  { name: 'Linked sessions', is: '.app > .side-panel:not(.channel-panel)', from: options, by: (at) => item(at, /^Linked sessions/) },
  { name: 'Pinned Messages', is: '.pins-panel', on: ['computer'], from: chat(website), by: ({ p }) => p.locator('.chat-header').getByRole('button', { name: 'Pinned Messages', exact: true }) },
  { name: 'a thread beside the chat', few: true, is: '.split-panel', on: WIDE, from: chat(kimaki), by: ({ p }) => p.locator('.app > .chat .thread-card').first() },
  { name: 'Search', few: true, page: true, is: '.search-panel', from: chat(website), by: ({ p }) => p.locator('.chat-header [aria-label="Search messages"]:visible').first() },
  { name: 'Search over a chat’s page', page: true, is: '.search-panel', on: TOUCH, from: page(kimaki), by: ({ p }) => p.locator('.channel-panel').getByRole('button', { name: 'Search', exact: true }) },
  { name: 'the options of Search', is: '.sheet-layer', on: TOUCH, from: async (at) => { await chat(website)(at); await at.press(at.p.locator('.chat-header [aria-label="Search messages"]:visible').first()); await at.p.getByRole('textbox', { name: 'Search messages' }).first().fill('harbour') }, by: ({ p }) => p.locator('.search-panel [aria-label="Search options"]') },
  { name: 'the filters of Search', is: '.overlay', on: ['computer'], from: async (at) => { await chat(website)(at); await at.press(at.p.locator('.chat-header [aria-label="Search messages"]:visible').first()); await at.p.getByRole('textbox', { name: 'Search messages' }).first().fill('harbour') }, by: ({ p }) => p.locator('.search-panel').getByRole('button', { name: 'Filters', exact: true }) },
  { name: 'Notifications', few: true, page: true, is: '.inbox-panel', from: list(website), by: ({ p }) => p.locator('.inbox-button').first(), hub: (at) => kept(at) },
  { name: 'Bookmarks in Notifications', few: true, page: true, is: '.inbox-panel.pushed', on: TOUCH, from: async (at) => { await list(website)(at); await at.press(at.p.locator('.inbox-button').first()) }, by: ({ p }) => p.locator('.inbox-panel').getByRole('button', { name: 'Bookmarks', exact: true }), hub: (at) => kept(at) },
  { name: 'Agents', few: true, is: '.agents-panel', from: list(website), by: ({ p }) => p.locator('.agents-button'), hub: (at) => fleet(at) },
  { name: 'Machines', is: '.machines-panel', from: list(website), by: ({ p }) => p.locator('.machines-button'), hub: (at) => fleet(at) },
  { name: 'a service', is: '.machines-panel .panel-here, .machines-panel .panel-subhead', from: dash('machines', 'Services'), by: ({ p }) => p.locator('.machines-panel .service-row').first(), hub: (at) => fleet(at), out: ({ p }) => p.locator('.panel-here button').first(), ways: ['its button'] },
  { name: 'the Workspace', few: true, is: '.workspace-pop', from: async (at) => { await chat(() => s.pier.id)(at); if (await at.p.locator('.workspace-pop').count()) await at.press(workspace(at)) }, by: workspace },
  { name: 'the Workspace’s list', is: '.sheet-layer:has(.wsl-sheet)', from: async (at) => { await chat(() => s.pier.id)(at); if (!(await at.p.locator('.workspace-pop').count())) await at.press(workspace(at)); await at.p.locator('.workspace-pop').waitFor() }, by: ({ p }) => p.locator('.workspace-pop .wsp-title') },
  // --- the message box
  { name: 'the + drawer', few: true, is: '.attach-sheet', on: TOUCH, from: chat(website), by: ({ p }) => p.locator('.app > .chat .composer').getByRole('button', { name: 'Add to message' }) },
  { name: 'the + menu', is: '.sheet-layer', on: ['computer'], from: chat(website), by: ({ p }) => p.locator('.app > .chat .composer .attach') },
  { name: 'emoji', few: true, is: '.sheet-layer:has(.emoji-picker), .attach-sheet', from: chat(website), by: ({ p }) => p.locator('.app > .chat .composer .emoji-button').first() },
  { name: 'what waits for the agent', is: '.wait-panel', from: chat(() => s.queue.id), by: ({ p }) => p.locator('.send-strip .strip-count'), out: ({ p }) => p.locator('.send-strip .strip-count'), ways: ['its button', 'Escape', 'beside'] },
  { name: 'a photo he is about to send', is: '.sheet-layer:has(.attachment-preview)', on: TOUCH, from: photo, by: ({ p }) => p.locator('.upload-thumb-open').last(), fades: 'the photo grows out of its small picture' },
  { name: 'the picture editor', is: '.image-editor-layer', from: async (at) => {
    await photo(at)
    await at.press(at.touch ? at.p.locator('.upload-thumb-open').last() : at.p.locator('.upload-tile').last().getByRole('button', { name: 'Modify Attachment' }))
  }, by: (at) => at.touch ? item(at, 'Edit Image') : at.p.getByRole('button', { name: 'Edit image' }), ways: ['its button', 'Escape'] },
  // --- sheets and what they lead to
  { name: 'a thread’s menu', few: true, is: '.sheet-layer', from: list(kimaki), by: (at) => row(at, footer()), held: true },
  { name: 'Mute in a thread’s menu', few: true, is: '.sheet[aria-label^="Mute"]', on: TOUCH, from: menuOf(footer, kimaki, false), by: (at) => item(at, /^Mute/) },
  { name: 'Mute in a channel’s menu', is: '.sheet[aria-label^="Mute"]', on: TOUCH, from: menuOf(website, website), by: (at) => item(at, /^Mute/) },
  { name: 'Notification Settings in a thread’s menu', is: '.sheet[aria-label*="otification"]', on: TOUCH, from: menuOf(footer), by: (at) => item(at, /^Notification Settings/) },
  { name: 'the model', is: '.sheet-layer', from: chat(() => onModel), by: ({ p }) => p.getByRole('button', { name: /^Change model/ }).filter({ visible: true }).last() },
  { name: 'a maker in the model’s menu', is: '.sheet[aria-label="Anthropic"]', on: TOUCH, from: async (at) => { await chat(() => onModel)(at); await at.press(at.p.getByRole('button', { name: /^Change model/ }).filter({ visible: true }).last()) }, by: (at) => item(at, 'Anthropic') },
  { name: 'Move to in a channel’s menu', is: '.sheet[aria-label^="Move"]', on: TOUCH, from: menuOf(website, website), by: (at) => item(at, /^Move/) },
  { name: 'a menu beside a menu', is: '.sheet-fly', on: ['computer'], from: menuOf(footer), by: (at) => item(at, /^Mute/), ways: ['Back', 'Escape', 'beside'] },
  { name: 'More in a thread’s menu', is: '.sheet-layer', on: TOUCH, from: async (at) => { await list(kimaki)(at); await hold(at, row(at, footer())) }, by: (at) => item(at, 'More') },
  { name: 'a message’s menu', few: true, is: '.sheet-layer', from: chat(website), by: (at) => message(at, 'Track the importer rollout').locator('.markdown').first(), held: true },
  { name: 'Create Reminder in a message’s menu', is: '.sheet[aria-label*="emind"]', from: said, by: (at) => item(at, /^Create Reminder$/) },
  { name: 'the server’s menu', is: '.sheet-layer', from: list(website), by: ({ p }) => p.locator('.side-title') },
  // (Drawn beside their row in a list that moves by itself what changes in it.)
  { name: 'an account’s menu in Machines', few: true, is: '.sheet-layer', from: dash('machines', 'Usage'), by: ({ p }) => p.locator('.machines-panel .db-account').first(), hub: (at) => fleet(at) },
  { name: 'the menu of a thread that waits, in Agents', is: '.sheet-layer', on: TOUCH, from: dash('agents', 'Waiting'), by: ({ p }) => p.locator('.agents-panel .hold-row').first(), held: true, hub: (at) => fleet(at) },
  { name: 'a row’s menu in Notifications', is: '.sheet-layer', on: TOUCH, from: async (at) => { await list(website)(at); await at.press(at.p.locator('.inbox-button').first()) }, by: ({ p }) => p.locator('.inbox-panel .hold-row').first(), held: true, hub: (at) => kept(at) },
  { name: 'a member on a chat’s page', is: '.sheet-layer:has(.profile-sheet)', on: TOUCH, from: page(website), by: ({ p }) => p.locator('.channel-panel .member').first() },
  { name: 'a server’s icon held', is: '.sheet-layer', from: list(website), by: ({ p }) => p.locator('.rail button[data-press]').first(), held: true, fades: 'a small menu grows out of the icon' },
  { name: 'a bot’s profile', is: '.sheet-layer', from: chat(footer), by: ({ p }) => p.locator('.app > .chat .message .author').last() },
  { name: 'a choice of several', is: '.sheet-layer:has(.choice-sheet)', from: chat(() => s.cards.id), by: (at) => message(at, 'Which parts go out?').locator('.select-trigger') },
  // --- pictures and dialogs
  { name: 'the picture viewer', few: true, is: '.lightbox', card: '.lightbox img', from: async (at) => { await chat(() => s.cards.id)(at); await scrolled(picture(at)) }, by: picture, ways: ['its button', 'Escape', 'beside', 'pulled'] },
  { name: 'a question before he deletes', few: true, is: '.overlay, .sheet-layer:has(.confirm)', from: said, by: (at) => item(at, /^Delete( Message)?$/) },
  { name: 'a bot’s form', is: '.overlay', from: chat(() => s.cards.id), by: (at) => message(at, 'Which parts go out?').getByRole('button', { name: 'Other…' }) },
  { name: 'Forward', is: '.overlay', from: said, by: (at) => item(at, /^Forward$/) },
  { name: 'Create Channel', is: '.overlay', from: async (at) => { await list(website)(at); await at.press(at.p.locator('.side-title')); await allOfIt(at.p) }, by: (at) => item(at, 'Create Channel') },
  { name: 'Add a Server', is: '.overlay', from: list(website), by: ({ p }) => p.locator('.rail').getByRole('button', { name: 'Add a Server' }) },
  { name: 'a status of his own', is: '.overlay', on: TOUCH, from: his, by: ({ p }) => p.getByRole('button', { name: 'Set a custom status' }) },
  { name: 'Give to my agent', is: '.sheet-layer:has(.give-sheet), .overlay', from: menuOf(footer, kimaki, false), by: (at) => item(at, 'Give to my agent…') },
  { name: 'Share with', is: '.overlay', from: menuOf(footer, footer), by: (at) => item(at, 'Share with…'), hub: (at) => people(at) },
  { name: 'Share with, what is in it', is: '.overlay:has([aria-label^="What is in"])', from: async (at) => { await menuOf(footer, footer)(at); await at.press(item(at, 'Share with…')); await at.p.getByRole('radio', { name: 'Everything so far' }).dispatchEvent('click') }, by: ({ p }) => p.getByRole('dialog', { name: /^Share/ }).getByRole('button', { name: 'Look' }), hub: (at) => people(at) },
  { name: 'Add a computer', is: '.overlay', from: dash('machines', 'Stats'), by: ({ p }) => p.locator('.machines-panel').getByRole('button', { name: 'Add a computer' }), hub: (at) => people(at) },
  { name: 'Connect this computer, in first steps', is: '.overlay', from: async ({ p }) => { await f.go(p, `#/c/${s.quiet.id}`); await p.locator('.welcome-connect').waitFor() }, by: ({ p }) => p.locator('.welcome-connect').getByRole('button', { name: 'Connect this computer' }), hub: (at) => noAgent(at), fades: 'a question in the middle, as on a computer' },
  { name: 'Quick switcher', is: '.overlay', on: ['computer'], from: async (at) => { await list(website)(at); await at.press(at.p.getByRole('button', { name: 'Direct messages' }).first()) }, by: ({ p }) => p.getByRole('button', { name: 'Find or start a conversation' }).first() },
]

/** The control that takes it away, drawn on it. */
const way = (p: Page, is: string) => p.locator(is).last().locator('.panel-back, .panel-close, .settings-close, .settings-phone-head button, .settings-back, .sheet-dismiss, [aria-label="Back"], [aria-label^="Close"], .modal-header button').filter({ visible: true }).first()

type Box = { left: number; top: number; right: number; bottom: number }
/** Where it stands: the outermost of what it draws that does not cover the whole window. */
const boxOf = (p: Page, { is, card }: Over) => p.evaluate(([is, card]) => {
  let el = [...document.querySelectorAll(card ?? is)].at(-1) ?? null
  const wide = (e: Element) => { const r = e.getBoundingClientRect(); return r.width >= innerWidth - 1 && r.height >= innerHeight - 1 }
  if (el && wide(el)) el = [...el.querySelectorAll('.sheet, .modal, .confirm-card, [role=dialog], .settings-layer')].find((e) => !wide(e) && e.getBoundingClientRect().width > 100) ?? el
  const r = el?.getBoundingClientRect()
  return r && { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
}, [is, card] as const)
/** It is on its way in, a fifth of it or more. False: it comes without a move, or that is over. */
const midway = (p: Page, is: string) => p.waitForFunction((is) => {
  const el = [...document.querySelectorAll(is)].at(-1)
  return el && document.getAnimations().some((a) => {
    const { progress, endTime } = a.effect!.getComputedTiming(), { target } = a.effect as KeyframeEffect
    return target && (el.contains(target) || target.contains(el)) && a.playState === 'running' && Number.isFinite(endTime) && progress! >= 0.2 && (a.effect as KeyframeEffect).getKeyframes().some((k) => 'transform' in k || 'opacity' in k || 'translate' in k || 'scale' in k)
  })
}, is, { polling: 'raf', timeout: 1500 }).then(() => true, () => false)

/** Tries one way out: whether it did anything to it is asked afterwards. False: there is no such way on it. `box`: where it
 *  stands at rest. */
async function leaves(at: At, one: Over, how: Way, box: Box | undefined): Promise<boolean> {
  const { p, touch, screen } = at, { width, height } = SCREENS[screen]
  if (how === 'Back') { await p.evaluate(() => history.back()); return true }
  if (how === 'Escape') { await p.keyboard.press('Escape'); return true }
  if (how === 'its button') {
    const b = one.out?.(at) ?? way(p, one.is)
    if (!(await b.count())) return false
    // Pressed where it is, also on its way.
    await b.evaluate((el: HTMLElement) => el.click())
    return true
  }
  if (!box) return false
  if (how === 'beside') {
    const spots = [[box.left / 2, height / 2], [(box.right + width) / 2, height / 2], [width / 2, box.top / 2], [width / 2, (box.bottom + height) / 2]] as const
    const spot = spots.find(([x, y]) => x > 4 && y > 4 && x < width - 4 && y < height - 4 && (x < box.left - 4 || x > box.right + 4 || y < box.top - 4 || y > box.bottom + 4))
    if (!spot) return false
    await (touch ? p.touchscreen.tap(...spot) : p.mouse.click(...spot))
    return true
  }
  if (!touch) return false
  // A page: from the screen's edge to the right, the list to the left. A sheet: down from its head, a picture from its middle.
  const across = how !== 'pulled', back = how === 'swiped to the left'
  if (!across && !one.card && box.bottom < height - 40) return false
  const top = one.card ? (box.top + box.bottom) / 2 : Math.max((await boxOf(p, one))?.top ?? box.top, 0)
  if (!across && top > height - 40) return false
  const from = across ? { x: back ? width - 40 : 6, y: Math.round(height * 0.55) } : { x: Math.round((box.left + box.right) / 2), y: Math.round(top + 14) }
  const far = across ? width * 0.7 : one.card ? height * 0.35 : (box.bottom - Math.max(box.top, 0)) * 0.6, steps = [0.1, 0.25, 0.45, 0.65, 0.85, 1].map((n, i) => [Math.round(far * n), 30 * (i + 1)] as const)
  if (engine === 'webkit') return stroke(p, from, back ? 'left' : across ? 'right' : 'down', steps).then(() => true)
  const hand = await finger(p)
  await hand.down(from.y, from.x)
  for (const [d] of steps) await hand.move(across ? from.y : from.y + d, across ? from.x + (back ? -d : d) : from.x, { quick: true })
  await hand.up({ quick: true })
  return true
}

type Row = { screen: Screen; name: string; way: string; closed: boolean | null; flashes: Flash[]; thin?: Thin[] }
const table: Row[] = [], unwalked: string[] = []
async function walk(one: Over, screen: Screen, tell: (row: Row) => void) {
  const touch = screen !== 'computer', p = await f.page(SCREENS[screen], { theme: 'dark' }, { touch, ios: touch, motion: true })
  await answersLate(p, LATE)
  const press = async (l: Locator) => { await l.first().waitFor(); await settle(p); await (touch ? l.first().tap() : l.first().click()); if (!touch) await p.mouse.move(SCREENS[screen].width / 2, 2) }
  const at: At = { p, f, s, screen, touch, press, look: async () => {} }
  let trying = 'it opened'
  const gone = (ms: number) => p.locator(one.is).first().waitFor({ state: 'detached', timeout: ms }).then(() => true, () => false)
  const rest = async () => { await settle(p); await p.waitForTimeout(LATE * 2 + 150); await settle(p) }
  try {
    await one.hub?.(at)
    let watched = false, steps = 0
    const begin = async (slow: boolean) => {
      if (watched) await flashes(p)
      watched = false
      await p.goto('about:blank')
      await one.from(at)
      // In view by now, or the press would scroll there, and what is about it would come and go.
      await one.by(at).scrollIntoViewIfNeeded().catch(() => {})
      if (slow) await slower(p)
      await rest()
      steps = await p.evaluate(() => history.length)
      await watchFlashes(p)
      watched = true
    }
    const boxes = new Map<Way, Box | undefined>()
    for (const slow of [false, true]) {
      if (slow && process.env['AT_ONCE'] === '0') break
      await begin(slow)
      for (const how of one.ways ?? WAYS) {
        if (((how.startsWith('swiped') || how === 'pulled') && !touch) || (how === 'swiped' && !one.page) || (slow && !boxes.has(how))) continue
        if (!(await one.by(at).isVisible().catch(() => false)) || (await p.locator(one.is).count())) await begin(slow)
        await flashedSoFar(p)
        trying = slow ? `${how}, at once` : how
        const by = one.by(at)
        if (one.held) await hold(at, by); else if (touch) await by.tap(); else await by.click()
        await p.locator(one.is).first().waitFor()
        if (!slow) await rest()
        else if (!(await midway(p, one.is))) return void (await flashes(p))
        const thin = slow ? [] : await thinSoFar(p, one.is), opened = await flashedSoFar(p)
        if (opened.length || thin.length) tell({ screen, name: one.name, way: 'opened', closed: null, flashes: opened, thin })
        const box = slow ? boxes.get(how) : await boxOf(p, one)
        // (Of a computer's panel Back is no way out: it would leave the app.)
        if ((how === 'Back' && (await p.evaluate(() => history.length)) === steps) || !(await leaves(at, one, how, box))) continue
        const closed = await gone(slow ? 4000 : 2500)
        await rest()
        tell({ screen, name: one.name, way: slow ? `${how}, at once` : how, closed, flashes: await flashedSoFar(p) })
        if (closed) boxes.set(how, box)
        else await begin(slow)
      }
    }
    await flashes(p)
  } catch (error) { throw new Error(`${trying} (${p.url().replace(/^https?:\/\/[^/]*/, '')}): ${String(error).split('\n').slice(0, 3).join(' ')}`) } finally { await p.context().close() }
}

test.skipIf(!behaviour)('the eye: what a move brought while the page was too busy to draw it has not flashed, what was gone for a moment has', async () => {
  const p = await f.page(SCREENS.phone, { theme: 'dark' }, { touch: true, ios: true, motion: true }), told: Record<string, string[]> = {}
  try {
    await p.goto('about:blank')
    await p.setContent('<style>@keyframes back { from { transform: translateX(-60%) } } i { position: fixed; width: 300px; height: 300px } .gone { visibility: hidden } .back { animation: back 90ms }</style><i>A page</i>')
    await watchFlashes(p)
    for (const how of ['by the stylesheet, on no frame', 'by a script, on no frame', 'on one frame, looked at late', 'by nothing']) {
      await p.evaluate(async (how) => {
        const it = document.querySelector('i')!, frames = async (n: number) => { while (n--) await new Promise(requestAnimationFrame) }
        it.className = ''
        await frames(20)
        it.className = 'gone'
        await frames(3)
        // Between two frames, as a press is.
        await new Promise((done) => setTimeout(done))
        it.className = /stylesheet|late/.test(how) ? 'back' : ''
        if (/script/.test(how)) it.animate([{ transform: 'translateX(-60%)' }, {}], 90)
        // (An engine gives it its start in a task of its own, before the next frame or after it.)
        for (const run of it.getAnimations()) run.startTime = document.timeline.currentTime
        if (/late/.test(how)) await frames(1)
        for (const until = performance.now() + 150; performance.now() < until;);
        await frames(4)
      }, how)
      told[how] = (await flashedSoFar(p)).map((x) => x.how)
    }
  } finally { await p.context().close() }
  expect(told).toEqual({ 'by the stylesheet, on no frame': [], 'by a script, on no frame': [], 'on one frame, looked at late': [], 'by nothing': ['out'] })
})

test.skipIf(!behaviour)('the eye: what has just come and leaves with the thing it hangs on has not flashed, what has just come and then sets out to come has', async () => {
  const p = await f.page(SCREENS.phone, { theme: 'dark' }, { touch: true, ios: true, motion: true }), told: Record<string, string[]> = {}
  try {
    await p.goto('about:blank')
    // As the message box does, with a drawer under it: up over it, and down to the foot of the screen, which has no room for the drawer.
    await p.setContent('<style>b { position: fixed; top: 100% } b.up { transform: translateY(-300px) } i { position: absolute; width: 300px; height: 300px }</style><b><i hidden>What it holds</i></b>')
    await watchFlashes(p)
    for (const how of ['goes', 'comes']) {
      await p.evaluate(async (how) => {
        const foot = document.querySelector('b')!, it = document.querySelector('i')!, frames = async (n: number) => { while (n--) await new Promise(requestAnimationFrame) }, up = { transform: 'translateY(-300px)' }, down = { transform: 'none' }
        foot.className = 'up'
        await frames(20)
        it.hidden = false
        await frames(4)
        // Between two frames, as a press is. The next one comes late: half of the move is over in it.
        await new Promise((done) => setTimeout(done))
        if (how === 'goes') foot.className = ''
        const run = foot.animate(how === 'goes' ? [up, down] : [down, {}], 4000)
        run.startTime = Number(document.timeline.currentTime) - 2000
        await frames(3)
        run.finish()
        await frames(4)
        it.hidden = true
      }, how)
      told[how] = (await flashedSoFar(p)).map((x) => x.how)
    }
  } finally { await p.context().close() }
  expect(told).toEqual({ goes: [], comes: ['early'] })
})

const chosen = OVERS.filter((one) => (ASKED === 'all' ? true : ASKED ? new RegExp(ASKED).test(one.name) : one.few))
const all = (['phone', 'iPad', 'computer'] as const).flatMap((screen) => chosen.filter((one) => !one.on || one.on.includes(screen)).map((one) => ({ screen, one })))
const due = ASKED ? all : inTurn(all, 6)
for (const screen of new Set(due.map((c) => c.screen))) test.skipIf(!behaviour)(`${screen}: what has gone stands there on no frame more, and what comes on none before its move`, async () => {
  const left = due.filter((c) => c.screen === screen).map((c) => c.one), missed: string[] = [], rows: Row[] = []
  const next = async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      const mine: Row[] = [], name = one.name
      // On a busy computer a press can come to nothing: it is walked once more.
      const why = await walk(one, screen, (row) => mine.push(row)).catch(() => (mine.length = 0, walk(one!, screen, (row) => mine.push(row)))).then(() => null, (error: unknown) => String(error))
      if (why) missed.push(`${name}: ${why}`)
      else if (!mine.some((r) => r.closed)) missed.push(`${name}: nothing closed it`)
      rows.push(...mine)
      unwalked.push(...missed.splice(0).map((m) => `${screen} | ${m}`))
    }
  }
  await Promise.all(Array.from({ length: Number(process.env['PAGES'] ?? (engine === 'webkit' ? 2 : 3)) }, next))
  table.push(...rows)
  if (process.env['FLASHES_OUT']) fs.writeFileSync(process.env['FLASHES_OUT'], JSON.stringify({ rows: table, missed: unwalked }, null, 1))
  expect(rows.flatMap((r) => r.flashes.map((x) => `${r.name}, ${r.way}: ${x.how} ${x.what}`)), 'it flashed').toEqual([])
  const meant = new Set(OVERS.filter((one) => one.fades).map((one) => one.name))
  expect([...new Set(rows.filter((r) => screen === 'phone' && !meant.has(r.name)).flatMap((r) => (r.thin ?? []).filter((x) => x.itself).map((x) => `${r.name}: ${x.what}`)))], 'he saw through it as it came').toEqual([])
  expect(unwalked.filter((m) => m.startsWith(screen)), 'could not be walked').toEqual([])
}, 1_800_000)
