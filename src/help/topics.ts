// Help: every topic, once. The page and its walkthroughs (web/src/help), what an agent answers with to "how do I ...",
// and the docs are all made from this list. A title is what a person wants, never our name for it; the name stands beside it.
// No text is over 16 words, and no topic has more than three steps.

import type { IconName } from '../../web/src/icons.tsx'

export type Device = 'computer' | 'touch'
/** The same for both, or what each has of its own: a mouse and keys, or a finger. */
export type Per<T> = T | Record<Device, T>

/** When a step of a walkthrough is done: read from the page, never from a press on "Next". */
export type Done =
  | { typed: string }
  /** It stands there. */
  | { seen: string }
  /** There is one more of them than as the step began. */
  | { more: string }
  /** What stood in this field went out. */
  | { sent: string }

/** `at`: the real control. `near`: what belongs to it, where a press does not end the walkthrough. */
export type WalkStep = { say: string; at: string; near?: string; done: Done }
/** Where it begins: a thread whose agent works, or a channel whose agent waits for a job. Where there is none, it says so and leads there
 *  (web/src/help/Walk.tsx). */
export type Start = 'busy' | 'project'
/** `end`: its last words. Without them it is over with the last step. */
export type Walk = { from: Start; steps: Per<WalkStep[]>; end?: string }

export type Topic = {
  id: string
  title: string
  /** Our name for it, as its controls say it. */
  name: string
  icon: IconName
  /** One sentence: what it does for you. */
  says: string
  steps: Per<string[]>
  /** What people type who look for it, beside the words above. */
  words: string
  /** What must be there first, where that is not so for everybody. */
  needs?: string
  walk?: Walk
}
export type Group = { id: string; title: string; icon: IconName; topics: Topic[] }

const COMPOSER = '.app > .chat .composer'

