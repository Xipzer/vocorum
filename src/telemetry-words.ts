// A control's name in the record is a path of the app's own class names (telemetry.ts); here it gets the words he would
// use for it. Nothing else says what a control is called: a path is never shown.

type Part = { tag: string; classes: string[]; role?: string }
type Word = readonly [selector: string, words: string]

// The control itself, the first that fits: a class or tag of it, after a class of what holds it where that is needed.
const CONTROLS: readonly Word[] = [
  ['rec-trash', 'Delete recording'], ['mic', 'the microphone'], ['send', 'Send'], ['attach', 'Attach'], ['emoji-button', 'Emoji'], ['inline-way', 'a way to send'],
  ['composer textarea', 'the message box'], ['strip-count', 'the queue'], ['job-line', 'a waiting message'], ['camera', 'the camera'], ['attach-tile', 'a photo to attach'],
  ['present-button', 'Jump to present'], ['present-bar button', 'Jump to present'], ['new-bar-jump', 'New messages'], ['new-bar-read', 'Mark as read'],
  ['older', 'Older threads'], ['row-fold', 'Hide older'], ['channel', 'a chat'], ['link-chip', 'linked threads'], ['unreads', 'Unread'], ['rail-item', 'a server'],
  ['user-panel-me', 'the profile'], ['you-settings', 'Settings'], ['inbox-button', 'Inbox'], ['agents-button', 'Agents'], ['machines-button', 'Machines'], ['services-button', 'Services'],
  ['settings-theme', 'a theme'], ['settings-nav-item', 'a page of Settings'], ['settings-phone-row', 'a page of Settings'], ['settings-close', 'Close'], ['panel-close', 'Close'], ['sheet-dismiss', 'Close'],
  ['settings-scrim', 'beside Settings'], ['panel-shield', 'beside a panel'], ['sheet-layer', 'beside a menu'],
  ['media-open', 'a picture'], ['lone-picture', 'a picture'], ['lightbox-stage', 'a picture'], ['voice-play', 'Play'], ['codeblock-copy', 'Copy code'],
  ['steps', 'the steps of a run'], ['step-toggle', 'the steps of a run'], ['relay-toggle', 'a message between agents'], ['message-choice', 'the tick of a message'], ['model-name', 'a model'],
  ['slash-item', 'a command'], ['call-bubble-face', 'the call bubble'], ['chat-title', 'the title of a chat'], ['wsp-title', 'the title of the Workspace'],
  ['select-trigger', 'a list of choices'], ['error-row-acts button', 'a button in an error'],
]
// Where it is, from the inside out.
const PLACES: readonly Word[] = [
  ['composer', 'the message box'], ['composer-box', 'the message box'], ['footer', 'the message box'], ['wait-panel', 'the queue'], ['queue-rows', 'the queue'], ['attach-sheet', 'the photos'],
  ['chat-header', 'the head of a chat'], ['message', 'a message'], ['message-body', 'a message'], ['markdown', 'a message'], ['messages', 'the chat'], ['chat', 'the chat'],
  ['lightbox', 'a picture'], ['pdf-pages', 'a document'], ['workspace-pop', 'the Workspace'], ['wsp-body', 'the Workspace'],
  ['updates-page', 'Updates'], ['settings-group', 'Settings'], ['settings-content', 'Settings'], ['settings-body', 'Settings'], ['settings-layer', 'Settings'], ['settings-scrim', 'Settings'],
  ['commands-list', 'the commands'], ['profile-sheet', 'a profile'], ['self-card', 'the profile'], ['profile-dock', 'a profile'], ['talk-screen', 'a talk'], ['hold-ways', 'the ways to send'],
  ['agents-panel', 'Agents'], ['machines-panel', 'Machines'], ['inbox-panel', 'the Inbox'], ['search-panel', 'Search'], ['threads-popout', 'the threads'], ['threads-modal', 'the threads'],
  ['side-panel', 'a panel'], ['panel-sheet', 'a panel'], ['panel-meta', 'a panel'], ['panel-body', 'a panel'], ['panel-head', 'a panel'], ['sheet', 'a menu'],
  ['window-tools', 'the title bar'], ['titlebar', 'the title bar'], ['user-panel', 'the bar under the list'], ['channel-list', 'the list'], ['rail', 'the servers'], ['sidebar', 'the list'],
]
// What it is by its role or its tag, where the table has no name for it.
const KINDS: Record<string, string> = {
  tab: 'a tab', option: 'a choice', menuitem: 'a menu item', menuitemradio: 'a menu item', menuitemcheckbox: 'a menu item', switch: 'a switch', checkbox: 'a tick', radio: 'a choice', slider: 'a slider',
  button: 'a button', a: 'a link', input: 'a field', textarea: 'a field', select: 'a list of choices', summary: 'a fold', label: 'a choice', img: 'a picture', video: 'a video',
  menu: 'a menu', dialog: 'a window', listbox: 'a list of choices',
}

