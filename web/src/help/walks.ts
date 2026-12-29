// The way to each topic on the real app (Walk.tsx points it out; topics.ts has the words of the page). A step names one control and
// what is there once it was pressed. tests/help-walks.browser.test.ts goes every way here as a person would: it presses where the ring
// is, by the word the step begins with, and a name in a step (**so**) has to be the control's own.
//
// What would stop, sign out or send something is only pointed at: those words are the walkthrough's last (`end`).

import type { Device } from '../../../src/help/topics.ts'
import { GIVE } from '../give-to-agent.tsx'
import { SHARE_WITH } from '../guests/share-action.ts'
import { W } from '../menu-words.ts'
import { MANY } from '../pick-threads.ts'
import { store } from '../store.ts'

/** A control: a selector, and after a bar its name, for one of many alike. `{id}`: the thread it goes by, `{in}`: that one's channel.
 *  Several: whichever is there. None (''): keys that are pressed anywhere. */
export type At = string | string[]
/** When a step is done: read from the page, never from a press on "Next". */
export type Done =
  | { typed: At }
  /** It stands there. */
  | { seen: At }
  /** There is one more of them than as the step began. */
  | { more: string }
  /** It is there no more. */
  | { gone: At }
  /** What stood in this field went out. */
  | { sent: At }

/** `near`: what belongs to it, where a press does not end the walkthrough. `lacks`: said where the control is not there. */
export type WalkStep = { say: string; at: At; near?: string; done: Done; lacks?: string }
/** Where it begins: at the list; in a thread; in one whose agent works; in a channel whose agent waits for a job. `list` with a thread:
 *  the thread is open, and a phone shows the list. Where there is none, it says so and leads there. */
export type Start = 'list' | 'thread' | 'busy' | 'project' | 'thread-list'
/** `end`: its last words, at `endAt` or where the last step was. Without them it is over with the last step. */
export type Walk = { from: Start; steps: (d: Device) => WalkStep[]; end?: string | ((d: Device) => string); endAt?: At | ((d: Device) => At); /** On this device he picks one of all that are at `endAt`: the ring goes round them, and the words lie on none. */ picks?: Device; /** Said where that is not there. */ lacks?: string }

const COMPOSER = '.app > .chat .composer', FIELD = `${COMPOSER} textarea`, MENU = '.sheet-item', DIALOG = '[role=dialog]'
const mouse = (d: Device) => d === 'computer'
const press = (d: Device, name: string, css: string, seen: At, lacks?: string): WalkStep => ({ say: `${mouse(d) ? 'Press' : 'Tap'} **${name}**.`, at: `${css}|${name}`, done: { seen }, ...(lacks && { lacks }) })
const that = (d: Device, what: string, at: At, seen: At, lacks?: string): WalkStep => ({ say: `${mouse(d) ? 'Press' : 'Tap'} ${what}.`, at, done: { seen }, ...(lacks && { lacks }) })
const menu = (d: Device, what: string, at: At, lacks?: string): WalkStep => ({ say: `${mouse(d) ? 'Right-click' : 'Hold'} ${what}.`, at, done: { seen: MENU }, ...(lacks && { lacks }) })
const item = (d: Device, name: string, seen: At) => press(d, name, MENU, seen)
const write = (say: string): WalkStep => ({ say, at: COMPOSER, done: { typed: FIELD } })

const THREAD = '.sidebar [data-nav="{id}"]', CHANNEL = '.sidebar [data-nav="{in}"]'
const threadMenu = (d: Device) => menu(d, 'this thread', THREAD)
/** On a phone the rarer rows stand behind More. */
const more = (d: Device, seen: At): WalkStep[] => (mouse(d) ? [] : [item(d, 'More', seen)])