export const GROUPS: Group[] = [
  { id: 'in-start', title: 'Give an agent work', icon: 'chat', topics: [
    { id: 'first-job', title: 'Give an agent a job', name: 'Thread', icon: 'thread', says: 'Write in a project’s channel. The agent answers in a thread of its own.', words: 'start begin new task ask question prompt chat', steps: ['Open the channel of your project.', 'Write what you want, as you would to a person.', 'Its thread opens. Everything about this job stays there.'],
      walk: {
        from: 'project',
        steps: {
          computer: [
            { say: 'Write here what you want, as you would to a person.', at: COMPOSER, done: { typed: `${COMPOSER} textarea` } },
            { say: 'Press Enter.', at: COMPOSER, done: { sent: `${COMPOSER} textarea` } },
          ],
          touch: [
            { say: 'Write here what you want, as you would to a person.', at: COMPOSER, done: { typed: `${COMPOSER} textarea` } },
            { say: 'Tap Send.', at: `${COMPOSER} .send`, near: COMPOSER, done: { sent: `${COMPOSER} textarea` } },
          ],
        },
        end: 'The agent has it. It answers in a thread.',
      } },
    { id: 'project', title: 'Start a new project', name: 'Create Channel', icon: 'folder', says: 'A folder on your computer and a channel for it, made together.', words: 'new project folder repo code create channel', steps: { computer: ['Press the plus beside your computer’s name.', 'Name it. The line below says which folder.', 'Write the first job into its channel.'], touch: ['Hold your computer’s name and tap Create Channel.', 'Name it. The line below says which folder.', 'Write the first job into its channel.'] } },
    { id: 'files', title: 'Show it a picture or a file', name: 'Attach', icon: 'paperclip', says: 'It sees pictures, films and documents, and can work with them.', words: 'photo screenshot image upload pdf document paste drop camera', steps: { computer: ['Drop it on the chat, or paste it.', 'Say what it is about.', 'Press Enter.'], touch: ['Tap the plus beside the message box.', 'Pick pictures or files.', 'Say what they are about and send.'] } },
    { id: 'voice-note', title: 'Say it instead of typing', name: 'Voice note', icon: 'mic', says: 'Speak a message. The agent reads it as text.', words: 'voice speak dictate record microphone audio talk', steps: { computer: ['Press the microphone in the message box.', 'Speak.', 'Press Enter to send.'], touch: ['Hold the microphone.', 'Speak.', 'Let go to send.'] } },
    { id: 'model', title: 'Pick which AI answers', name: 'Model', icon: 'model', says: 'Each thread can run on another model, and think longer or shorter.', words: 'claude gpt gemini opus sonnet local reasoning effort thinking switch change', steps: { computer: ['Right-click the thread.', 'Choose Model.', 'Pick one. It counts from the agent’s next step.'], touch: ['Hold the thread.', 'Tap Model.', 'Pick one. It counts from the agent’s next step.'] } },
    { id: 'later', title: 'Have it start later by itself', name: 'Scheduled', icon: 'calendar', says: 'Once tomorrow at nine, or every Monday: just ask for it.', words: 'schedule routine cron every day timer remind repeat automatic', steps: ['Ask the agent, with the day and the time.', 'It says when it will start.', 'Agents, Scheduled lists it. Cancel it there.'] },
    { id: 'commands', title: 'See what else it can do', name: 'Commands', icon: 'apps', says: 'Type a slash, and everything it understands is listed.', words: 'slash command list options help', steps: ['Type / in the message box.', 'Go on typing to narrow the list.', 'Press the one you want.'] },
  ] },
  { id: 'in-working', title: 'While it works', icon: 'running', topics: [
    { id: 'queue', title: 'Line up the next job', name: 'Queue', icon: 'queue', says: 'Your message waits until this job is done. Nothing is interrupted.', words: 'after wait later next line order pending',
      steps: {
        computer: ['Write the next job while the agent still works.', 'Press Queue at the end of the message box, or Alt+Enter.', 'It waits on the line above. Move it or take it back there.'],
        touch: ['Write the next job while the agent still works.', 'Hold Send, slide to Queue and let go.', 'It waits on the line above. Move it or take it back there.'],
      },
      walk: {
        from: 'busy',
        steps: {
          computer: [
            { say: 'Write here what it should do next.', at: COMPOSER, done: { typed: `${COMPOSER} textarea` } },
            { say: 'Press Queue. It reads this once it is done.', at: `${COMPOSER} .inline-way[aria-label='Queue']`, near: COMPOSER, done: { more: '.message .queue-tag' } },
            { say: 'It waits here. Press to move it or take it back.', at: '.send-strip .strip-count', done: { seen: '.queue-list' } },
          ],
          touch: [
            { say: 'Write here what it should do next.', at: COMPOSER, done: { typed: `${COMPOSER} textarea` } },
            { say: 'Hold Send.', at: `${COMPOSER} .send`, near: COMPOSER, done: { seen: '.hold-ways:not([data-gone=true]) .hold-way' } },
            { say: 'Slide up to Queue and let go.', at: `.hold-way[data-way='queue']`, near: COMPOSER, done: { more: '.message .queue-tag' } },
            { say: 'It waits here. Tap to move it or take it back.', at: '.send-strip .strip-count', done: { seen: '.queue-list' } },
          ],
        },
        end: 'That is the queue. It starts by itself.',
      } },
    { id: 'add', title: 'Tell it something without stopping it', name: 'Add', icon: 'into', says: 'It reads your message after the step it is on, and works on.', words: 'steer hint while running correct mid', steps: { computer: ['Write it while the agent works.', 'Press Add, or Alt+Shift+Enter.'], touch: ['Write it while the agent works.', 'Hold Send, slide to Add and let go.'] } },
    { id: 'fork', title: 'Ask something on the side', name: 'Fork', icon: 'branch', says: 'A second thread answers, and knows all of this one. This one goes on.', words: 'side question branch copy parallel btw', steps: { computer: ['Write your question while the agent works.', 'Press Fork, or Ctrl+Shift+Enter.', 'The answer comes in a thread of its own.'], touch: ['Write your question while the agent works.', 'Hold Send, slide to Fork and let go.', 'The answer comes in a thread of its own.'] } },
    { id: 'stop', title: 'Stop it', name: 'Stop the Run', icon: 'stop', says: 'It stops at once. What it did so far stays.', words: 'abort cancel kill halt end interrupt wrong', steps: { computer: ['Right-click the thread in the list.', 'Choose Stop the Run.', 'Write what it should do instead.'], touch: ['Hold the thread in the list.', 'Tap Stop the Run.', 'Write what it should do instead.'] } },
    { id: 'watch', title: 'See what it is doing', name: 'Steps', icon: 'feed', says: 'Its thoughts and every step stand in the chat as they happen.', words: 'progress thinking steps tool log output live', steps: ['Open the thread.', 'Press a line of steps to unfold it.'] },
    { id: 'pages', title: 'Open the pages it makes', name: 'Workspace', icon: 'sidebar', says: 'Tables, drawings, whole sites: beside the chat, always the newest version.', words: 'workspace page document site preview artifact html pdf dashboard', steps: ['Ask for a page: “show me that as a table”.', 'Press Open on its card, or the Workspace button at the top.', 'Say what to change. The page follows.'] },
    { id: 'jobs', title: 'See how far a long job is', name: 'Jobs', icon: 'clock', says: 'Downloads, tests and builds show a bar that moves by itself.', words: 'progress bar download percent build how long', steps: ['Look at the card in the chat.', 'Cancel on the card stops the job.'] },
  ] },
  { id: 'in-several', title: 'Several agents', icon: 'robot', topics: [
    { id: 'today', title: 'See what all of them did', name: 'Agents, Today', icon: 'robot', says: 'One line for each thread: what waits for you, failed, runs or is done.', words: 'overview status dashboard all running today list', steps: ['Press the robot.', 'Press a line to open its thread.'] },
    { id: 'answer', title: 'Answer everything that waits for you', name: 'Agents, Waiting', icon: 'todo', says: 'All their questions in one list, answered without opening a thread.', words: 'question approve waiting permission pending decide', steps: ['Press the robot, then Waiting.', 'Answer right there.'] },
    { id: 'give', title: 'Let another agent look at a thread', name: 'Give to My Agent…', icon: 'forward', says: 'Your agent gets the whole thread, and your question about it.', words: 'forward send share move pass context hand second opinion', steps: { computer: ['Right-click the thread and choose Give to My Agent….', 'Pick the agent.', 'Say what it should do and send.'], touch: ['Hold the thread and tap Give to My Agent….', 'Pick the agent.', 'Say what it should do and send.'] } },
    { id: 'ask', title: 'Let agents ask each other', name: 'Linked agents', icon: 'linked', says: 'One agent asks another and gets its answer back, also across computers.', words: 'liaison link agents talk to each other cooperate team delegate', steps: ['Name the other thread: “ask the shop thread how far it is”.', 'A thin line shows the question and the answer.', 'Press the line to read it, or the name to go there.'] },
    { id: 'briefing', title: 'Decide many things in one go', name: 'Briefing', icon: 'check', says: 'One page with what happened and every question. You answer once.', words: 'briefing summary report decisions questions approve pictures', steps: ['Ask for a briefing.', 'Answer on the page, or skip.', 'Press Send once at the end.'] },
    { id: 'bulk', title: 'Do the same to many threads', name: 'Manage Threads', icon: 'threads', says: 'Continue, close or write to all of them at once.', words: 'bulk multiple select all stop continue archive close', steps: { computer: ['Right-click a channel and choose Manage Threads.', 'Choose which: stopped, quiet for a week, or all open.', 'Press Continue, Close or Message….'], touch: ['Hold a channel and tap Manage Threads.', 'Choose which: stopped, quiet for a week, or all open.', 'Tap Continue, Close or Message….'] } },
  ] },
  { id: 'in-talk', title: 'Talk', icon: 'headphones', topics: [
    { id: 'talk', title: 'Speak with an agent', name: 'Talk', icon: 'headphones', says: 'You say it, it answers aloud, and the thread keeps every word.', words: 'voice call speak listen conversation hands free car headphones', steps: ['Open a thread and press the headphones.', 'Just speak. It hears when you are done.', 'Speak again to cut it short.'], needs: 'Turn on Talk once in Settings, Setup and health. English only.' },
    { id: 'talk-away', title: 'Go on talking while you look around', name: 'Talk bubble', icon: 'chat', says: 'The call shrinks to a bubble that you can move anywhere.', words: 'minimise bubble background multitask', steps: ['Press the arrow at the top left of the call.', 'Drag the bubble where you like.', 'Press it for its buttons, once more for the whole call.'] },
    { id: 'speed', title: 'Make the voice faster or slower', name: 'Speed', icon: 'speaker', says: 'Everybody starts at 1x. Yours is kept for the next time.', words: 'speed 1.5x 2x slow fast rate', steps: ['Press the round button with the number, in a call.'] },
    { id: 'on-this-computer', title: 'Turn voice into text without a plan', name: 'Do it on this computer', icon: 'monitor', says: 'Your own computer listens. The sound never leaves it.', words: 'transcribe offline local whisper private speech recognition', steps: ['Send a voice note.', 'Press “Do it on this computer” under it, once.'] },
  ] },
  { id: 'in-computers', title: 'Your computers', icon: 'server', topics: [
    { id: 'add-computer', title: 'Add another computer', name: 'Add a computer', icon: 'monitor', says: 'Its agents join the same app, and yours can work together.', words: 'laptop desktop mac windows linux second machine connect other computer', steps: ['Press the two bars, then Add a computer.', 'Copy the line into a terminal on the other one.', 'Type the code there.'] },
    { id: 'plan', title: 'See what your AI plan has left', name: 'Usage', icon: 'poll', says: 'How full each limit is, and when it starts anew.', words: 'usage limit quota tokens cost claude chatgpt money left reset', steps: ['Press the two bars, then Usage.', 'Press an account to switch or remove it.'] },
    { id: 'load', title: 'See how busy a computer is', name: 'Machines', icon: 'server', says: 'Processor, memory and disk of each, and its log.', words: 'cpu memory disk ram stats log slow', steps: ['Press the two bars.', 'Logs has what happened, in plain lines.'] },
    { id: 'services', title: 'Restart something that runs there', name: 'Services', icon: 'service', says: 'What your agents keep running, with start, stop and its last words.', words: 'service restart systemd daemon server crashed failed', steps: ['Press the two bars, then Services.', 'Press one to see it.', 'Restart it there.'] },
    { id: 'terminal', title: 'Type commands from anywhere', name: 'Terminal', icon: 'terminal', says: 'A real shell of your computer, opened with your passkey.', words: 'shell ssh console command line bash', steps: ['Press the two bars, then the terminal sign on a computer.', 'The first time, press Turn on and use your passkey.', 'Press Open.'] },
  ] },
  { id: 'in-phone', title: 'On the phone', icon: 'handset', topics: [
    { id: 'add-phone', title: 'Use it on your phone', name: 'Add a device', icon: 'qr', says: 'The same chats in your pocket. Start here, go on there.', words: 'iphone ipad android mobile app install qr code pair tablet', steps: ['Open Settings, Devices.', 'Press Add a device.', 'Scan the code with the phone.'], needs: 'The first time, both need Tailscale. The page says how.' },
    { id: 'alerts', title: 'Hear when an agent needs you', name: 'Notifications', icon: 'bell', says: 'One alert for a question or a mention. Tap it to be there.', words: 'push notification alert ping sound vibrate lock screen', steps: ['Open Settings, Notifications, on the phone.', 'Turn on push notifications.'], needs: 'In a phone’s browser, put Vocorum on the Home Screen first.' },
    { id: 'hold', title: 'Find what a finger can do', name: 'Hold', icon: 'handset', says: 'Hold anything for its menu. Swipe a message left to answer it.', words: 'long press swipe gesture menu reply touch', steps: ['Hold a message, a thread or a channel.', 'Swipe a message to the left to reply.', 'Hold Send for more ways to send.'] },
    { id: 'quiet', title: 'Keep a chat quiet', name: 'Mute', icon: 'silent', says: 'For an hour, a day, or until you turn it on again.', words: 'mute silence notification off annoying', steps: { computer: ['Right-click the chat.', 'Choose Mute, and for how long.'], touch: ['Hold the chat.', 'Tap Mute, and for how long.'] } },
  ] },
  { id: 'in-safe', title: 'Keep it safe', icon: 'shield', topics: [
    { id: 'secrets', title: 'Give an agent a password, safely', name: 'Secrets', icon: 'key', says: 'It uses the password without ever seeing it, and it never stands in a chat.', words: 'secret vault api key token password credential env', steps: ['Open Settings, Secrets.', 'Name it, paste it, and choose who may use it.', 'Tell the agent its name.'] },
    { id: 'backup', title: 'Back everything up', name: 'Backup', icon: 'archive', says: 'Every night, by itself. Also to a drive or your cloud folder.', words: 'backup restore copy save lost dropbox icloud drive', steps: ['Open Settings, Backup.', 'Under “Also in a folder I choose”, press Use beside a place.', 'Keep the key somewhere safe.'] },
    { id: 'lost-phone', title: 'Sign out a lost phone', name: 'Devices', icon: 'signout', says: 'It gets nothing new from then on. What it loaded stays on it.', words: 'stolen lost revoke remove device logout session', steps: ['Open Settings, Devices.', 'Press the phone, then Log Out.'] },
    { id: 'lock', title: 'Lock the app with your face', name: 'Lock Vocorum', icon: 'privacy', says: 'Nobody reads your chats on an open phone.', words: 'face id touch id fingerprint windows hello passcode app lock', steps: ['Open Settings, Privacy.', 'At Lock Vocorum, choose when: at once, or after some minutes.'], needs: 'Only in the app, not in a browser.' },
  ] },
  { id: 'in-friends', title: 'With friends', icon: 'members', topics: [
    { id: 'invite', title: 'Invite a friend', name: 'Invite', icon: 'invite', says: 'They see only the servers you put them in.', words: 'invite people user join member link', steps: ['Open Server Settings, Members, of a server for friends.', 'Press Invite, and say for how many.', 'Send them the link.'] },
    { id: 'share', title: 'Let somebody read one chat', name: 'Share with…', icon: 'share', says: 'That one thread and nothing else. End it whenever you like.', words: 'share thread read only link guest view', steps: { computer: ['Right-click the thread.', 'Choose Share with…', 'Say who, and from where on.'], touch: ['Hold the thread and tap More.', 'Tap Share with….', 'Say who, and from where on.'] } },
    { id: 'friend-agents', title: 'Work with a friend’s agents', name: 'Agents', icon: 'linked-friend', says: 'Your agent asks theirs, and both of you see what was said.', words: 'connect friend agent colleague cowork together vocorum other', steps: ['Open your friend’s card and press Agents.', 'Choose Normal or Trusted. It counts for both sides.', 'Add a folder or a chat they may use.'], needs: 'Your hub must have it turned on. Ask your agent to do that.' },
    { id: 'docked', title: 'Write in private', name: 'Docked chats', icon: 'privacy', says: 'Only your devices and theirs can read it. Programs on a computer can too.', words: 'encrypted end to end private secret dm dock', steps: ['In Direct Messages, press the plus beside Docked chats.', 'Make a link and send it.', 'Press Start and compare the code with them.'] },
  ] },
  { id: 'in-discord', title: 'Coming from Discord', icon: 'join', topics: [
    { id: 'move', title: 'Bring your servers along', name: 'Move from Discord', icon: 'download', says: 'Channels, messages and files, copied. Discord stays as it is.', words: 'import migrate discord history export move', steps: ['Open Settings, Setup and health, Move from Discord.', 'Follow the page. It finds your bot, or asks for one.', 'Press Bring it over, or Move.'] },
    { id: 'both', title: 'Use both for a while', name: 'Copy to Discord', icon: 'copy', says: 'What is written here shows there too, until you turn it off.', words: 'mirror bridge sync discord both', steps: ['Open a server’s settings, Overview.', 'Turn on Copy conversations to Discord.'] },
    { id: 'leave', title: 'Take everything with you', name: 'Export', icon: 'external', says: 'All your messages as plain files, whenever you want.', words: 'export leave delete uninstall data json', steps: ['Ask your agent for an export.', 'It says in which folder it is.'] },
  ] },
  { id: 'in-yours', title: 'Find it, make it yours', icon: 'palette', topics: [
    { id: 'jump', title: 'Jump to any chat', name: 'Quick switcher', icon: 'threadCrumb', says: 'A few letters, and you are there.', words: 'find go to channel thread switcher ctrl k open', steps: { computer: ['Press Ctrl+K.', 'Type a few letters.', 'Press Enter.'], touch: ['Open the server and tap Search at the top.', 'Type a few letters.', 'Tap the chat.'] } },
    { id: 'find', title: 'Find something somebody wrote', name: 'Search', icon: 'search', says: 'Every message you may read, also files, links and pictures.', words: 'search find message old history from filter', steps: { computer: ['Open Search at the top right.', 'Type a word.', 'Filters narrow it: who, where, when.'], touch: ['Tap the magnifier at the top of a chat.', 'Type a word.', 'Search options narrow it: who, where, when.'] } },
    { id: 'look', title: 'Change how it looks', name: 'Appearance', icon: 'palette', says: 'Themes, colours, and a picture behind the chat.', words: 'theme dark light colour wallpaper icon accent background', steps: ['Open Settings, Appearance.', 'Press what you like. It changes at once.'] },
    { id: 'keys', title: 'Do it all by keyboard', name: 'Keybinds', icon: 'keyboard', says: 'Every key the app knows, on one card.', words: 'shortcut hotkey keyboard keys', steps: ['Press Ctrl+/ anywhere.'] },
  ] },
]