const parts = (name: string, between: string): Part[] => name.split(between).map((part) => {
  const [head = '', ...rest] = part.split('[')
  const [tag = '', ...classes] = head.split('.')
  return { tag, classes, role: rest.map((r) => /^role=(\w+)\]$/.exec(r)?.[1]).find(Boolean) }
})
const placeOf = (path: Part[]) => {
  for (const part of [...path].reverse()) for (const [name, words] of PLACES) if (part.classes.includes(name)) return words
  return undefined
}
const kindOf = (part: Part) => KINDS[part.role ?? ''] ?? KINDS[part.tag]

/** Whether it is a thing to press, not the ground or the text around it. */
export const isControl = (name = '') => {
  const last = parts(name, ' > ').at(-1)!
  return ['button', 'a', 'input', 'summary', 'label'].includes(last.tag) || Boolean(last.role && last.role in KINDS)
}

// The same few hundred names come thousands of times a day.
const found = new Map<string, string>()
/** What a tap was on: "Send", "a chat", "a button in Settings". */
export function controlWords(name = ''): string {
  let words = found.get(name)
  if (words === undefined) {
    if (found.size > 2000) found.clear()
    found.set(name, (words = wordsFor(name)))
  }
  return words
}
function wordsFor(name: string): string {
  const path = parts(name, ' > '), last = path.at(-1)!
  for (const [selector, words] of CONTROLS) {
    const [own, holder] = selector.split(' ').reverse()
    if ((last.classes.includes(own!) || last.tag === own) && (!holder || path.some((p) => p.classes.includes(holder)))) return words
  }
  const kind = kindOf(last), place = placeOf(path)
  return kind && place && place !== 'a menu' && kind !== place ? `${kind} in ${place}` : (kind ?? place ?? 'the page')
}

/** What was scrolled or typed in: "the chat", "the list". */
export const placeWords = (name = '') => placeOf(parts(name, ' > ')) ?? 'the page'

/** What opened over the page, the uppermost: "a menu", "Settings". */
export const layerWords = (name = '') => {
  const last = parts(name, ' ').at(-1)!
  return placeOf([last]) ?? kindOf(last) ?? 'a window'
}

const VIEWS: Record<string, string> = { home: 'the start page', mentions: 'Mentions', channel: 'a channel', thread: 'a thread', dm: 'a direct message', voice: 'a voice channel', forum: 'a forum', chat: 'a chat' }
/** The kind of page: "a thread", "the Usage page". */
export function viewWords(view = ''): string {
  const [kind = '', page, within] = view.split(':'), rest = within ?? page
  if (kind === 'page' && rest && rest !== 'other') return `the ${rest[0]!.toUpperCase()}${rest.slice(1).replace(/[-_]/g, ' ')} page`
  return rest === 'board' ? 'the Board of a chat' : (VIEWS[kind] ?? 'a page')
}