const PAGE = '.settings-layer :is(h1, h2)'
/** What a page of Settings names in it. */
const ROWS = '.settings-layer :is(.settings-item, .settings-list-row, .extra-row, .settings-heading)'
/** A row with its page behind it. */
const OPENS = '.settings-layer .settings-item.opens'
/** Its list on a phone, and beside the page on an iPad. */
const TOUCHED = ':is(.settings-phone-row, .settings-nav-item)'
const settings = (d: Device, page: string): WalkStep[] => mouse(d)
  ? [that(d, 'the gear', '.you-settings', '.settings-nav-item'), press(d, page, '.settings-nav-item', `${PAGE}|${page}`)]
  : [that(d, 'your name', '.user-panel-me', `${DIALOG} button|Settings`), press(d, 'Settings', `${DIALOG} button`, TOUCHED), press(d, page, TOUCHED, `${PAGE}, h1|${page}`)]
const server = (d: Device, page: string): WalkStep[] => [
  that(d, 'the server’s name', '.side-title', `${MENU}|${W.serverSettings}`),
  item(d, W.serverSettings, mouse(d) ? '.settings-nav-item' : TOUCHED),
  press(d, page, mouse(d) ? '.settings-nav-item' : TOUCHED, `${PAGE}, h1|${page}`),
]
/** A phone has it on the page behind a row. Where the page has room for it, it stands there already, and the step is over as it begins. */
const behind = (d: Device, step: WalkStep) => (mouse(d) ? [] : [step])
const agents = (d: Device, tab: string): WalkStep[] => [that(d, 'the robot', '.agents-button', '.agents-panel [role=tab]'), press(d, tab, '.agents-panel [role=tab]', `.agents-panel [role=tab][aria-selected=true]|${tab}`)]
const machines = (d: Device): WalkStep => that(d, 'the two bars', '.machines-button', '.machines-panel [role=tab]')
const machineTab = (d: Device, tab: string) => press(d, tab, '.machines-panel [role=tab]', `.machines-panel [role=tab][aria-selected=true]|${tab}`)
const SEARCH = 'input[aria-label="Search messages"]'
const searching = (d: Device): WalkStep => that(d, mouse(d) ? 'Search' : 'the magnifier', mouse(d) ? '.search-field' : '.app > .chat .chat-header button[aria-label="Search messages"]', SEARCH)

/** Write while it works, then Send another way: by its sign on a computer, by a hold on Send on a phone. */
const sendAs = (name: 'Queue' | 'Add' | 'Fork', why: string, done: Done) => (d: Device): WalkStep[] => [
  write(name === 'Queue' ? 'Write here what it should do next.' : name === 'Add' ? 'Write here what it should know.' : 'Write your question here.'),
  ...(mouse(d) ? [{ say: `Press **${name}**. ${why}`, at: `${COMPOSER} .inline-way[aria-label='${name}']`, near: COMPOSER, done }] : [
    { say: 'Hold Send.', at: `${COMPOSER} .send`, near: COMPOSER, done: { seen: '.hold-way' } },
    { say: `Slide up to **${name}** and let go.`, at: `.hold-way[data-way='${name.toLowerCase()}']`, near: COMPOSER, done },
  ]),
]

/** The newest message on the screen: what an agent does stands among them as a row without an id, and has no menu. */
const newest = (one: string) => `.app > .chat ${one}:not(:has(~ ${one}))`
const LAST = newest('.message[id]')
/** The newest that is not bookmarked yet: a bookmarked one says "Remove Bookmark" there. */
const NOT_KEPT = newest('.message[id]:not([data-kept])')
const INBOX = ['[role=tab]|Bookmarks', '.side-panel button|Bookmarks', 'button|Bookmarks']
const EMPTY = 'No picture is here yet. Ask for one, then come back.'
const ADDS = '.settings-layer button.success|Add', PAIRS = '.settings-layer .every-browser button|Ask every browser to pair', NO_PAIRS = 'Every browser pairs already, or no other device is signed in yet.', NO_OTHER = 'No other device is signed in.'
/** Beside another device, or on that one's page. */
const OUT = ['.settings-layer [data-others] .button|Log Out', '.settings-layer .behind .act|Log Out']