export const TOPICS = GROUPS.flatMap((g) => g.topics.map((t) => ({ ...t, group: g.id })))
export type Found = (typeof TOPICS)[number]
export const topicOf = (id: string | null) => TOPICS.find((t) => t.id === id)
export const groupOf = (id: string) => GROUPS.find((g) => g.id === id)!
export const forDevice = <T,>(what: Per<T>, device: Device): T => (what && typeof what === 'object' && !Array.isArray(what) && 'computer' in what ? (what as Record<Device, T>)[device] : (what as T))

const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[’']/g, '')
/** Topics for plain words, the best first: a word counts in the title before the name, there before the rest. Little words ("my", "it")
 *  sort but never shut out, so a whole question can be typed. */
export function searchTopics(query: string): Found[] {
  const words = plain(query).split(/[^\p{L}\p{N}/.]+/u).filter(Boolean)
  if (!words.length) return []
  const small = new Set('a an the my me i it its is are to of on in do does how can what with and or for this that be let make'.split(' '))
  const must = words.filter((w) => !small.has(w)), ask = must.length ? must : words
  const starts = (text: string, w: string) => plain(text).split(/[^\p{L}\p{N}/.]+/u).some((one) => one.startsWith(w))
  const worth = (t: Found) => {
    let sum = 0
    for (const w of ask) {
      const n = starts(t.title, w) ? 8 : starts(t.name, w) ? 6 : starts(t.words, w) ? 4 : starts(t.says, w) ? 2 : 0
      if (!n) return 0
      sum += n
    }
    for (const w of words) if (small.has(w) && starts(t.title, w)) sum += 0.5
    return sum
  }
  return TOPICS.map((t, i) => ({ t, i, n: worth(t) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n || a.i - b.i).map((x) => x.t)
}