export const WALKS: Record<string, Walk> = {
  'first-job': { from: 'project', steps: (d) => [write('Write here what you want, as you would to a person.'), mouse(d) ? { say: 'Press `Enter`.', at: COMPOSER, done: { sent: FIELD } } : { say: 'Tap Send.', at: `${COMPOSER} .send`, near: COMPOSER, done: { sent: FIELD } }], end: 'The agent has it. It answers in a thread.', endAt: COMPOSER },
  project: { from: 'list', steps: (d) => [...(mouse(d) ? [that(d, 'the plus beside your computer’s name', '.category-add', `${DIALOG} input`)] : [menu(d, 'your computer’s name', '.category-name'), item(d, W.createChannel, `${DIALOG} input`)]), { say: 'Write its name here.', at: `${DIALOG} input[type=text], ${DIALOG} input:not([type])`, near: DIALOG, done: { typed: `${DIALOG} input[type=text], ${DIALOG} input:not([type])` } }], end: '**Create Channel** makes the folder and the channel.', endAt: `${DIALOG} button|Create Channel` },
  files: { from: 'project', steps: (d) => [that(d, 'the plus', `${COMPOSER} .attach`, mouse(d) ? `${MENU}|Upload a File` : 'button|Photos')], end: (d) => (mouse(d) ? '**Upload a File** picks one. Dropping it on the chat is quicker.' : '**Photos** has your pictures, Files all else.'), endAt: (d) => (mouse(d) ? `${MENU}|Upload a File` : 'button|Photos') },
  'draw-back': { from: 'thread', steps: (d) => [menu(d, 'the picture', '.app > .chat .message .media-cell img', EMPTY), item(d, 'Draw and Send Back', '.image-editor-layer')], end: 'Draw, say what you mean, and send.', endAt: '.image-editor-layer button.success, .image-editor-layer .button' },
  model: { from: 'thread-list', steps: (d) => [threadMenu(d)], end: '**Model** picks who answers. Reasoning is how long it thinks.', endAt: `${MENU}|Model` },
  schedule: { from: 'project', steps: (d) => [write('Write the message.'), that(d, 'the plus', `${COMPOSER} .attach`, mouse(d) ? `${MENU}|Schedule Message` : 'button|Schedule'), press(d, mouse(d) ? 'Schedule Message' : 'Schedule', mouse(d) ? MENU : 'button', `${MENU}|Pick a Time`)], end: 'Say when. **Pick a Time** has every day and weekdays too.', endAt: `${MENU}|Pick a Time` },
  later: { from: 'list', steps: (d) => agents(d, 'Scheduled'), end: 'What starts by itself stands here.', endAt: '.agents-panel [role=tab]|Scheduled' },
  commands: { from: 'project', steps: () => [{ say: 'Write `/` here.', at: COMPOSER, done: { seen: '.slash-item' } }], end: 'Go on typing to narrow it, or press one.', endAt: '.slash-item' },
  queue: { from: 'busy', steps: (d) => [...sendAs('Queue', 'It reads this once it is done.', { more: '.message .queue-tag' })(d), { say: `It waits here. ${mouse(d) ? 'Press' : 'Tap'} to move it or take it back.`, at: '.send-strip .strip-count', done: { seen: '.queue-list' } }], end: 'That is the queue. It starts by itself.', endAt: '.queue-list' },
  add: { from: 'busy', steps: sendAs('Add', 'It reads this after the step it is on.', { sent: FIELD }), end: 'It reads this, and works on.', endAt: COMPOSER },
  fork: { from: 'busy', steps: sendAs('Fork', 'A second thread answers.', { sent: FIELD }), end: 'The answer comes in a thread of its own.', endAt: COMPOSER },
  'join-messages': { from: 'list', steps: (d) => settings(d, 'Advanced'), end: 'Turn on **Join messages sent within seconds**.', endAt: '.settings-switch|Join messages sent within seconds' },
  stop: { from: 'thread-list', steps: (d) => [threadMenu(d)], end: '**Stop the Run** stops it at once. What it did stays.', endAt: `${MENU}|Stop the Run` },
  watch: { from: 'thread', steps: (d) => [that(d, 'the line of steps', '.message button.steps', '.message .steps-list', 'Nothing here has steps yet. Give an agent a job first.')], end: 'Each line is one thing it did.', endAt: '.message .steps-list' },
  context: { from: 'thread', steps: (d) => (mouse(d) ? [that(d, 'the three dots', '.app > .chat .chat-header [aria-label="More"]', MENU)] : [that(d, 'the thread’s name', '.app > .chat .chat-title', '.agent-row')]).concat(mouse(d) ? press(d, 'Context', MENU, `${MENU}|Compact`) : []), end: '**Compact** sums it up, and it goes on.', endAt: [`${MENU}|Compact`, '.agent-row button|Compact'], lacks: 'It has not said how full it is yet.' },
  pages: { from: 'thread', steps: (d) => [press(d, 'Workspace', '.app > .chat .chat-header button', '.workspace-pop')], end: 'The pages of this chat stand here.', endAt: '.workspace-pop' },
  today: { from: 'list', steps: (d) => agents(d, 'Today'), end: 'Each line is a thread. Press one to go there.', endAt: '.agents-panel [role=tab]|Today' },
  answer: { from: 'list', steps: (d) => agents(d, 'Waiting'), end: 'Every question to you stands here.', endAt: '.agents-panel [role=tab]|Waiting' },
  asked: { from: 'list', steps: (d) => agents(d, 'Asked'), end: 'What you asked for, and what became of it.', endAt: '.agents-panel [role=tab]|Asked' },
  give: { from: 'thread-list', steps: (d) => [threadMenu(d), item(d, GIVE, `${DIALOG} button|Send`)], end: 'Pick who gets it, say what to do, then **Send**.', endAt: `${DIALOG} button|Send` },
  bulk: { from: 'thread-list', steps: (d) => [menu(d, 'this channel', CHANNEL), item(d, MANY, `${DIALOG} .select-trigger`)], end: '**Show** says which threads it counts.', endAt: `${DIALOG} .select-trigger|Show` },
  'bulk-threads': { from: 'thread-list', steps: (d) => (mouse(d) ? [{ say: 'Hold `Ctrl` and press this thread.', at: THREAD, done: { seen: '.bulk-bar' } }] : [threadMenu(d), item(d, 'More', `${MENU}|Select`), item(d, 'Select', '.bulk-bar')]), end: 'Pick more, then say here what to do with all.', endAt: '.bulk-bar' },
  'put-away': { from: 'thread-list', steps: (d) => [threadMenu(d)], end: `**${W.closeThread}** puts it away. Nothing of it is lost.`, endAt: `${MENU}|${W.closeThread}` },
  talk: { from: 'thread', steps: () => [], end: 'Press the headphones, then just speak.', endAt: '.app > .chat .talk-button' },
  'talk-setup': { from: 'list', steps: (d) => [...settings(d, 'Setup and health'), ...behind(d, press(d, 'Not on yet', OPENS, `${ROWS}|Talk`))], end: '**Talk** is turned on here, once.', endAt: `${ROWS}|Talk` },
  'add-computer': { from: 'list', steps: (d) => [machines(d), machineTab(d, 'Stats'), press(d, 'Add a computer', '.db-add-computer', `${DIALOG} h2|Add a computer`)], end: 'It says here what to do on the other one.', endAt: `${DIALOG} h2|Add a computer` },
  plan: { from: 'list', steps: (d) => [machines(d), machineTab(d, 'Usage')], end: 'Each account of yours, and what it has left.', endAt: '.machines-panel [role=tab]|Usage' },
  'sign-in': { from: 'project', steps: () => [{ say: 'Write `/` here.', at: COMPOSER, done: { seen: '.slash-item' } }], end: '**/login** signs you in, with a plan or a key.', endAt: '.slash-item|/login', lacks: 'The agent on this computer has no /login. Ask it how to sign in.' },
  load: { from: 'list', steps: (d) => [machines(d), machineTab(d, 'Stats')], end: 'How busy each one is. **Logs** says what happened.', endAt: '.machines-panel [role=tab]|Logs' },
  services: { from: 'list', steps: (d) => [machines(d), machineTab(d, 'Services')], end: 'Press one for its log, Restart and Stop.', endAt: '.machines-panel [role=tab]|Services' },
  terminal: { from: 'list', steps: (d) => [machines(d), machineTab(d, 'Stats')], end: 'This sign opens a shell on that computer.', endAt: '.machines-panel [aria-label^="Terminal on"]' },
  stuck: { from: 'list', steps: (d) => settings(d, 'Setup and health'), end: 'What is orange can be cured here.', endAt: `${PAGE}, h1|Setup and health` },
  'add-phone': { from: 'list', steps: (d) => [...settings(d, 'Devices'), ...behind(d, press(d, 'Add a device', OPENS, 'button|Make a code'))], end: '**Make a code**, and scan it with the phone.', endAt: 'button|Make a code' },
  'open-elsewhere': { from: 'thread-list', steps: (d) => [threadMenu(d), ...more(d, `${MENU}|Open on Another Device`)], end: '**Open on Another Device** lists those that have Vocorum open.', endAt: `${MENU}|Open on Another Device` },
  alerts: { from: 'list', steps: (d) => settings(d, 'Notifications'), end: 'This turns them on, for this device alone.', endAt: '.settings-switch|Push notifications on this device' },
  hold: { from: 'thread', steps: (d) => (mouse(d) ? [] : [menu(d, 'this message', '.app > .chat .message')]), end: 'That is its menu. Nearly everything has one.', endAt: `${MENU}|Reply` },
  quiet: { from: 'thread-list', steps: (d) => [threadMenu(d), item(d, W.mute('Thread'), `${MENU}|For 1 Hour`)], end: 'Say for how long.', endAt: `${MENU}|For 1 Hour` },
  secrets: { from: 'list', steps: (d) => [...settings(d, 'Secrets'), ...behind(d, press(d, 'Add a secret', OPENS, ADDS))], end: 'Name it, paste it, say who may use it, then **Add**.', endAt: ADDS },
  backup: { from: 'list', steps: (d) => settings(d, 'Backup'), end: '**Also in a folder I choose** puts it on a drive too.', endAt: 'label|Also in a folder I choose' },
  'lost-phone': { from: 'list', steps: (d) => [...settings(d, 'Devices'), ...behind(d, that(d, 'the lost one', `${OPENS}[data-check=other-device]`, OUT, NO_OTHER))], end: '**Log Out** signs that device out.', endAt: OUT, lacks: NO_OTHER },
  'every-browser': { from: 'list', steps: (d) => [...settings(d, 'Setup and health'), ...behind(d, press(d, 'Security level', OPENS, PAIRS, NO_PAIRS))], end: '**Ask every browser to pair** closes it. This computer then needs a code too.', lacks: NO_PAIRS, endAt: PAIRS },
  lock: { from: 'list', steps: (d) => settings(d, 'Privacy'), end: 'Say here when it locks.', endAt: 'select[aria-label="Lock Vocorum"]' },
  invite: { from: 'list', steps: (d) => server(d, 'Members'), end: '**Invite** makes a link for them.', endAt: 'button|Invite' },
  share: { from: 'thread-list', steps: (d) => [threadMenu(d), ...more(d, `${MENU}|${SHARE_WITH}`), item(d, SHARE_WITH, `${DIALOG} :is(h1, h2)|Share`)], end: 'Say who, and from where on.', endAt: ['.share-people', `${DIALOG} :is(h1, h2)|Share`] },
  connect: { from: 'list', steps: (d) => [that(d, 'Direct Messages', '.rail-item|Direct Messages', '.dm-new, .dm-start'), press(d, 'New Message', '.dm-new, .dm-start', `button|Connect with Someone`)], end: '**Connect with Someone** makes the link, or takes one.', endAt: 'button|Connect with Someone' },
  pass: { from: 'thread-list', steps: (d) => [threadMenu(d), ...more(d, `${MENU}|Copy Pass`)], end: '**Copy Pass** makes the link for this thread.', endAt: `${MENU}|Copy Pass` },
  move: { from: 'list', steps: (d) => [...settings(d, 'Setup and health'), that(d, 'here for the rest', ['.settings-unfolds', `${OPENS}[data-check=fine]`], `${ROWS}|Move from Discord`)], end: '**Move from Discord** begins here.', lacks: 'Nothing can be brought over here. Your agent knows more.', endAt: `${ROWS}|Move from Discord` },
  jump: { from: 'list', steps: (d) => [mouse(d) ? { say: 'Press `Ctrl+K`.', at: '', done: { seen: '.switcher-item' } } : { say: 'Write a few letters here.', at: '.sidebar input', done: { typed: '.sidebar input' } }], end: (d) => (mouse(d) ? 'A few letters, then `Enter`.' : 'Tap the chat you want.'), endAt: (d) => (mouse(d) ? '.switcher-item' : '.sidebar .channel'), picks: 'touch' },
  find: { from: 'thread', steps: (d) => [searching(d)], end: (d) => `**${mouse(d) ? 'Filters' : 'Search options'}** narrow it: who, where, when.`, endAt: ['.search-panel button|Filters', 'button|Search options'] },
  'search-author': { from: 'thread', steps: (d) => [searching(d), { say: 'Write `from:me` and a word.', at: SEARCH, near: '.search-panel', done: { typed: SEARCH } }], end: 'It finds only what you wrote.', endAt: '.search-panel' },
  bookmark: { from: 'thread', steps: (d) => [menu(d, 'this message', NOT_KEPT, 'No message is here to bookmark.'), { ...item(d, 'Bookmark Message', MENU), done: { gone: MENU } }, ...(mouse(d) ? [] : [that(d, 'the arrow back', '.app > .chat .chat-header .menu', '.inbox-button')]), that(d, 'the inbox', '.inbox-button', INBOX)], end: '**Bookmarks** has it now, until you take it out.', endAt: INBOX },
  remind: { from: 'thread', steps: (d) => [menu(d, 'this message', LAST, 'No message is here yet.'), item(d, 'Create Reminder', `${MENU}|Tomorrow`)], end: 'Say when.', endAt: `${MENU}|Tomorrow` },
  look: { from: 'list', steps: (d) => settings(d, 'Appearance'), end: 'Press a colour. It changes at once.', endAt: '.settings-layer [role=radiogroup], .settings-content [role=radiogroup]' },
  you: { from: 'list', steps: (d) => settings(d, 'My Account'), end: 'Your picture, your name, and your words about you.', endAt: ['.settings-layer [aria-label="Change your picture"]', `${PAGE}, h1|My Account`] },
  keys: { from: 'list', steps: (d) => (mouse(d) ? [{ say: 'Press `Ctrl+/`.', at: '', done: { seen: `${DIALOG} h2|Keyboard shortcuts` } }] : []), end: 'Every key is here.', endAt: `${DIALOG} h2|Keyboard shortcuts` },
  'felt-wrong': { from: 'list', steps: (d) => settings(d, 'Privacy'), end: '**Record how I use the app** must be on for it.', endAt: '.settings-switch|Record how I use the app' },
}
/** The walkthrough of a topic on this device, if there is one: its way may be a finger's or a key's alone. */
export function walkOf(id: string, d: Device): Walk | undefined {
  // Until Talk is on there are no headphones to press: the way is to where it is turned on.
  const w = WALKS[id === 'talk' && !store.data.state?.talk ? 'talk-setup' : id]
  return w && (w.steps(d).length || id === 'talk') ? w : undefined
}

/** A topic without a walkthrough, and why (tests/help.test.ts holds every other to have one). */
export const NO_WALK: Record<string, string> = {
  'voice-point': 'needs pictures of his own and his voice',
  'voice-note': 'would record him',
  jobs: 'the card comes by itself, with a long job',
  ask: 'is a sentence he writes',
  briefing: 'is a sentence he writes',
  leave: 'is a sentence he writes',
  'talk-away': 'only in a call',
  speed: 'only in a call',
  'on-this-computer': 'only under his first voice note',
  'friend-agents': 'on the card of a friend with a Vocorum of his own',
  docked: 'its page leads by itself',
  both: 'only on a server that came from Discord',
}
