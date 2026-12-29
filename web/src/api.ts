import type { FriendJob } from './friends/work.ts'
import type { Schedule as ScheduleReceipt, ScheduledFile } from '../../src/schedule-contract.ts'
import type { ScheduleRequest } from './schedule-receipt.ts'
// Client API + event socket. Cookies carry the device session (same origin).
// In the app the same paths are served by Rust, which signs in with the device key.

import { appCan, connectNativeEvents, freshHub, native, nativeAlertsOn, sendNativeFocus } from './native.ts'
import type { SecretAsk } from '../../src/secret-ask-types.ts'
import { timeZone } from './time-format.ts'
import { view } from './guests/view.ts'
import { waits } from './waited-for.ts'
import type { DeviceLoaded, DeviceUi } from './device-ui.ts'
import type { InboxReceipt } from './receipts.ts'
import type { Job } from './jobs.ts'
import type { Release } from '../../src/release-types.ts'
import type { ReplicaReports } from '../../src/replica-health.ts'
import type { ServerOrder, ServerStep } from '../../src/server-order.ts'
import type { OpenForm } from '../../src/form-types.ts'
import type { OldOpencode } from '../../src/opencode-old.ts'
import { HAND_EVERY_MS } from '../../src/hand.ts'
import { busy } from './busy.ts'
import type { BackupView } from '../../src/night-copy-types.ts'
export type { BackupView } from '../../src/night-copy-types.ts'
import type { BackView } from '../../src/bring-back-types.ts'
export type { BackView } from '../../src/bring-back-types.ts'
import type { LogLine } from './log-lines.ts'
import { keptAnswer } from './kept-answer.ts'
import { StateReader } from './state-reader.ts'
import { eventSequence } from './event-sequence.ts'
import { bytesFrom, whole } from './unreadable-file.ts'
import { WritingOut } from './writing.ts'
import { PARTS_FROM, sendParts } from './upload-parts.ts'
import { DROPPED } from './upload-stop.ts'

// pending: on the hub (imported from Discord) but no device paired yet.
/** The agent that wrote a bot's message when it is not the chat's own (the hub's src/writers.ts): its computer, left out for whoever does not know it, and its thread. */
export type Writer = { machine?: string; thread?: string; friend?: { id: string; name: string; job: string; message?: string } }
export type User = { /** On a message's author only. */ writer?: Writer; /** To the owner: a guest, who reads only what he shares (guests/). */ guest?: boolean; id: string; username: string; global_name?: string | null; bot?: boolean; avatar?: string | null; color?: number | null; /** What they say of themselves (src/bio.ts). */ bio?: string | null; pending?: boolean; /** Pending, and brought from Discord by a mirror: their presence is not known here. */ discord?: boolean }
export type Attachment = { id: string; filename: string; size: number; /** Its colours (16 px, base64 WebP), drawn until it is there; never on a spoiler. */ tint?: string; url: string; proxy_url?: string; content_type?: string; duration_secs?: number; waveform?: string; width?: number | null; height?: number | null; flags?: number; description?: string; spoiler?: boolean; missing?: boolean }
export type EmbedMedia = { url: string; proxy_url?: string; width?: number; height?: number }
export type Embed = {
  type?: string
  title?: string
  description?: string
  url?: string
  color?: number
  timestamp?: string
  fields?: Array<{ name: string; value: string; inline?: boolean }>
  author?: { name: string; url?: string; icon_url?: string; proxy_icon_url?: string }
  footer?: { text: string; icon_url?: string; proxy_icon_url?: string }
  provider?: { name?: string; url?: string }
  image?: EmbedMedia
  thumbnail?: EmbedMedia
  video?: EmbedMedia
}
export type Snapshot = { content: string; timestamp: string; edited_timestamp?: string | null; attachments?: Attachment[]; embeds?: Embed[]; components?: Component[]; flags?: number; type?: number; sticker_items?: StickerItem[] }
export type StickerItem = { id: string; name: string; format_type: number }
export type Poll = {
  question: { text?: string }
  answers: Array<{ answer_id: number; poll_media: { text?: string; emoji?: { id?: string | null; name?: string | null } } }>
  expiry: string | null
  allow_multiselect?: boolean
  results?: { is_finalized: boolean; answer_counts: Array<{ id: number; count: number; me_voted: boolean }> }
}
export type InteractionMeta = { id: string; type: number; name?: string; command_type?: number; user: User }
export type Component = { type: number; [key: string]: any }
export type Reaction = { emoji: string; count: number; me: boolean }
export type Message = {
  delete_revision?: string
  inbox?: InboxReceipt
  origin?: string
  discord_echo?: string
  voice_note?: { duration_secs?: number; attachment_id?: string }
  /** Of a voice note that came with files: which of those after it he tapped while he spoke, from 1, and when. */
  voice_marks?: Array<{ at: number; n: number }>
  /** Its words, which its agent's bot wrote out (spoken-words.tsx): only as it is drawn. */
  heard?: string
  /** Of several taken together and written out once more: those that stand nowhere else in the chat, by their place among them,
   *  from 0. Not there where the hub does not know. */
  unsaid?: Array<{ part: number; writer?: Writer }>
  // Said aloud in a thread's talk and posted by the hub as its person's message (the Talk bot heard it).
  talk?: boolean
  // It took the place of this one: he went on after a pause, and the hub joined the two.
  replaces?: string
  id: string
  channel_id: string
  author: User
  content: string
  timestamp: string
  /** From a friend whose Vocorum could not reach this one: when it was written. `timestamp` is when it came, and orders the chat. */
  written?: string
  edited_timestamp: string | null
  type: number
  flags?: number
  attachments: Attachment[]
  embeds: Embed[]
  components?: Component[]
  message_reference?: { type?: number; message_id?: string; channel_id?: string; guild_id?: string }
  message_snapshots?: Array<{ message: Snapshot }>
  // To a guest: what stood here and is not given to him.
  not_shared?: Array<'files' | 'forward'>
  sticker_items?: StickerItem[]
  poll?: Poll
  mentions?: User[]
  // Discord's mention_everyone: @everyone or @here from someone who may use it. It mentions every reader.
  mention_everyone?: boolean
  // Discord's mention_roles: the roles it mentions. It mentions the readers who hold one.
  mention_roles?: string[]
  call?: { participants: string[]; ended_timestamp?: string | null }
  interaction_metadata?: InteractionMeta
  interaction?: { id: string; type: number; name: string; user: User }
  reactions_summary?: Reaction[]
  pending?: boolean
  local?: boolean // shown the moment it was sent, until the hub's copy replaces it
  local_failed?: string // a send the hub refused, with its reason: the row stays, marked, until he retries or deletes it
  local_final?: boolean // that refusal stands however often it is tried (no permission here): no Retry
  local_waiting?: boolean // kept on this device and not at the hub yet: it goes again by itself, and the row says it is waiting
  nonce?: string // Discord's: the sender's own id for a send, so a send repeated is known as the same one
  local_voice?: { url: string; duration_secs?: number; waveform?: string } // a voice note shown sending: its recording on this device
  private_reply?: boolean // received on the viewer-only path
  pinned?: boolean
  board_carrier?: true // carries the thread's Workspace Board: shown there, not in the chat
  // The agent asked him to look at something it published in the Workspace: the chat draws a card for it.
  workspace?: { item: string; v: number; kind: 'html' | 'doc' | 'site' | 'email'; title: string }
  // Its agent asks for keys: the hub writes this field alone, and the chat draws the card to put them in.
  secret_ask?: SecretAsk
  /** A job of a friend's agent on a computer here (friends/FriendAgents.tsx): the rest of it is in the friend's `work`. */
  friend_job?: Pick<FriendJob, 'id'> & Partial<FriendJob>
  clicked_style?: number // the style of the button last pressed on it (chosen.ts)
}
// A channel as the hub sends it: with the id of its newest message, which the store keeps apart
// from the channel (store.lasts, useLast, useLasts), since it moves with every message anywhere.
// A direct message's newest message, for the Messages list's line under the name (dms.ts lastMessage).
export type DmPreview = { id: string; author_id: string; content: string; attachments: number; /** What its files are, where it has no words. */ carries?: string; /** As in the message's author. */ writer?: Writer; /** A call's line has no words. */ call?: Message['call'] }
export type ThreadCardSummary = { id: string; message_count: number; last_message_id: string | null; count_epoch?: string; count_revision?: number }
// The same goes for a thread's message count and where it is in its life (useMessageCount, useLifecycle).
export type ChannelIn = Channel & {
  last_message_id?: string | null; last_author_id?: string; last_message?: DmPreview | null
  message_count?: number
  // The Hub's order for message_count: a new epoch at each Hub start, and a revision within it. A state says it once (thread_counts).
  count_epoch?: string
  count_revision?: number
  // Threads (hub feature "thread-names").
  lifecycle?: 'live' | 'routine' | 'done' | null
}
export type Channel = {
  /** To a guest: the name its agent is shown by, since no category tells it there. */
  agent_name?: string | null
  id: string
  type: number
  guild_id?: string
  name?: string
  topic?: string | null
  parent_id?: string | null
  position?: number
  /** Kept by this page (store.ts ownRow): its thread is started on a schedule. */
  routine?: boolean
  thread_metadata?: { archived: boolean; locked?: boolean; archive_timestamp?: string; auto_archive_duration?: number }
  owner_id?: string
  // Forums: their tags; posts in a forum: the ids of the tags applied.
  available_tags?: ForumTag[]
  applied_tags?: string[]
  // Who may do what here (type 0 role, 1 member), and what the viewer may do (decimal bits).
  permission_overwrites?: Overwrite[]
  permissions?: string
  // Direct messages (type 1): the other person, or the machine whose agent it is with.
  recipients?: User[]
  machine?: string
  // Why this channel takes no messages (a DM with a machine: agents work in project channels).
  note?: string | null
  // Threads (hub feature "thread-names"): the first title, every title it has had and a line saying
  // what it is for.
  original_title?: string | null
  title_history?: Array<{ name: string; at: string }>
  role_line?: string | null
  /** Its bot says it only reports: an output feed for whoever has not chosen otherwise (store.isOutput). */
  output?: boolean
}
export type ForumTag = { id: string; name: string; moderated: boolean; emoji_id: string | null; emoji_name: string | null }
export type Overwrite = { id: string; type: 0 | 1; allow: string; deny: string }
export type Role = { id: string; name: string; color: number; hoist: boolean; position: number; permissions: string; managed?: boolean; mentionable: boolean }
export type GuildMember = { user_id: string; roles: string[]; nick: string | null; joined_at: string }
export type Privacy = { show_presence: boolean; show_activity: boolean }
// The status a person chose, as Discord's: Online still turns Idle when their devices are away.
export type ChosenStatus = 'online' | 'idle' | 'dnd' | 'invisible'
export type CustomStatus = { text: string; expires_at: number | null }
export type UserStatus = { status: ChosenStatus; custom_status: CustomStatus | null }
export type CommandOption = { name: string; description: string; type: number; required?: boolean; autocomplete?: boolean; choices?: Array<{ name: string; value: string | number }>; options?: CommandOption[] }
export type Command = { id: string; name: string; description: string; options: CommandOption[]; /** The rights it asks for; "0": an administrator's. */ default_member_permissions?: string | null }
// invisible: only ever your own presence; others see you offline.
export type PresenceStatus = 'online' | 'idle' | 'dnd' | 'invisible' | 'offline'
// activity: what a bot is doing now, from its custom status ("Thinking", "Searching the web").
export type Presence = { user_id: string; status: PresenceStatus; /** On Discord, as a machine's bot sees it (X057); missing: offline there or not known. `status` stays Vocorum's own. */ discord_status?: 'online' | 'idle' | 'dnd'; custom_status?: CustomStatus; activity?: string | null; devices?: Array<{ id: string; name: string; channel_id: string | null; visible: boolean }>; machines?: Array<{ machine: string; online: boolean; activity?: string | null }> }
export type NotifyLevel = 'all' | 'mentions' | 'nothing'
export type NotifySetting = { level: NotifyLevel | null; muted_until: number | null }
// hide_muted: guilds whose muted channels leave the sidebar (Discord's hide_muted_channels).
export type NotificationState = { settings: Record<string, NotifySetting>; default_level: NotifyLevel; vapid_public_key: string; push_subscribed: boolean; hide_muted?: string[] }
export type MachineIcon = { avatar: string | null; guild_icon: string | null }
// The hub's schedules, per person: a message posted later, or a reminder about a message
// (or with a note). A reminder that has fired is "done" until it is dismissed.
export type Schedule = { id: string; kind: 'message' | 'reminder'; channel_id: string; message_id: string | null; content: string; files?: ScheduledFile[]; cron: string | null; zone?: string | null; next_at: number | null; status: 'pending' | 'done' | 'failed' | 'cancelled' | 'dismissed'; last_run_at: number | null; last_result?: string | null; created_at: number; message?: { content: string; author: { id: string; username: string; global_name: string | null; bot?: boolean; writer?: Writer } | null } | null }
// Kimaki's own routines on each machine, read-only here (they are edited in Kimaki).
export type Routine = { id: string; prompt: string; title?: string | null; schedule: string; channel_id: string | null; thread_id: string | null; agent: string | null; model: string | null; next_run: string | null; status: string | null }
export type MachineRoutines = { machine: string; updated_at?: number; routines: Routine[] }
// Two occurrences can have the same display time and note. Keep the full
// source for comparing a pending action with a subsequent list read.
export type Reminder = { id: string; channel_id: string; message_id: string | null; at: number; note: string | null; due: boolean; message: Schedule['message']; source?: Schedule }
// The occurrence a reminder action was chosen on; a hub refuses another one (409).
export type ScheduleOccurrence = Pick<Schedule, 'status' | 'next_at' | 'last_run_at'>
export const toReminder = (s: Schedule): Reminder => ({ id: s.id, channel_id: s.channel_id, message_id: s.message_id, at: s.next_at ?? s.last_run_at ?? s.created_at, note: s.content || null, due: s.status !== 'pending', message: s.message ?? null, source: s })

// Who is in which voice channel (Discord's voice state); channel_id null once they leave.
export type VoiceState = { guild_id?: string; channel_id: string | null; user_id: string; self_mute?: boolean; self_deaf?: boolean }
// The state as the hub sends it: with everyone's presence, which the store keeps apart from it
// (store.presences, usePresence, usePresences), since it moves whenever anyone's does.
export type HubStateIn = HubState & { /** This device's lines as the state began to be read, each with the number of the last thing said on it. */ lines?: Record<string, number>; presence?: Record<string, Presence>; /** Messages `mentions` has counted that may be told only now. */ mentions_just_counted?: string[]
  /** The Hub's order for every thread's message_count here (src/thread-counts.ts); absent from an older hub, whose rows say it each. */ thread_counts?: { epoch: string; revision: number } }
export type LoginNews = { id: string; provider: string; name: string; machines: string[]; at: number; ends_at?: number; ends_about?: boolean; stays?: boolean }
export type InboxAlerts = { revision: number; keys: string[] }
// none: it never had a computer. setup: its own is being connected, or that stopped half-way. away: none runs now.
export type AgentState = 'none' | 'setup' | 'connected' | 'away'
/** The channel of a thread he was given without it: a name to stand under, never one of `channels` (guests/frames.ts). */
export type Frame = { id: string; guild_id: string; type: number; name: string }
export type HubState = {
  /** Begins from nothing and reads only what the owner shares (R170). Then `frames` holds the channels of single threads. */
  guest?: boolean
  frames?: Frame[]
  // Home #general, where the first machine's agent answers (no channel of its own), and that machine.
  general_agent?: { channel_id: string; machine: string } | null
  /** The only computer of a server, by server; none is said for one with several. */
  guild_machines?: Record<string, string>
  /** The servers no computer of this hub is in (nobody-here.ts). */
  unattended_guilds?: string[]
  /** Whose the categories are that do not say it by their name. */
  category_machines?: Record<string, string>
  /** What the hub runs on, and whether that goes to sleep (the hub's hub-computer.ts). */
  hub_computer?: { kind: 'Mac' | 'PC' | 'computer'; sleeps: boolean }
  /** Whether this hub has an agent (the hub's computers.ts); a hub from before this does not say. */
  agent?: AgentState
  inbox_alerts?: InboxAlerts
  /** To the hub's owner: the logins that ended, or end within a day, where nothing is left to go on with. */
  login_news?: LoginNews[]
  input_guild_id?: string
  history?: { instance: string; versions: Record<string, number> }
  // What this hub can do that an older one cannot (delivery, thread-names, message-nonce).
  features?: string[]
  /** The friends' threads he uses by a pass, by the number they have in his messages (pass-list.ts). */
  passes?: Record<string, { name: string; owner: string; state: string; ends_at: number }>
  // Where Workspace pages and the kit are served from; empty for the hub's own origin.
  workspace_origin?: string
  /** The pages' own address on the private network, for a browser that came over it (page-address.ts). */
  pages_origin?: string
  /** This browser came by the hub's name in Tailscale: the address whose ports answer by that name too (by-name.ts). */
  by_name?: string
  /** The forms agents put beside their threads that still wait for his answers, oldest first (open-forms.ts). */
  forms?: OpenForm[]
  voice_states?: VoiceState[]
  // The Talk bot's user while one is live: a thread can be talked to aloud (the hub's talk rooms).
  talk?: string | null
  machine_icons?: Record<string, MachineIcon>
  // Each machine's own Discord bot (its Kimaki on Discord), by machine.
  machine_bots?: Record<string, { discord_user_id: string; name: string; color?: number | null }>
  notifications?: NotificationState
  // `here`: he sits at the hub's own computer, and nothing stands between this page and the hub. Missing on any other device, and from an older hub.
  device: { id: string; name: string; here?: boolean }
  me: { id: string }
  bot: { id: string }
  guild: { id: string; name: string }
  guilds?: Guild[]
  guildCommands?: Record<string, Command[]>
  channels: Channel[]
  threads: Channel[]
  // Direct messages, as in Discord's READY; absent on a hub without them.
  private_channels?: Channel[]
  users: User[]
  commands: Command[]
  read: Record<string, string>
  mentions?: Record<string, number>
  links?: Record<string, number>
  sessionThreads?: Record<string, string>
  favourites: string[]
  /** The order of this person's servers and their folders; absent on a hub that keeps none. */
  server_order?: ServerOrder
  /** Direct messages this person closed, and when: out of their list until a newer message. */
  closed_dms?: Record<string, number>
  // Threads you are a member of, and those you left (out of the sidebar unless open).
  left_threads?: string[]
  user_aliases?: Record<string, string>
  output?: Record<string, boolean>
  /** How often each tip was shown to him (src/tips.ts); absent from an older hub, and for a guest. */
  tips?: TipCounts
  /** Which parts of the list over the message box he folded or opened (src/open-lists.ts); absent from an older hub, and for a guest. */
  open_lists?: OpenLists
  machines: string[]
  // Several people on one hub: who runs it, roles and members per guild, and this person's privacy.
  hub_owner?: boolean
  /** Told to the owner: whether anything of Discord is on this hub. An older hub does not say. */
  discord?: boolean
  /** To the hub's owner: fewer than two devices have signed in. Missing on an older hub. */
  first_steps?: boolean
  /** To the same: this hub's first device is less than two weeks old. */
  first_days?: boolean
  // His devices that can confirm with a passkey or an app's own key, the last used first; absent from an older hub.
  confirm_on?: Array<{ id: string; name: string }>
  /** He came in by an invite for several, which could not say who comes. */
  nameless?: boolean
  /** To its owner, while it has no agent: the hub's computer as GET /client/setup/machine says it. */
  local_machine?: LocalMachine
  /** The hub makes link previews for messages sent in Vocorum (feature link-previews). */
  link_previews?: boolean
  /** The owner's devices record how he uses the app (told to the owner alone). */
  telemetry?: boolean
  /** The generation his recordings carry: it moves on at an erase, and what was waiting from before is dropped. */
  telemetry_gen?: number
  admin_guild_id?: string
  roles?: Record<string, Role[]>
  members?: Record<string, GuildMember[]>
  privacy?: Privacy
  /** Help stands in the title bar of his computers; absent from an older hub, and for a guest, who cannot change it. */
  help_in_bar?: boolean
  user_status?: UserStatus
  /** To its owner: who else may give orders to the agents here (friends/FullAccess.tsx). */
  full_access?: FullAccess[]
  /** To its owner: the computers he added, and the line that still adds one (AddComputer.tsx). */
  computers?: Computers
  /** Calls in his direct messages (friends/dm-calls.ts). */
  dm_calls?: DmCall[]
}
/** `ringing`: for whom it rings, until `until` (hub time). Nobody in it: it is over. */
export type DmCall = { channel_id: string; by: string; since: number; ringing: string[]; until: number | null; people: { user_id: string; self_mute: boolean; self_deaf: boolean }[] }
/** `devices`: where that person is signed in; 0: not yet. */
export type AddedComputer = { name: string; system: string; at: number; connected: boolean; /** Its notice is not put away yet. */ news: boolean }
export type Computers = { line: { id: string; made_on: string; expires_at: number; /** The computer whose code was right. */ asking: string | null } | null; added: AddedComputer[] }
/** `reach`: other computers can get to the hub. `again`: names of removed ones. `confirm`: a passkey is asked for. */
export type ComputersPage = Computers & { reach: boolean; tailscale: boolean; /** The hub's short address with the line on it, for that computer's browser. */ page?: string | null; again: string[]; confirm: boolean }
export type ComputerLine = { id: string; code: string; unix: string; windows: string; expires_at: number; made: number }
export type FullAccess = { id: string; name: string; devices: number }
export type EndedAccess = {
  id: string; name: string; already: boolean
  steps: { step: 'sign-out' | 'servers' | 'account' | 'runs'; ok: boolean; count?: number; /** Machines that could not be reached. */ failed?: string[] }[]
  /** For how long it can be undone, in ms. */
  undo_ms: number | null
  from_discord: boolean
  /** A guest who came in through Tailscale. */
  tailscale?: boolean
  /** When the hub first saw this access; null: not known. */
  since: number | null
  added: { kind: 'device' | 'code' | 'person' | 'role' | 'bot' | 'routine'; id: string; name: string; guild_id: string | null; at: number }[]
  /** Kinds the hub could not ask for. */
  missing: 'routine'[]
}
export type FoundChannel = { id: string; name: string | null; type: number; parent_id: string | null }
export type SearchResult = { message: Message; channel: FoundChannel; snippet: string | null }
export type SearchWithin = { channel_id: string } | { guild_id: string }
export type SearchOrder = 'newest' | 'oldest' | 'relevance'
export type Mention = { message: Message; channel: FoundChannel; read: boolean }
export type Bookmark = { message: Message; channel: FoundChannel; saved_at: string }
export type LinkKind = 'liaison' | 'friend' | 'spawned' | 'parent' | 'mentions' | 'mentioned'
// The last message between two sessions, one line of it (thread links as <#id>).
export type LinkExchange = { messageId: string; channelId: string; authorId: string; at: string; text: string }
// From a session's request ledger, once agents publish one: an ask of one side waiting on the other.
export type LinkWait = { side: 'here' | 'there'; text: string; since: string }
export type SessionLink = { id: string; kind: LinkKind; /** Of a friend's agent, which has no thread here: `id` is the chat with that friend. */ name?: string; count: number; last: string; messageId: string; messageChannelId: string; out?: string; in?: string; exchange?: LinkExchange; waits?: LinkWait[] }
export type ServiceStatus = 'running' | 'waiting' | 'stopped' | 'failed' | 'restarting' | 'starting'
export type Service = { unit: string; kind: 'service' | 'timer'; description: string; status: ServiceStatus; sub: string; pid: number | null; since: string | null; restarts: number; enabled: boolean; transient: boolean; version: string | null; next: string | null; threads: string[]; agents?: string[]; timer: string | null; runs: string | null; schedule?: string | null; hours?: { cron: string; zone: string }; lastRun?: { at: string; ok: boolean; error: string | null } | null; project?: string | null; memory?: number | null; /** The computer a link waits for, while that is off. */ awaits?: string; keeps?: true }
/** What an action on a service did (src/services.ts); a hub that says it also takes `clear`. */
/** Something an agent's command left running on the hub's machine (src/started-programs.ts). */
export type StartedProgram = { id: string; name: string; age: number; memory: number; port: number | null; thread: string | null; /** It can be stopped from here: not the hub, a bot or OpenCode, and not from an older hub. */ stops?: boolean }
/** A service of another machine, as its bot says it: to look at. */
export type MachineService = Pick<Service, 'unit' | 'description' | 'status' | 'since' | 'restarts'> & { memory: number | null; error: string | null }
export type ServiceOutcome = { unit: string; verb: ServiceVerb; status: ServiceStatus | null; at: number; stopped: string | null; since: string | null; ran: number | null }
export type ServiceVerb = 'start' | 'stop' | 'restart' | 'clear'
/** The hub's own computer: the machine by name when its bot said it is this computer, and its memory. A newer hub also says every
 *  machine that is this computer (`here`), and who tells its services (`told`): the hub, or its agent as other machines' do, or on Windows nobody. */
export type ServicesHost = { machine: string | null; memory: number; here?: string[]; told?: 'hub' | 'agent' | null }
// A server's own emoji, stored on the hub (imported from Discord).
export type CustomEmojiInfo = { id: string; name: string; animated: boolean }
export type HubRequest = { id: string; kind: string; summary: string; reason: string; origin: string; route?: string; status: 'pending' | 'approved' | 'denied' | 'failed' | 'expired'; created_at: number; expires_at: number; decided_at?: number | null; result: unknown; undoable?: boolean; /** It ran out while he was away, and he has not put it away yet. */ missed?: boolean }
export type ServiceEvent = { unit: string; at: number; kind: string; detail: string | null }
export type Guild = { id: string; name: string; icon: string | null; owner_id?: string; permissions?: string }
// open: the row an open hub signs this computer's browsers in as, with no pairing.
export type SecretInfo = { name: string; machines: string[]; created_at: number; updated_at: number; last_used: { at: number; machine: string; thread: string } | null }
// app.ui is what the shell would serve its page; loaded is the bundle a page last said it drew (device-ui.ts).
export type { DeviceLoaded, DeviceUi }
/** A "felt wrong" mark as the hub kept it: when, which device, the app and screens it ran, and each gesture's kind, ms to its first change and frames lost (c); a sheet let go of has what it did (s) and what that was decided on (dy, sp, gap, moves). */
export type FeltMark = { at: number; device: string; name: string | null; app: string; ui?: string; events: Array<{ k: string; t: number; ms?: number; c?: number; frames?: number; late?: number; longestMs?: number; hz?: number; s?: string; dy?: number; sp?: number; gap?: number; moves?: number }> }
export type DeviceInfo = { id: string; invited?: string[]; passes?: number; name: string; created_at: number | string; last_seen_at: number | string | null; current: boolean; online: boolean; push: boolean; open?: boolean; kind?: 'web' | 'app'; app?: { version: string; build: string | null; platform: string | null; ui?: DeviceUi | null; at: number }; loaded?: DeviceLoaded; added_on?: string }
export type OpenHere = { from: { name: string; platform: string | null }; url: string; chat_id: string; kind: 'chat' | 'message' | 'item' | 'file'; title: string | null }
export type ConfirmHere = { from: { name: string; platform: string | null }; url: string; kind: 'request' | 'page'; title: string }
export type AskedOn = { id: string; name: string; how: 'shown' | 'alerted' | 'waits' }
export type Me = { user: User; device: { id: string; name: string }; privacy?: Privacy; user_status?: UserStatus }
export type SessionState = 'waiting' | 'failed' | 'busy' | 'done' | 'idle'
export type SessionSummary = {
  activity?: { working: boolean; workers: boolean; background?: number; /** Of what goes on in the background and says when it ends, the last: when, and since when, by one clock, the hub's or its computer's (run-clock.ts). */ endsAt?: number; endsFrom?: number; source: 'agent' | 'signals' | 'stale'; /** Its computer is silent: until here the time of the run is sure (hub clock). */ quietAt?: number; /** It worked when its computer was last heard, too long ago to say more. */ outOfReach?: true; /** Beside that: what it did then, and when that was. Newer hubs say it. */ last?: { did: 'busy' | 'background'; at: number }; ended?: { how: 'finished' | 'stopped' | 'failed' | 'waiting'; at: number } }
  id: string
  title: string
  projectId: string | null
  project: string | null
  machine: string | null
  state: SessionState
  since: string
  lastMessageId: string | null
  runStartedAt?: number | null // source epoch ms; older hubs have no execution clock
  /** This device only: the start as last read, from a lost connection (which leaves `runStartedAt` null) until it is read again. */
  runWas?: number
  /** This device only: nobody vouches any more for its going on. When the hub last said so: from a lost connection, and of what
   *  the app opened on (`kept`), until the hub speaks of it again. */
  asOf?: number
  /** This device only: the app has said meanwhile that the hub is away, so it is shown as this and not as working (unheard.ts). */
  unheard?: true
  /** This device only: what the app opened on, before any word of the hub (kept-fleet.ts). */
  kept?: true
  ask?: { text: string; messageId: string; saidIn?: string; before?: string; choices?: Array<{ customId: string; label: string; style: number }>; openOnly?: boolean }
  lastStep?: string
  error?: string
  /** A failed run its machine will try again by itself (feature session-retrying). */
  retrying?: true
  /** The model its agent runs on, from its bot's own lines; `next`: set by /model, not yet run. */
  model?: ThreadModel
  /** How full its context is, in percent; compacted, until its next run says it anew. */
  context?: number | 'compacted'
}
export type ThreadModel = { id: string; provider?: string; effort?: string; agent?: string; name?: string; next?: true }
// What a thread's agent is doing right now (docs/live-runs.md): an event's reasoning replaces the
// text from `offset` on; the whole state has `offset` 0. `run: null`: no run.
// What goes on in a thread beside its agent (docs/thread-background.md). Times by the hub's clock.
export type BackgroundItem = { id: string; kind: 'shell' | 'task'; title: string; startedAt: number; line?: string; lineAt?: number; /** When it is expected to end. */ endsAt?: number; /** The thread's job it reports to. */ job?: string }
export type ThreadBackground = { items: BackgroundItem[]; opened?: { id: string; command?: string; text: string } }
// What an agent did in a stretch of a thread (docs/thread-steps.md).
export type ThreadStep = { id: string; at: number; line: string; text?: string }
export type ThreadSteps = { steps: ThreadStep[]; next: string | null }
export type ThreadLive =
  | { thread_id: string; run: string; seq: number; reasoning: { block: string; offset: number; text: string } | null; tools: Array<{ id: string; name: string; title: string | null; status: 'running' | 'done' | 'failed'; progress: string | null }> }
  | { thread_id: string; run: null }
export type ChannelConversation = { machine: string; state: 'here'; on: boolean } | { machine: string; state: 'away' | 'old'; on: null } | { machine: null }
// features: what its machine side can do ('projects': New project and Add existing folders).
export type MachineSummary = { name: string; registration_id?: string; online: boolean | null; /** Why it is away, null: not known; and when it was heard last. */ away?: { why: 'asleep' | 'stopped' | null; since: number | null }; waiting: number; running: number; failed: number; features?: string[]; /** Where it can be a new channel's agent, also while it is away: to the hub's owner alone. */ agent_guilds?: string[]; /** And where a new channel would bring it in: no agent is there yet. */ agent_joins?: string[] }
// A new channel's agent (channel-agent.ts): the folder it works in, and what the hub saw of it.
export type AgentFolder = { new: string } | { path: string }
type Opens = { channel_id: string; guild_id: string | null; how?: 'around' | 'in' }
export type FolderLook = { directory: string; state: 'free' | 'there' | 'file'; inside: string | null; free?: string; people: string[]; readers: string[]; channels: Opens[]; holds: Opens[]; copied: { channel_id: string; name: string | null; readers: string[] } | null }
export type NewAgent = { machine: string; registration: string | undefined; folder: AgentFolder; seen: { people: string[]; readers: string[]; channels: string[]; holds: string[]; copied: string[] } }
// A machine's projects folder, its connected projects, and its project-like folders not yet connected
// (null while the machine is still looking). Paths with ~ for home.
export type ProjectFolder = { path: string; name: string; kind: 'git' | 'package' | 'other'; under_root: boolean }
export type MachineProjects = { registration_id?: string; root: { path: string; how: string } | null; projects: Array<{ channel_id: string; name: string; directory: string }>; candidates: ProjectFolder[] | null }
export type ProjectMachine = { machine: string; registration: string | undefined }
type ProjectResult = { registration_id?: string; channel_id: string; directory: string }

// Pin every operation to the same registration, including folder scans.
// A missing echo can mean the hub changed during this form's lifetime.
async function projectRequest<T extends MachineProjects | ProjectResult>({ machine, registration }: ProjectMachine, body?: { name: string } | { path: string; move: boolean }): Promise<T> {
  const path = `/client/machines/${encodeURIComponent(machine)}/projects`
  const result = body
    ? await call<T>(path + ('path' in body ? '/connect' : ''), { method: 'POST', json: { ...body, expected_registration: registration }, limit: 600_000 })
    : await call<T>(path + (registration ? `?expected_registration=${encodeURIComponent(registration)}` : ''))
  if (result?.registration_id !== registration) throw new ApiError(409, 'The computer changed.', 'registration-changed')
  return result
}
export type InteractionResult = { interactionId: string; acknowledged: boolean; type: number | null; data: any }
/** What a bot answered to a press or a command he gave outside its chat, where nothing else would say that it did not. */
export async function botAnswered(asked: Promise<InteractionResult>): Promise<InteractionResult> {
  const result = await asked
  if (result?.acknowledged === false) throw new Error('The bot did not answer.')
  return result
}

export type HubUpdate = {
  mode: 'off' | 'notify' | 'auto'
  // With mode auto: a version is installed as soon as it is ready, also while agents are working.
  whileBusy?: boolean
  // With mode auto: until when the hub starts no install by itself (wall time, ms). A hub from before this does not say.
  kept_until?: number | null
  // His press waits there: until a call is over (a restart cuts it), or the update before it. A hub from before this refuses it.
  waits?: 'call' | 'update' | null
  checked: { supported: false; reason: string } | { supported: true; current: Release; target?: string | null; checked_at: number; available: Release[]; blocked: string | null } | null
  run: { to?: string; status: 'running' | 'done' | 'failed'; step: string; error: string | null; started_at: number; finished_at: number | null } | null
  // The agent on the hub's computer still runs the programs of the version before; null or absent: it does not.
  // since: they are downloaded and wait until the agent works on nothing (wall time, ms).
  agent?: { machine: string; state: 'waiting' | 'working' | 'failed'; since?: number } | null
  // Where an update's new screens show: browser pages at once; the apps with their own next
  // update, or the next time they open when this hub serves signed UI bundles.
  // screens: whether those of the version it runs are out for the apps, on their way, or not to come. An older hub does not say.
  reach?: { pages: true; apps: 'bundles' | 'next-app-update'; ui?: { seq: number; commit: string; /** The oldest app that can run it. */ least?: string }; screens?: 'out' | 'coming' | 'none' }
}

const LOST = "Can't reach the hub. Check the connection and try again."
/** A code for someone's next device. `ways`: how that device gets in with it, as Add a device shows it (the link is the
 *  hub's setup page, for the app's camera and for any browser); null: only this computer reaches the hub. */
export type CodeWays = { hub: { name: string; short: string }; link: string }
export type SignInCode = { code: string; expires_at: number; ways?: CodeWays | null; /** Names it, and opens nothing. */ id?: string }
/** What the hub says of a code: never the code. */
export type MadeCode = { id: string; until: number; places: number; taken: Array<{ id: string; name: string }>; open?: boolean }

/** A chat that was deleted, as the hub tells its owner of one he asks for (src/gone-chats.ts). */
export type GoneChat = { type: number; parent_id: string | null; guild_id: string | null; at: string }

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    // Why the hub refused, as a code, when its answer names one.
    readonly reason?: string,
    // The hub's whole answer, when it was JSON.
    readonly body?: unknown,
    // What was not done, for who has no words of his own for it (not-done.ts).
    public notDone?: string,
  ) {
    super(message)
  }
  /** What answered in the hub's place says of why (why-away.ts). */
  why: string | null = null
}

/** How much of a file the app is handed at a time (see `upload`): also how finely it can say how far it has gone. */
const UPLOAD_PIECE = 1024 * 1024

import { itsTurn } from './chat-first.ts'
import { askedAhead } from './ahead.ts'
import { heldAnswer, hold, holds, textOf, unpacked, unread, withThese } from './held-answers.ts'
import { CUT, withChanges } from '../../src/changes.ts'
import { heardHubTime } from './hub-clock.ts'
import { currentInput, refusedInput, writer } from './input-owner.ts'
import { UNSURE } from './failure.ts'
import { notDone } from './not-done.ts'
import { ASKED_AGAIN, attempted, PRESS_WAIT_MS, repeated, sentOnce } from './writes.ts'
/** Kept on the device, a reaction goes by itself for so long (outbox.ts). After that it would come as a surprise. */
export const REACTION_WAITS_MS = 86_400_000
import { guestOrNothing } from './guests/unclear.ts'
import { loadFailed, loadWaited, type LoadCause } from './load-record.ts'
import type { OpenList, OpenLists } from '../../src/open-lists.ts'
import type { Tip, TipCounts } from '../../src/tips.ts'

// The hub has just answered a request of this page: who waits for the hub hears it (a file that could
// not go up, draft.ts). The connection's own return is heard elsewhere (the `online` event, the events
// socket); this is for a hub that never left the socket and now answers again.
const answered = new Set<(asked: number) => void>()

// This page belongs to an account that is no longer the one signed in here (another tab took its place): the hub takes
// nothing from it any more. Said where he pressed, and once for the page, with the way on (store.ts). 412, not the hub's 409:
// that one says at many calls that the thing itself is otherwise (already sent, a name that is taken), and the page reads anew.
const OTHER_ACCOUNT = 'Another account is signed in here now.'
const outlived = new Set<(words: string) => void>()
export const onOutlived = (listener: (words: string) => void) => void outlived.add(listener)
function otherAccount() {
  for (const heard of outlived) heard(OTHER_ACCOUNT)
  return new ApiError(412, OTHER_ACCOUNT, 'other-account')
}
// A change got no answer: it may have been made. Who asked puts back what was there before, so what the hub has is read.
const unsure = new Set<() => void>()
export const onUnsure = (listener: () => void) => void unsure.add(listener)
/** `asked`: when what is answered went out, on the page's clock. */
export function onAnswered(listener: (asked: number) => void) {
  answered.add(listener)
  return () => void answered.delete(listener)
}

// A change the hub took no notice of for this long: the connection died without a word. A `limit` of its own is for
// work that rightly takes longer; a transfer or a send ends by its own `signal`.
const CHANGE_MS = 60_000

type Asks = RequestInit & { json?: unknown; limit?: number; /** The first of the answer is here. */ began?: () => void; /** A read that is to say at once whether the hub answers. */ once?: boolean }
const inTurn = new Map<string, Promise<unknown>>()
export function call<T>(path: string, { limit = CHANGE_MS, once, ...init }: Asks = {}, expectedStatus?: number): Promise<T> {
  const changes = init.method && !['GET', 'HEAD'].includes(init.method)
  if (!changes) {
    const turn = once ? undefined : itsTurn(path), asker = writer(), go = () => read<T>(path, { ...init, once }, expectedStatus), key = `${asker} ${path}`
    if (!turn) return go()
    // Asked again before it went (by a part as it is drawn, and as the line greets the page): one answer is for both.
    const plain = !Object.keys(init).length && expectedStatus === undefined, same = plain ? inTurn.get(key) : undefined
    if (same) return same as Promise<T>
    const asked = turn.then(() => {
      if (inTurn.get(key) === asked) inTurn.delete(key)
      // Somebody else signed in while it waited: their answer is not for who asked.
      if (asker && (writer() !== asker || !currentInput())) throw new ApiError(0, LOST)
      return go()
    })
    if (plain) inTurn.set(key, asked)
    return asked
  }
  const asked = !init.signal && !init.keepalive ? within(limit, (signal) => ask<T>(path, { ...init, signal }, expectedStatus), undefined, UNSURE) : ask<T>(path, init, expectedStatus)
  return asked.catch((error) => {
    if (error instanceof ApiError) error.notDone ??= notDone(init.method!, path)
    if (error instanceof ApiError && error.message === UNSURE) for (const heard of unsure) heard()
    throw error
  })
}

// A question that nothing at all has come back to for this long, though the hub is in reach: it, or its answer, is lost.
// `patiently` asks once more, and then says so with its Retry. What had begun to come may take as long as it needs; an app
// hands on an answer only once it is whole, so there it is given longer.
const NO_WORD_MS = native ? 90_000 : 45_000

// A question on its way as the line is lost (Wi-Fi to 5G) may never be answered, nor fail. Reads that still stand once
// the hub is back in reach are asked again there, for the same caller and account. Never a change: it can have been done.
type Standing = { old: boolean; at: number; line: AbortController }
const standing = new Set<Standing>()
export const lineLost = () => { for (const one of standing) one.old = true }
export const lineBack = () => {
  for (const one of [...standing]) if (one.old) one.line.abort()
  for (const go of [...between]) go()
}
// The hub answered after a silence, its events not there yet: what went out well before the question it answers did so on the
// dead line. What went out with it is on its way on a slow one, and asked again it would only come later.
const STANDS_MS = 1000
export const lineHeard = (asked: number) => {
  for (const one of standing) one.old ||= asked - one.at > STANDS_MS
  lineBack()
}
// Reads that pause before the next try (see `patiently`). With the hub back they go at once: after a restart they sat out
// the rest of a pause that had grown to 4 s, though everything else was there again.
const between = new Set<() => void>()

// The app around the page has one line to the hub. A big answer fills it, a small question beside that gets no further for
// some seconds, and the app answers it itself: no connection (502). So does what stands before the hub as it restarts.
const noConnection = (error: unknown) => error instanceof ApiError && [502, 503, 504].includes(error.status) && (error.reason === 'no-connection' || (!error.reason && error.message === LOST))
// hub-away.ts, which knows whether the hub is out of reach. As long as it is not, such a read is only waiting for its turn.
let away = () => true, eventsGone = () => false
export const awayBy = (by: () => boolean, gone = eventsGone) => { away = by; eventsGone = gone }
const causeOf = (error: unknown): LoadCause => {
  const status = error instanceof ApiError ? error.status : 0
  return status === 0 || noConnection(error) ? (away() ? 'away' : status ? 'line' : 'cut') : status >= 500 ? 'hub' : 'refused'
}
const TURN_MS = [500, 1000, 2000, 4000], PATIENCE_MS = 180_000
/** After `ms`, as `signal` ends it, or as the hub is back: then true. */
const pause = (ms: number, signal: AbortSignal | null | undefined) => new Promise<boolean>((done) => {
  const over = (back: boolean) => { clearTimeout(timer); signal?.removeEventListener('abort', end); between.delete(go); done(back) }
  const end = () => over(false), go = () => over(true), timer = setTimeout(end, ms)
  signal?.addEventListener('abort', end, { once: true })
  between.add(go)
})
// The answer did not come, or not to its end: the browser's own error for a file, status 0 for what `ask` reads.
const brokeOff = (error: unknown) => error instanceof ApiError ? error.status === 0 : error instanceof TypeError
/** Asks until there is an answer, or the hub is out of reach; once more where an answer broke off. For what may be asked
 *  twice, by the same account. */
async function patiently<T>(ask: () => Promise<T>, signal?: AbortSignal | null): Promise<T> {
  const asker = writer(), until = Date.now() + PATIENCE_MS, began = performance.now()
  let broke = false
  for (let n = 0, turn = 0; ; n++) {
    try {
      const found = await ask()
      if (n) loadWaited(broke ? 'cut' : 'line', began, n + 1)
      return found
    } catch (error) {
      const over = () => signal?.aborted || away() || Date.now() > until
      // A browser has the same words for a hub that refuses, as one that starts does: with its events gone too, it is that.
      const again = noConnection(error) || (brokeOff(error) && (!broke || eventsGone()))
      if (brokeOff(error)) broke = true
      if (again && !over()) {
        turn = (await pause(TURN_MS[Math.min(turn, TURN_MS.length - 1)]!, signal)) ? 0 : turn + 1
        if (!over() && writer() === asker && (!asker || currentInput())) continue
      }
      if (!signal?.aborted) loadFailed(causeOf(error), began, n + 1)
      throw error
    }
  }
}
const fileOnce = async (url: string, init: RequestInit) => {
  const response = await fetch(url, { credentials: 'same-origin', ...init })
  if (![502, 503, 504].includes(response.status)) return response
  // The app's own answer in the hub's place says so by a header, in whatever words.
  if (response.headers.get('x-vocorum-app') === 'no-connection') throw new ApiError(response.status, LOST, 'no-connection')
  const said = await response.clone().text().catch(() => '')
  try { answer(response.status, false, said) } catch (error) { if (noConnection(error)) throw error }
  return response
}
/** A file of the hub's, asked for as `fetch` does. */
export const fetchFile = (url: string, init: RequestInit = {}) => patiently(() => fileOnce(url, init), init.signal)
/** The files this device keeps whole (kept-previews.ts), by the hub's address of each. */
type KeptFiles = { read: (url: string) => Promise<Blob | null>; /** Without its bytes it is asked for, once nothing else goes on. */ keep: (url: string, whole?: Blob) => void }
export let keptFiles: KeptFiles = { read: async () => null, keep: () => {} }
export const filesKeptBy = (by: KeptFiles) => { keptFiles = by }
/** The same with all its bytes here, for who reads it whole: asked for once more where they broke off. With no hub in reach it is
 *  what this device keeps of it. */
export const wholeFile = (url: string, init: RequestInit = {}) => patiently(async () => {
  const response = await fileOnce(url, init).catch(async (error) => {
    const kept = !init.signal?.aborted && (await keptFiles.read(url))
    if (kept) return new Response(kept)
    throw error
  })
  if (!response.ok) return response
  const whole = await response.blob()
  if (response.url) keptFiles.keep(url, whole)
  return new Response(whole, response)
}, init.signal)

const read = <T>(path: string, { once, ...init }: Omit<Asks, 'limit'>, expectedStatus?: number): Promise<T> =>
  once ? standingRead<T>(path, init, expectedStatus) : patiently(() => standingRead<T>(path, init, expectedStatus), init.signal)
async function standingRead<T>(path: string, { signal, ...init }: Omit<Asks, 'limit' | 'once'>, expectedStatus?: number): Promise<T> {
  const asker = writer()
  for (;;) {
    const one: Standing = { old: false, at: performance.now(), line: new AbortController() }, end = () => one.line.abort()
    let silent = false, late: ReturnType<typeof setTimeout> | undefined
    // A phone that slept through the limit wakes with it past: the read gets it once more, as in `within`.
    const wait = (slept = false) => {
      const due = Date.now() + NO_WORD_MS
      late = setTimeout(() => { if (!slept && Date.now() - due > 5_000) return wait(true); silent = true; end() }, NO_WORD_MS)
    }
    wait()
    if (signal?.aborted) end()
    signal?.addEventListener('abort', end, { once: true })
    standing.add(one)
    try { return await ask<T>(path, { ...init, signal: one.line.signal, began: () => { clearTimeout(late); init.began?.() } }, expectedStatus) }
    catch (error) {
      if (silent || signal?.aborted || !one.line.signal.aborted) throw error
      // Somebody else signed in meanwhile, here or in another window: their answer is not for this page.
      if (writer() !== asker || (asker && !currentInput())) throw error
    }
    finally { clearTimeout(late); standing.delete(one); signal?.removeEventListener('abort', end) }
  }
}

// A form as its bytes. Its file could be read a moment ago (whole): where it cannot now, storage has just been ended
// under it (device-db.ts), and what holds it takes it from the device at the next try.
async function bytesOf(form: FormData) {
  const encoded = new Response(form)
  return { type: encoded.headers.get('content-type')!, bytes: await encoded.arrayBuffer().catch(() => { throw new ApiError(0, LOST) }) }
}

// An app before 0.2.107 hands an answer on as it came and does not ask for a packed one (src/http.ts): the page does both.
// Until an answer that came whole cannot be unpacked: from then on this page takes them as they are.
let unpacks = native && typeof DecompressionStream !== 'undefined'

// What is asked of the hub and not answered yet. A file that comes in parts lets it go first (arrival.ts), each question for
// so long: one whose answer is lost held back every next part anew.
export const FIRST_MS = 3000
// The browser's line to the hub, asked for a sign of life while a question stands (connectEvents).
const DOUBTFUL_MS = 500
let doubt: (() => void) | null = null
let open = 0
const quiet = new Set<() => void>()
/** Whether a question waits for its answer, and it is still its turn. */
export const asking = () => open > 0
/** Once nothing waits any more, or after `most` ms. Returns the way to stop waiting. */
export function whenQuiet(done: () => void, most: number) {
  const stop = () => { clearTimeout(timer); quiet.delete(go) }
  const go = () => { stop(); done() }
  const timer = setTimeout(go, most)
  quiet.add(go)
  return stop
}
async function ask<T>(path: string, init: Omit<Asks, 'limit'>, expectedStatus?: number): Promise<T> {
  open++
  let waits = true
  const over = () => { if (waits) { waits = false; if (!--open) for (const go of [...quiet]) go() } }
  const timer = setTimeout(over, FIRST_MS), doubts = setInterval(() => doubt?.(), DOUBTFUL_MS)
  try { return await askNow<T>(path, init, expectedStatus) } finally { clearTimeout(timer); clearInterval(doubts); over() }
}

async function askNow<T>(path: string, { began, ...init }: Omit<Asks, 'limit'>, expectedStatus?: number): Promise<T> {
  const owner = writer()
  const headers = new Headers(init.headers)
  let body = init.body
  if (init.json !== undefined) {
    headers.set('content-type', 'application/json')
    body = JSON.stringify(init.json)
  }
  // The Mac app's web view hands a form that holds a file to the app as an empty body
  // (measured: 0 bytes arrive, where the same form sent as bytes arrives whole). So a
  // form is always sent as bytes, with the boundary from the same encoder.
  if (body instanceof FormData) {
    const encoded = await bytesOf(body)
    headers.set('content-type', encoded.type)
    body = encoded.bytes
  }
  // A dropped connection surfaces as the browser's own words ("Load failed" in Safari,
  // "Failed to fetch" in Chrome); say what it means instead.
  if (writer() && path.startsWith('/client/') && !path.startsWith('/client/auth/') && init.method && !['GET','HEAD'].includes(init.method)) {
    if (!currentInput()) throw otherAccount()
    // Asked for by the account this page had before.
    if (owner !== writer()) throw new ApiError(412, OTHER_ACCOUNT)
    headers.set('x-vocorum-input', writer()!)
  }
  const asksPacked = unpacks
  if (asksPacked) headers.set('x-vocorum-packed', 'gzip')
  const reads = (init.method ?? 'GET') === 'GET', keeps = reads && holds(path), had = keeps ? heldAnswer(path) : undefined
  if (keeps) headers.set('x-vocorum-had', had?.tag ?? '')
  if (had) headers.set('x-vocorum-changes', CUT)
  const lost = () => { throw new ApiError(0, LOST) }
  const send = () => { const at = clocks(); return fetch(path, { ...init, headers, body, credentials: 'same-origin' }).then((r) => { if (r.headers.get('x-vocorum-app') === null) heardHubTime(r.headers.get('date'), since(at)); return r }) }
  const asked = performance.now()
  const response = await (reads ? askedAhead(path, headers, init.signal, send) : send()).catch(lost)
  if (response.ok) for (const heard of answered) heard(asked)
  began?.()
  // The connection can also drop, or the request be ended, part of the way through the answer.
  const kind = response.headers.get('content-type'), same = had && kind === 'application/vnd.vocorum.same', packed = kind?.endsWith('gzip')
  const changed = had && kind?.startsWith('application/vnd.vocorum.changes')
  const came = packed ? await response.arrayBuffer().catch(lost) : await response.text().catch(lost)
  const sent = typeof came === 'string' ? came : await unpacked(came).catch(() => null)
  if (sent === null) {
    unpacks = false
    return asksPacked && (init.method ?? 'GET') === 'GET' ? askNow<T>(path, { began, ...init }, expectedStatus) : lost()
  }
  // Broken off within its headers, which Chromium takes for whole: the hub answers no question with a 200 and no word.
  if (reads && response.status === 200 && !sent && !same) lost()
  // A matching body alone cannot turn an accepted or partial response into a receipt.
  if (response.ok && expectedStatus !== undefined && response.status !== expectedStatus) {
    throw new ApiError(response.status, `Unexpected HTTP ${response.status}`)
  }
  try {
    const before = same || changed ? await textOf(had).catch((e: unknown) => { unread(path); throw e }) : ''
    const text = same ? before : changed ? withChanges(before, JSON.parse(sent)) : sent
    const said = answer<T>(response.status, response.ok, text), tag = keeps && response.status === 200 && response.headers.get('etag')
    if (tag) hold(path, same ? had : changed ? withThese(had, tag, sent, text) : typeof came === 'string' ? { tag, text } : { tag, packed: came }, text.length, owner)
    return said
  } catch (error) {
    // An app may hand on half an answer as if it were whole. A page of HTML is something else in the hub's place.
    if (error instanceof SyntaxError && reads && !sent.trimStart().startsWith('<')) lost()
    if (error instanceof ApiError) error.why = whyNone(response)
    throw error
  }
}

/** Asks the hub something that must come to an end: a request it never answers (the connection died without
 *  a word, a phone's web view was put to sleep with it open) stays open for good, and holds up all that waits
 *  on it. After `ms`, or once `stop` is aborted, it counts as not reached (ApiError 0). `wait`: starts the
 *  limit again, for a transfer that is still moving; with `ms` null there is none until then. `stuck`: for what
 *  goes again by itself, how long it may have stood still once the hub is back (endStuck). */
export function within<T>(ms: number | null, ask: (signal: AbortSignal, wait: (ms: number) => void) => Promise<T>, stop = new AbortController(), words = LOST, stuck?: number): Promise<T> {
  return new Promise((resolve, reject) => {
    let late: number | undefined, look: number | undefined, over = false, moved = clocks()
    const back = () => {
      const at = moved
      window.clearTimeout(look)
      look = window.setTimeout(() => { if (moved === at) stop.abort() }, Math.max(0, stuck! - since(at)))
    }
    const end = () => { over = true; clearTimeout(late); window.clearTimeout(look); onTheirWay.delete(back) }
    const wait = (ms: number, slept = false) => {
      clearTimeout(late)
      if (over) return
      const due = Date.now() + ms
      // A phone that slept through the limit wakes with it past: what was moving gets it once more.
      late = window.setTimeout(() => (!slept && Date.now() - due > 5_000 ? wait(ms, true) : stop.abort()), ms)
    }
    stop.signal.addEventListener('abort', () => { end(); reject(new ApiError(0, words)) }, { once: true })
    if (stuck !== undefined) onTheirWay.add(back)
    if (ms !== null) wait(ms)
    ask(stop.signal, (ms) => { moved = clocks(); wait(ms) }).then(resolve, reject).finally(end)
  })
}
// By both clocks: the page's own stands still while a phone sleeps, and the device's may be set back.
const clocks = () => ({ page: performance.now(), device: Date.now() })
const since = (at: { page: number; device: number }) => Math.max(performance.now() - at.page, Date.now() - at.device)
const onTheirWay = new Set<() => void>()
/** Whether the hub answers, asked in the fewest bytes. A refusal is no such answer, nor is what the app or a proxy says in its
 *  place; a hub of before knows no question of this kind (404), and is there. */
export const hubAnswers = (signal: AbortSignal, asked = performance.now()) => fetch('/client/auth/status', { method: 'HEAD', cache: 'no-store', credentials: 'same-origin', signal })
  .then((r) => {
    const is = r.ok || r.status === 404
    if (is) for (const heard of answered) heard(asked)
    else miss(whyNone(r), asked)
    return is
  }, () => { miss(null, asked, !signal.aborted); return false })
// The hub's own computer answers for its name on a tailnet, and finds nothing where Vocorum listens. Anywhere else a 502 may be
// from a computer between.
const computerAnswers = (r: Response) => r.status === 502 && r.headers.get('x-vocorum-app') === null && typeof location !== 'undefined' && location.hostname.endsWith('.ts.net')
const whyNone = (r: Response) => r.headers.get('x-vocorum-why') ?? (computerAnswers(r) ? 'refused' : null)
const missed = new Set<(said: string | null, took: number, broke: boolean) => void>()
const miss = (said: string | null, asked: number, broke = false) => { for (const heard of missed) heard(said, performance.now() - asked, broke) }
/** Told how each such question ended without an answer: what is known of why, how long it stood, and whether its line broke off
 *  before it was given up here. */
export const onMissed = (tell: (said: string | null, took: number, broke: boolean) => void) => void missed.add(tell)

/** The hub is in reach again. What went out on the line that was lost may never be answered, and had its whole limit
 *  still to wait, with all that he sent after it: one that has stood still ends now, and goes again. */
export const endStuck = () => { for (const back of [...onTheirWay]) back() }

// A file is waited for as long as it moves, however slow the uplink: a long note on a phone's uplink can take
// longer to send than to record. It ends only when nothing has gone for STALL_WAIT, or the hub has not answered
// STORE_WAIT after the last byte (it makes sure of its disk, and converts a note, first). Before the first byte
// (the browser sends six at a time), and where a request cannot say how far it has gone (a body the app takes
// whole), it is given a floor of 2 kB/s.
const STALL_WAIT = 60_000
const STORE_WAIT = 120_000
const unseen = (bytes: number) => STORE_WAIT + Math.min(bytes / 2, 86_400_000)
// How long one may stand still with the hub back in reach: the app and a small file say nothing until a request ends,
// and that is given 10 kB/s.
const stillMs = (bytes: number) => 3_000 + Math.min(bytes, PARTS_FROM) / 10
/** How much longer a transfer may take, having got this far (0 to 1). */
export const movedWait = (part: number) => (part >= 1 ? STORE_WAIT : STALL_WAIT)

// The hub's answer, from its status and text: the parsed body, or the error it names.
function answer<T>(status: number, ok: boolean, text: string): T {
  if (!ok) {
    let message = text, reason: string | undefined, parsed: unknown
    try {
      const body = (parsed = JSON.parse(text)) as { error?: string; message?: string; code?: number; reason?: unknown }
      if (typeof body.reason === 'string') reason = body.reason
      // Discord-style errors carry a message and a code: say what they mean, never the JSON.
      message = status === 403 && (body.code === 50013 || body.code === 50001) ? "You don't have permission to do that here." : (body.error ?? body.message ?? text)
    } catch {
      // Not the hub's: it answers in JSON. This is what stands before it (tailscale serve, a proxy) while
      // it restarts, and its bare code or page of HTML says nothing to a person.
      message = [502, 503, 504].includes(status) ? LOST : ''
    }
    if (reason === 'other-account') {
      refusedInput()
      throw otherAccount()
    }
    // The app around the page, of a change on a line that died: as one that found no answer in its time.
    if (message === UNSURE) throw new ApiError(0, UNSURE)
    throw new ApiError(status, message || `HTTP ${status}`, reason, parsed)
  }
  return (text ? JSON.parse(text) : undefined) as T
}

// A file sent with word of how much of it has gone: fetch cannot tell, a request object can.
function post<T>(path: string, headers: Record<string, string>, body: Blob | ArrayBuffer, progress: (part: number) => void, signal?: AbortSignal, method = 'POST'): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ApiError(0, LOST))
    const x = new XMLHttpRequest()
    signal?.addEventListener('abort', () => x.abort(), { once: true })
    x.open(method, path)
    if (writer()) {
      if (!currentInput()) throw otherAccount()
      x.setRequestHeader('x-vocorum-input', writer()!)
    }
    x.withCredentials = true
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v)
    x.upload.onprogress = (e) => { if (e.lengthComputable && e.total > 0) progress(Math.min(1, e.loaded / e.total)) }
    x.onload = () => { try { resolve(answer<T>(x.status, x.status >= 200 && x.status < 300, x.responseText)) } catch (e) { reject(e) } }
    x.onerror = x.onabort = () => reject(new ApiError(0, LOST))
    x.send(body)
  })
}

// Signed in by an open hub's local access: there is no session to sign out of, it opens again.
export const signedIn = { local: false }

// How this page's line is called in its first question for the state, before it is open (src/held-line.ts): the small script in
// the head may have asked already (public/theme.js). `ahead`: until the page stands, which has the line then.
const LINE = native ? 'app' : (globalThis as { lineName?: string }).lineName ?? crypto.getRandomValues(new Uint32Array(3)).join('-')
let ahead = false
const states = new StateReader(keptAnswer)
const readState = (resume?: boolean, signal?: AbortSignal) => stateFrom(resume, signal).then(guestOrNothing)
const stateFrom = (resume?: boolean, signal?: AbortSignal) => resume === undefined ? call<HubStateIn>('/client/state', { signal })
  : states.read(resume, (since, began) => call('/client/state', { signal, began, headers: { 'x-vocorum-state': since, ...(ahead && { 'x-vocorum-line': LINE }) } }))

export type SetupHealthRow = { id: string; group: 'hub' | 'security' | 'machines' | 'discord'; state: 'done' | 'todo' | 'problem'; title: string; line: string; ignorable?: true; ignored?: true; open?: { section: string; label: string }; run?: { id: 'discord-servers-check'; label: string } | { id: 'discord-server-import'; label: string; server: string } | { id: 'discord-account-confirm'; label: string; account: string } | { id: 'project-new' | 'project-folders'; label: string; machine: string } | { id: 'cure' | 'close-local-access'; label: string; of?: string }; alt?: { id: 'discord-servers-check'; label: string }; root?: { machine: string; path: string }; commands?: string[]; /** The same as `line` in numbers (src/setup-health.ts). */ projects?: { machine: string; path: string | null; connected: number; more: number } }
// What the app is installed from (app-releases.ts downloads): a public file (url), or one the hub
// serves signed in.
export type AppDownload = { platform: string; file: string; url?: string; version?: string; size?: number }
// The hub's own computer as a machine (src/connect-machine.ts).
/** Whether his other devices can connect to this hub (src/reach.ts). */
/** How far Tailscale is on the hub's computer. `sign_in`: its page for that. `phones`: those of the same account. */
export type Tailscale = { /** The hub gets in by itself: nothing to install on its computer. */ own?: true; /** He is in, and his network waits for his yes to this device, on the page at `sign_in`. */ asks?: true; /** Its name there, which its certificate puts into a public list. */ listed?: string; /** Who signed in there, where the hub's devices are on another account. */ other?: string; why?: string; is: 'missing' | 'off' | 'signed-out' | 'on'; account: string | null; sign_in: string | null; phones: string[] }
export type Reach = { /** Missing from an older hub. */ tailscale?: Tailscale | null; state: 'here' | 'opening' | 'open'; network: 'tailscale' | 'wireguard' | null; again: boolean; failed: string | null; browser: string | null }
/** Whether the browser on the hub's computer still opens it with no sign-in, and what the press that ends that needs (src/local-access.ts). */
export type LocalAccess = { state: 'open' | 'closing' | 'closed'; here: boolean; confirm: boolean; restarts: boolean; needs: 'address' | 'network' | 'device' | null; device: { id: string; name: string } | null; opens_at: string | null }
/** Whether the hub's computer can be, and is, kept awake while it is plugged in (the hub's keep-awake.ts). */
export type Awake = { can: boolean; on: boolean; sleeps: boolean }
export type LocalMachine = { /** Its download goes on by itself, and what for it waits. */ waits?: 'net' | 'room'; computer: string; /** Its agent has stopped and starts again at a press, from any of the owner's devices. */ starts?: boolean; /** It ran here before the try that goes on. */ ran?: true; needs: { downloadMb: number; diskMb: number } | null; short?: { freeMb: number; needMb: number } | null; gotMb: number | null; saved?: number | null; ofMb: number; here: boolean; machine: string | null; state: AgentState; byHand: boolean; general: string | null; stage: 'install' | 'setup' | 'start' | 'ready' | 'failed' | null; old?: OldOpencode | null; failed: 'install' | 'setup' | 'start' | null }
/** Moving from Discord (src/discord/move.ts). */
/** A server brought from Discord with a bot of the person's own (src/discord/bring.ts). `closed`: channels the bot may not see. */
/** What did not come over from Discord. `refused`: files that Discord names and does not give out. */
export type Lacks = { messages: number; files: number; refused: number }
export type Bring = { offered: boolean; agent: string | null; stage: 'token' | 'server' | 'ready'; link: string | null; failed: string | null; servers: Array<{ id: string; name: string; icon: string | null; channels: number; people: number | null; written: boolean; closed: string[]; state: 'found' | 'reading' | 'here' | 'stopped'; read?: number; of?: number; left?: number; lacks?: Lacks }> }
export type Move = { here: boolean; computer: string; found: { bot: string; you: string | null; threads: number; keys?: string[]; without?: boolean; servers: Array<{ id: string; name: string; icon: string | null }> } | null; stage: 'look' | 'switch' | 'history' | 'ready' | 'back' | 'failed' | null; failed: string | null; on: boolean; servers: Array<{ id: string; name: string; state: 'step' | 'off' | 'reading' | 'behind' | 'unknown'; read?: number; of?: number; left?: number; lacks?: Lacks }> }
export type SetupHealth = { checked_at: number; servers_checked_at: string | null; rows: SetupHealthRow[] }

/** An answer to a message, for what waits (writes.ts). */
export const pressOn = (on: { channelId: string; messageId?: string }) => `press:${on.channelId}:${on.messageId ?? ''}`

/** Where these are made, which is what waits for the hub. */
export const newPostsIn = (forumId: string) => `/client/channels/${forumId}/threads`
export const newServers = '/client/guilds'
export const newChannelsIn = (guildId: string) => `/client/guilds/${guildId}/channels`
export const threadsFrom = (channelId: string, messageId: string) => `/client/channels/${channelId}/messages/${messageId}/threads`

// The names this page gave each thread: his own, where a rename that waited asks whether somebody gave another.
const named = new Map<string, string[]>()

type SendBody = { content: string; nonce?: string; enforce_nonce?: boolean; attachmentIds?: string[]; descriptions?: Record<string, string>; message_reference?: { message_id: string }; allowed_mentions?: { replied_user: boolean }; voice?: boolean; flags?: number; secret_ok?: boolean }

/** Some of a chat's messages, oldest first, and whether there are more on the side asked for. */
export type Stretch = { messages: Message[]; hasMore: boolean }

export const api = {
  poll: (channel: string, message: string, answers?: number[]) => { const path = `/client/channels/${channel}/messages/${message}/poll`; return answers ? repeated<Poll>(path, { method: 'PUT', json: { answers } }) : call<Poll>(path) },
  /** `reason` 'not-a-member': nobody here has this account any more, nor is the device signed in. A guest who has yet to
   *  enter a code is told the same. */
  status: () => call<{ signedIn: boolean; reason?: string; device: { id: string; name: string } | null; open?: boolean; local?: boolean }>('/client/auth/status'),
  // The hub's own updates (owner only): what is new, install it, and whether it installs by itself.
  hubUpdate: () => call<HubUpdate>('/client/hub/update'),
  hubUpdateCheck: () => call<HubUpdate>('/client/hub/update/check', { method: 'POST', json: {}, limit: 180_000 }),
  hubUpdateInstall: () => call<{ started: boolean }>('/client/hub/update', { method: 'POST', json: {} }),
  agentUpdateNow: () => call<HubUpdate>('/client/hub/update/agent', { method: 'POST', json: {} }),
  hubUpdateMode: (mode: 'notify' | 'auto') => repeated<HubUpdate>('/client/hub/update', { method: 'PUT', json: { mode } }),
  hubUpdateWhileBusy: (whileBusy: boolean) => repeated<HubUpdate>('/client/hub/update', { method: 'PUT', json: { whileBusy } }),
  // A hub set up as open on this computer: no code or passkey.
  openSignIn: () => call('/client/auth/local', { method: 'POST', json: {} }),
  // name: what this device calls itself, used when the code left the name to the device.
  registerOptions: (code: string, name?: string) => call<{ challengeId: string; options: any }>('/client/auth/register/options', { method: 'POST', json: { code, name } }),
  register: (challengeId: string, response: unknown) => call('/client/auth/register/verify', { method: 'POST', json: { challengeId, response } }),
  loginOptions: () => call<{ challengeId: string; options: any }>('/client/auth/login/options', { method: 'POST', json: {} }),
  login: (challengeId: string, response: unknown) => call('/client/auth/login/verify', { method: 'POST', json: { challengeId, response } }),
  logout: () => call('/client/auth/logout', { method: 'POST', json: {} }),
  // In the app, whether this device gets alerts is the app's own to say (it shows them from its own
  // connection, so the hub holds no push subscription for it and says "off" whatever he chose).
  state: (resume?: boolean, signal?: AbortSignal) => (native ? Promise.all([readState(resume, signal), nativeAlertsOn()]).then(([state, on]) => (on === undefined || !state.notifications ? state : { ...state, notifications: { ...state.notifications, push_subscribed: on } })) : readState(resume, signal)),
  /** `read`: how far he has read, 0 for what the hub knows. Where that lies above the newest page, the stretch round it
   *  comes with it. `jobs`: and the jobs whose cards stand on these messages. */
  messages: (channelId: string, before?: string, signal?: AbortSignal, threadCard = false, limit = 50, read?: string, jobs = false) =>
    waits(call<Stretch & { privateReplies?: Message[]; thread_card?: ThreadCardSummary; read_to?: string; history?: NonNullable<HubState['history']>; read?: { id: string; newer: Stretch; older: Stretch; history: NonNullable<HubState['history']>; count?: number }; jobs?: Job[] }>(
      `/client/channels/${channelId}/messages?limit=${limit}${before ? `&before=${before}` : ''}${threadCard ? '&thread_card=1' : ''}${read ? `&read=${read}` : ''}${jobs ? '&jobs=1' : ''}`,
      { signal, ...(threadCard && { cache: 'no-store' }) }, 200), channelId),
  /** Asked by the app itself: nobody waits for it. `after`: the first ones after that message. */
  newest: (channelId: string, limit: number, after?: string) =>
    call<{ messages: Message[]; hasMore: boolean }>(`/client/channels/${channelId}/messages?limit=${limit}${after ? `&after=${after}` : ''}`),
  messagesAfter: (channelId: string, after: string, limit = 100, signal?: AbortSignal) =>
    waits(call<{ messages: Message[]; hasMore: boolean }>(`/client/channels/${channelId}/messages?limit=${limit}&after=${after}`, { signal }), channelId),
  /** How many came after that message. */
  newSince: (channelId: string, after: string) =>
    call<{ count?: number }>(`/client/channels/${channelId}/messages?limit=1&count=1&after=${after}`),
  dismissReply: (channelId: string, id: string) => repeated(`/client/channels/${channelId}/private-replies/${id}`, { method: 'DELETE' }),
  /** `again`: who sends it asks again by himself, and the hub knows its nonce. */
  send: (channelId: string, body: SendBody, signal?: AbortSignal, again = false) =>
    waits(call<Message>(`/client/channels/${channelId}/messages`, { method: 'POST', json: body, signal, ...(again && { headers: ASKED_AGAIN }) })),
  /** The hub sends it by itself once its files are whole (when-uploaded.ts), and once the one `after` names is out. The
   *  message, where it is sent already. */
  sendWhenUploaded: (channelId: string, body: SendBody & { after?: string }, signal?: AbortSignal) =>
    call<Message | { waiting: true }>(`/client/channels/${channelId}/messages/when-uploaded`, { method: 'POST', json: body, signal }),
  notWhenUploaded: (channelId: string, nonce: string, signal?: AbortSignal) =>
    call<void>(`/client/channels/${channelId}/messages/when-uploaded/${nonce}`, { method: 'DELETE', signal }),
  edit: (channelId: string, messageId: string, content: string, edited_timestamp: string | null, secretOk = false) => call<Message>(`/client/channels/${channelId}/messages/${messageId}`, { method: 'PATCH', json: { content, edited_timestamp, ...(secretOk && { secret_ok: true }) } }),
  suppressEmbeds: (channelId: string, message: Message) => sentOnce(`/client/channels/${channelId}/messages/${message.id}`, { method: 'PATCH', json: { suppress_embeds: true, edited_timestamp: message.edited_timestamp ?? null } }),
  remove: (channelId: string, messageId: string) => call(`/client/channels/${channelId}/messages/${messageId}`, { method: 'DELETE' }),
  message: (channelId: string, messageId: string) => call<Message>(`/client/channels/${channelId}/messages/${messageId}`),
  // A separate endpoint keeps older hubs from treating a guarded write as an ordinary delete.
  removeIfUnchanged: (channelId: string, messageId: string, expected: string) =>
    call<void>(`/client/channels/${channelId}/messages/${messageId}/delete-if-unchanged`, { method: 'POST', json: { expected_revision: expected } }, 204),
  // Discord's message forward (message_reference type 1); the hub adds the snapshot.
  forward: (channelId: string, from: { channel_id: string; message_id: string }, receipt: { nonce: string; enforce_nonce: boolean }) =>
    call<Message>(`/client/channels/${channelId}/messages`, { method: 'POST', json: { message_reference: { type: 1, ...from }, ...receipt } }),
  startThread: (channelId: string, messageId: string, name: string) => repeated<Channel>(threadsFrom(channelId, messageId), { method: 'POST', json: { name } }),
  bulkDelete: (channelId: string, ids: readonly string[]) => call<{ deleted_ids: string[] }>(`/client/channels/${channelId}/messages/bulk-delete`, { method: 'POST', json: { message_ids: ids } }),
  /** `gone`: asked before each try, why it is not wanted any more. */
  react: (channelId: string, messageId: string, emoji: string, on: boolean, gone?: () => string | undefined) =>
    repeated(`/client/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`, { method: on ? 'PUT' : 'DELETE' }, { wait: REACTION_WAITS_MS, gone, last: true }),
  reactors: (channelId: string, messageId: string, emoji: string, after?: string, limit = 100) =>
    call<User[]>(`/client/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}?limit=${limit}${after ? `&after=${after}` : ''}`),
  threadLive: (threadId: string) => call<ThreadLive>(`/client/threads/${threadId}/live`),
  threadBackground: (threadId: string, open: string | null) => call<ThreadBackground>(`/client/threads/${threadId}/background${open ? `?${new URLSearchParams({ open })}` : ''}`),
  /** He presses to talk there: Talk gets ready while the microphone still opens. */
  talkSoon: (threadId: string) => call<object>(`/client/threads/${threadId}/talk-soon`, { method: 'POST' }),
  stopBackground: (threadId: string, id: string) => call<{ stopped: boolean }>(`/client/threads/${threadId}/background/${id}/stop`, { method: 'POST' }),
  threadSteps: (threadId: string, range: { after: string; before: string; next?: string }) => call<ThreadSteps>(`/client/threads/${threadId}/steps?${new URLSearchParams(range)}`),
  /** Each open thread's newest message that is not a bot's line about its own state. */
  threadsTouched: () => call<Record<string, string | null>>('/client/threads/touched'),
  /** `was`: the name he changes. One that had to wait for the hub does not take the place of a name given meanwhile.
   *  `undo`: opened again as old as it was, not as if something happened in it now. */
  patchThread: (channelId: string, body: { name?: string; archived?: boolean; undo?: boolean; locked?: boolean; role_line?: string | null }, was?: string) => {
    if (body.name) named.set(channelId, [...(named.get(channelId) ?? []), body.name])
    return repeated<Channel>(`/client/channels/${channelId}`, { method: 'PATCH', json: body }, was === undefined ? {} : { late: () => ({ if_name: [was, ...(named.get(channelId) ?? [])] }) })
  },
  /** `progress`: told the part sent so far, 0 to 1, as it goes. `stop`: ends it early, for one that is begun again by itself. One that has stopped moving
   *  ends by itself, as a hub not reached: never two uploads of one file at once. `parts`: the name this upload goes
   *  on under where it stopped (upload-parts.ts), for a hub that can; `hub`: told its name
   *  there then, how much of it is there and, as it begins, the attachment it will be. */
  /** A file that went up while it lay in the message box, or an upload that was not finished: he took it out again. */
  letGo: (what: { attachment: string } | { upload: string }) => call<void>('attachment' in what ? `/client/uploads/${what.attachment}` : `/client/uploads/parts/${what.upload}`, { method: 'DELETE' }),
  upload: (file: Blob, filename: string, voice?: { durationSecs: number; waveform: string }, progress?: (part: number) => void, stop?: AbortController, parts?: string, hub?: (upload: string, have: number, attachment?: string) => unknown) => within(unseen(file.size), async (signal, wait) => {
    await whole(file, voice ? 'voice note' : 'file')
    const moved = (part: number) => { wait(movedWait(part)); progress?.(part) }
    // Any size: the file is the body, which the hub writes straight to disk. The Mac app's web
    // view drops a Blob body as it drops a form (see call), so the app sends the bytes.
    const headers = { 'content-type': file.type || 'application/octet-stream', 'x-filename': encodeURIComponent(filename) }
    if (parts && (voice || file.size > PARTS_FROM)) return sendParts(file, parts, headers, (path, init, going) => going && !native
      ? post(path, init.headers as Record<string, string>, init.body as ArrayBuffer, going, signal, init.method) : call(path, { ...init, signal }), wait, progress, (upload, have, drop, attachment) => {
      const told = hub?.(upload, have, attachment)
      if (!drop) return
      const now = () => { if (stop?.signal.reason === DROPPED) drop((path, init) => call(path, init)) }
      stop?.signal.aborted ? now() : stop?.signal.addEventListener('abort', now)
      return told
    }, voice)
    // The app's web view hands a body to the app whole, so there a big file goes in pieces, which
    // the app passes to the hub as one request as they arrive: a video of any size never sits in
    // memory, on a phone least of all. A piece that fails ends the upload; the hub keeps nothing.
    if (!voice && file.size > UPLOAD_PIECE && appCan('upload-pieces')) {
      const { id } = await call<{ id: string }>('/app/upload', { method: 'POST', headers, signal })
      try {
        for (let at = 0; at < file.size; at += UPLOAD_PIECE) {
          await call(`/app/upload/${id}`, { method: 'PUT', body: await bytesFrom(file, at, at + UPLOAD_PIECE), signal })
          // The app takes a piece as one leaves, and holds up to three.
          wait(unseen(3 * UPLOAD_PIECE))
          progress?.(Math.min(1, (at + UPLOAD_PIECE) / file.size))
        }
        return await call<Attachment>(`/app/upload/${id}/done`, { method: 'POST', signal })
      } catch (e) {
        void fetch(`/app/upload/${id}`, { method: 'DELETE' }).catch(() => {})
        throw e
      }
    }
    if (!voice && !native) return post<Attachment>('/client/uploads', headers, file, moved, signal)
    if (!voice) return call<Attachment>('/client/uploads', { method: 'POST', headers, body: await bytesFrom(file), signal })
    const form = new FormData()
    form.append('file', file, filename)
    form.append('voice', '1')
    form.append('durationSecs', String(voice.durationSecs))
    form.append('waveform', voice.waveform)
    // The form as bytes, as call sends it. The app's web view hands its requests to the app whole: there it
    // goes as call sends it.
    if (native) return call<Attachment>('/client/uploads', { method: 'POST', body: form, signal })
    const { type, bytes } = await bytesOf(form)
    return post<Attachment>('/client/uploads', { 'content-type': type }, bytes, moved, signal)
  }, stop, LOST, stop && stillMs(file.size)),
  search: (q: string, offset = 0, order: SearchOrder = 'newest', within?: SearchWithin, context = false) => call<{ total: number; total_capped?: boolean; results: SearchResult[] }>(`/client/search?q=${encodeURIComponent(q)}&offset=${offset}&order=${order}${within ? '&' + new URLSearchParams(within) : ''}${context ? '&context=1' : ''}${/(?:before|after|during):/i.test(q) ? '&zone=' + encodeURIComponent(timeZone()) : ''}`),
  links: (channelId: string) => call<{ links: SessionLink[] }>(`/client/channels/${channelId}/links`),
  services: () => call<{ available: boolean; services: Service[]; host?: ServicesHost; replicas?: ReplicaReports }>('/client/services'),
  startedPrograms: () => call<{ programs: StartedProgram[] }>('/client/services/programs'),
  stopPrograms: (ids: string[]) => call<{ results: Array<'stopped' | 'gone' | 'refused' | 'left'>; programs: StartedProgram[] }>('/client/services/programs/stop', { method: 'POST', json: { ids }, limit: 60_000 }),
  serviceEvents: (unit: string) => call<{ events: ServiceEvent[]; usage?: { memory: number | null; cpu: number | null } }>(`/client/services/${encodeURIComponent(unit)}/events`),
  machineServices: (machine: string) => call<{ services: MachineService[] }>(`/client/machines/${encodeURIComponent(machine)}/services`),
  serviceLog: (unit: string) => call<{ lines: LogLine[] }>(`/client/services/${encodeURIComponent(unit)}/log`),
  serviceControl: (unit: string, verb: ServiceVerb) => call<{ services: Service[]; outcome?: ServiceOutcome }>(`/client/services/${encodeURIComponent(unit)}/${verb}`, { method: 'POST', limit: 120_000 }),
  /** `next`: there are older ones, before this one. */
  inbox: (scope?: { channelId: string } | { guildId: string }, { before, through }: { before?: string; /** As far as this one at least. */ through?: string } = {}) => {
    const query = new URLSearchParams({ ...(scope && ('channelId' in scope ? { channel_id: scope.channelId } : { guild_id: scope.guildId })), ...(before && { before }), ...(through && { through }) })
    return call<{ mentions: Mention[]; next?: string; /** Of one chat: the messages its red number counts. */ counted?: string[] }>(`/client/inbox${query.size ? `?${query}` : ''}`)
  },
  // Mentions he dismissed leave his list and counts for good, on every device; restore brings them
  // back (Undo). The answer has the ids touched and the unread mention counts as they are now.
  dismissMentions: (messageIds: string[], restore = false) => repeated<{ message_ids: string[]; mentions: Record<string, number> }>(`/client/mentions/${restore ? 'restore' : 'dismiss'}`, { method: 'POST', json: { message_ids: messageIds } }, { thing: '/client/mentions' }),
  pins: (channelId: string) => call<{ messages: Message[] }>(`/client/channels/${channelId}/pins`),
  // One channel or thread by id: also one no list shows (a test fixture), opened by its link.
  channel: (channelId: string) => call<ChannelIn>(`/client/channels/${channelId}`),
  bookmarks: () => call<{ bookmarks: Bookmark[] }>('/client/bookmarks'),
  /** `undo`: when it had been saved, for one that comes back to its place. */
  bookmark: (channelId: string, messageId: string, on: boolean, undo?: string) => repeated<Bookmark | undefined>(`/client/bookmarks/${channelId}/${messageId}`, { method: on ? 'PUT' : 'DELETE', ...(undo && { json: { undo } }) }),
  /** `undo`: pinned again as it was, with nothing said in the chat. */
  pin: (channelId: string, messageId: string, on: boolean, undo?: true) => repeated(`/client/channels/${channelId}/pins/${messageId}`, { method: on ? 'PUT' : 'DELETE', ...(undo && { json: { undo } }) }),
  overview: (signal?: AbortSignal) => call<{ machines: MachineSummary[]; sessions: SessionSummary[]; server_time_ms?: number }>('/client/overview', { signal }),
  markRead: (read: Record<string, string>, keepalive = false, viewer?: string) => call('/client/read', { method: 'PUT', json: { read, viewer }, keepalive }),
  routines: () => call<{ machines: MachineRoutines[] }>('/client/routines'),
  schedules: () => call<{ schedules: Schedule[] }>('/client/schedules'),
  schedule: (body: ScheduleRequest) => attempted<ScheduleReceipt>('/client/schedules', { kind: 'message', ...body }, { known: 'schedule-attempts', status: 200 }),
  remind: (body: { channel_id: string; message_id?: string | null; at: number; content?: string }) => attempted<Schedule>('/client/schedules', { kind: 'reminder', ...body }, { known: 'schedule-attempts' }),
  forget: (id: string, expectedStatus?: number, expect?: ScheduleOccurrence) => call('/client/schedules/' + id, { method: 'DELETE', ...(expect && { json: { expect } }) }, expectedStatus),
  // New words for a scheduled message; was: the ones he edited, so another device's change is not lost.
  editScheduled: (id: string, content: string, was: string) => call<Schedule>('/client/schedules/' + id, { method: 'PATCH', json: { content, was } }),
  // A scheduled message that failed, sent now or at a time. again: he looked, and it may go although it may have been sent.
  resend: (id: string, at: number | 'now', expect: ScheduleOccurrence, again: boolean) => call<Schedule>('/client/schedules/' + id, { method: 'PATCH', json: { at, expect, ...(again && { may_have_sent: true }) } }),
  /** A reminder that had come or a message that was not sent, dismissed by mistake. */
  undismiss: (id: string) => repeated<Schedule>('/client/schedules/' + id, { method: 'PATCH', json: { undo: true } }),
  snooze: (id: string, at: number, expectedStatus?: number, expect?: ScheduleOccurrence) => call<Schedule>('/client/schedules/' + id, { method: 'PATCH', json: { at, ...(expect && { expect }) } }, expectedStatus),
  dms: () => call<{ channels: ChannelIn[] }>('/client/dms'),
  machineProjects: (target: ProjectMachine) => projectRequest<MachineProjects>(target),
  createProject: (target: ProjectMachine, name: string) => projectRequest<ProjectResult>(target, { name }),
  connectFolder: (target: ProjectMachine, path: string, move: boolean) => projectRequest<ProjectResult>(target, { path, move }),
  openDm: (to: { recipient_id: string } | { machine: string }) => repeated<Channel>('/client/dms', { method: 'POST', json: to }),
  /** By chat: the message from which on it is unread again. */
  markUnread: (unread: Record<string, string>, viewer?: string) => repeated('/client/read', { method: 'PUT', json: { unread, viewer } }, { thing: `unread:${Object.keys(unread).join()}` }),
  setOutput: (channelId: string, output: boolean | null) => repeated(`/client/channels/${channelId}/output`, output === null ? { method: 'DELETE' } : { method: 'PUT', json: { output } }),
  setTips: (on: boolean) => repeated('/client/tips', { method: 'PUT', json: { on } }),
  setOpenList: (list: OpenList, open: boolean) => repeated(`/client/open-lists/${list}`, { method: 'PUT', json: { open } }),
  countTip: (id: Tip, done: boolean) => call(`/client/tips/${id}`, { method: 'POST', json: { done } }),
  notifications: () => call<NotificationState>('/client/notifications'),
  setNotification: (scopeId: string, body: { level?: NotifyLevel | null; muted_until?: number | null }) => repeated(`/client/notifications/${scopeId}`, { method: 'PUT', json: body }),
  setGuildSettings: (guildId: string, body: { hide_muted_channels: boolean }) => repeated(`/client/guilds/${guildId}/settings`, { method: 'PATCH', json: body }),
  pushSubscribe: (subscription: unknown) => call('/client/push', { method: 'PUT', json: subscription }),
  pushUnsubscribe: () => call('/client/push', { method: 'DELETE' }),
  alertArrived: (at: number) => call<void>('/client/push/arrived', { method: 'POST', json: { at } }),
  pushTest: () => call<{ sent: number; failed: number }>('/client/push/test', { method: 'POST' }),
  threadMember: (threadId: string, joined: boolean) => repeated(`/client/channels/${threadId}/thread-members/@me`, { method: joined ? 'PUT' : 'DELETE' }),
  favourite: (channelId: string, on: boolean) => sentOnce(`/client/favourites/${channelId}`, { method: on ? 'PUT' : 'DELETE' }),
  reorderFavourites: (order: string[], previous: string[]) => call<{ favourites: string[] }>('/client/favourites', { method: 'PUT', json: { order, previous } }),
  // Each step stands on the one before it, so none gives way to a later one.
  moveServer: (step: ServerStep) => repeated<ServerOrder>('/client/server-order', { method: 'PATCH', json: step }, { sets: undefined }),
  closeDm: (channelId: string, closed: boolean) => repeated(`/client/closed-dms/${channelId}`, { method: closed ? 'PUT' : 'DELETE' }),
  /** For one that waits for a hub that is away (writes.ts). `gone`: why it is no longer wanted. `seen`: the control as he pressed it. */
  interaction: (body: { channelId: string; messageId?: string } & Record<string, unknown>, { gone, seen }: { gone?: () => string | undefined; seen?: Component } = {}) =>
    attempted<InteractionResult>('/client/interactions', body, { thing: pressOn(body), apart: JSON.stringify([body['customId'], seen]), wait: PRESS_WAIT_MS, gone, ...(seen && { late: () => ({ seen }) }) }),
  // `attempt`: the saved form's identity, the same when he runs it again unchanged after a restart.
  command: (channelId: string, name: string, options: unknown[], attempt?: string) => call<InteractionResult>('/client/commands', { method: 'POST', json: { channelId, name, options, ...(attempt && { attempt }) } }),
  autocomplete: (channelId: string, name: string, options: unknown[], focused: string, signal?: AbortSignal) =>
    call<{ choices: Array<{ name: string; value: string | number }>; /** The bot gave no answer in time: not the same as none to choose from. */ unanswered?: boolean }>('/client/autocomplete', { method: 'POST', json: { channelId, name, options, focused }, signal }),
  me: () => call<Me>('/client/me'),
  /** The hub owner's colour for a machine's name (null: none). */
  machineColor: (machine: string, color: number | null) => repeated<{ machine: string; discord_user_id: string; name: string; color: number | null }>(`/client/machines/${encodeURIComponent(machine)}/color`, { method: 'PUT', json: { color } }),
  patchMe: (body: { global_name?: string | null; color?: number | null; bio?: string | null; show_presence?: boolean; show_activity?: boolean; help_in_bar?: boolean; status?: ChosenStatus; custom_status?: CustomStatus | null }) => repeated<Me>('/client/me', { method: 'PATCH', json: body }),
  setAvatar: (image: Blob | null) => call<Me>('/client/me/avatar', image ? { method: 'PUT', body: image, limit: 180_000 } : { method: 'DELETE' }),
  setLinkPreviews: (on: boolean) => repeated<{ on: boolean }>('/client/link-previews', { method: 'PUT', json: { on } }),
  // How the owner uses the app, recorded to his hub (docs/telemetry.md): his switch, and erasing what was kept.
  setTelemetry: (on: boolean) => repeated<{ on: boolean; gen?: number }>('/client/telemetry/setting', { method: 'PUT', json: { on } }),
  eraseTelemetry: () => call<{ erased: boolean; gen?: number }>('/client/telemetry', { method: 'DELETE' }),
  // His "felt wrong" marks, the latest first: each with the gestures of the seconds before it (telemetry.ts).
  feltMarks: () => call<{ marks: FeltMark[] }>('/client/telemetry/felt'),
  // The Discord copy switch (docs/discord-copy.md): the hub's and each channel's own setting.
  discordCopy: () => call<{ hub: boolean; channels: Record<string, boolean> }>('/client/discord-copy'),
  setDiscordCopy: (scope: string, copy: boolean | null) => call<{ hub: boolean; channels: Record<string, boolean> }>('/client/discord-copy', { method: 'PUT', json: { scope, copy } }),
  devices: () => call<{ devices: DeviceInfo[] }>('/client/devices'),
  renameDevice: (id: string, name: string) => repeated<{ devices: DeviceInfo[] }>(`/client/devices/${id}`, { method: 'PATCH', json: { name } }),
  /** Shows a place in the app (`#/c/…`) on another device of his, as a notice there. reached: that it has Vocorum open. */
  confirmElsewhere: (url: string) => call<{ devices: AskedOn[] }>('/client/confirm/elsewhere', { method: 'POST', json: { url } }),
  confirmOpened: (url: string) => call<{ waited: boolean }>('/client/confirm/opened', { method: 'POST', json: { url } }),
  openOn: (id: string, url: string) => call<{ reached: boolean }>(`/client/devices/${id}/open`, { method: 'POST', json: { url } }),
  declineCall: (channelId: string) => call<void>(`/client/channels/${channelId}/call/decline`, { method: 'POST', json: {} }),
  ringCall: (channelId: string) => call<void>(`/client/channels/${channelId}/call/ring`, { method: 'POST', json: {} }),
  endAccess: (id: string) => call<EndedAccess>(`/client/people/${id}/end`, { method: 'POST', json: {} }),
  undoEndAccess: (id: string) => call<void>(`/client/people/${id}/end/undo`, { method: 'POST', json: {} }),
  removeAdded: (id: string, a: { kind: string; id: string }) => call<void>(`/client/people/${id}/end/remove`, { method: 'POST', json: { kind: a.kind, id: a.id } }),
  revokeDevice: (id: string) => call<{ revoked: string; signed_out: boolean }>(`/client/devices/${id}`, { method: 'DELETE' }),
  newPost: (forumId: string, body: { name: string; content: string; applied_tags?: string[] }, as?: string) => attempted<{ thread: Channel; message: Message }>(newPostsIn(forumId), body, { as }),
  welcome: (userId: string, again = false) => call<SignInCode>(`/client/users/${userId}/welcome`, { method: 'POST', json: { again } }),
  guildEmojis: (id: string, signal?: AbortSignal) => call<CustomEmojiInfo[]>(`/client/guilds/${id}/emojis`, { signal }),
  patchGuild: (id: string, body: { name: string }) => repeated<Guild>(`/client/guilds/${id}`, { method: 'PATCH', json: body }),
  setGuildIcon: (id: string, image: Blob | null) => call<Guild>(`/client/guilds/${id}/icon`, image ? { method: 'PUT', body: image, limit: 180_000 } : { method: 'DELETE' }),
  createServer: (name: string) => attempted<Guild>(newServers, { name }),
  createChannel: (guildId: string, body: { name: string; type?: 0 | 2 | 4 | 5 | 15; topic?: string | null; parent_id?: string | null; position?: number; permission_overwrites?: Overwrite[]; agent?: NewAgent }, begun?: (attempt: string) => void) => attempted<Channel>(newChannelsIn(guildId), body, { begun }),
  setProjectsRoot: (machine: string, path: string) => call<{ root: { path: string } }>(`/client/machines/${encodeURIComponent(machine)}/projects/root`, { method: 'PUT', json: { path }, limit: 60_000 }),
  checkFolder: ({ machine, registration }: ProjectMachine, body: { guild_id: string; parent_id: string | null; permission_overwrites?: Overwrite[]; folder: AgentFolder }) => call<FolderLook>(`/client/machines/${encodeURIComponent(machine)}/projects/check`, { method: 'POST', json: { ...body, expected_registration: registration }, limit: 60_000 }),
  /** One conversation in the channel itself, in place of a thread for each message (src/channel-coordinator.ts). `machine`: whose agent works there. */
  channelConversation: (id: string, on?: boolean) => call<ChannelConversation>(`/client/channels/${id}/coordinator`, on === undefined ? {} : { method: 'PUT', body: JSON.stringify({ on }) }),
  /** Talking aloud on this hub (src/talk-setup.ts): what runs, what could, and the choice. The owner's alone. */
  talkSetup: (strength?: TalkStrength | 'none') => call<TalkSetup>('/client/talk/setup', strength === undefined ? {} : { method: 'PUT', body: JSON.stringify({ strength }) }),
  /** places: it looks for them too, and has them once `looking` is over. */
  backup: (places = false) => call<BackupView>(`/client/backup${places ? '?places' : ''}`),
  // At the hub's own computer, where no device could confirm yet (src/step-up.ts sitsThere).
  keyThere: () => call<{ value: string }>('/client/secrets/backup-key/reveal', { method: 'POST', json: {} }),
  chooseFolderThere: (folder: string) => call<BackupView & { value: string }>('/client/secrets/backup-key', { method: 'PUT', json: { folder } }),
  keyKept: () => call<BackupView>('/client/secrets/backup-key/kept', { method: 'POST' }),
  backUpNow: () => call<BackupView>('/client/backup', { method: 'POST' }),
  chooseBackup: (choice: 'here' | 'off') => call<BackupView>('/client/backup', { method: 'PUT', body: JSON.stringify({ choice }) }),
  /** On a new hub: a backup that takes its place. again: looks once more, for a drive that was put in since. */
  bringBack: (again = false) => call<BackView>(`/client/backup/back${again ? '?again' : ''}`),
  openBack: (folder: string, key: string) => call<BackView>('/client/backup/back', { method: 'POST', body: JSON.stringify({ folder, key }) }),
  startBack: () => call<BackView>('/client/backup/back', { method: 'POST', body: JSON.stringify({ go: true }) }),
  dropBack: () => call<BackView>('/client/backup/back', { method: 'DELETE' }),
  talkVoice: (voice: string) => call<TalkSetup>('/client/talk/setup', { method: 'PUT', body: JSON.stringify({ voice }) }),
  /** Voice notes written out on the hub's own computer (src/voice-notes.ts). `note`: the agent's message that one could not be turned into text. The owner's alone. */
  voiceNotes: (note?: { channel: string; message: string }) => call<VoiceNotesHere>(`/client/voice-notes/setup${note ? `?${new URLSearchParams(note)}` : ''}`),
  extras: () => call<Extra[]>('/client/setup/extras'),
  turnOn: (ids: string[]) => call<Extra[]>('/client/setup/extras', { method: 'POST', body: JSON.stringify({ ids }) }),
  setVoiceNotes: (on: boolean, note?: { channel: string; message: string } | { sound: true }) => call<VoiceNotesHere>('/client/voice-notes/setup', { method: 'PUT', body: JSON.stringify({ on, ...note }) }),
  patchChannel: (id: string, body: { name?: string; topic?: string | null; parent_id?: string | null; position?: number; available_tags?: Array<Partial<ForumTag> & { name: string }>; applied_tags?: string[] }) => call<Channel>(`/client/channels/${id}/settings`, { method: 'PATCH', json: body }),
  reorderChannels: (guildId: string, moves: Array<{ id: string; position?: number; parent_id?: string | null }>) => call<{ channels: Channel[] }>(`/client/guilds/${guildId}/channels`, { method: 'PATCH', json: moves }),
  deleteChannel: (id: string) => call<{ deleted: string }>(`/client/channels/${id}`, { method: 'DELETE' }),
  requests: () => call<{ requests: HubRequest[] }>('/client/requests'),
  approveOptions: (id: string) => call<{ challengeId: string; options: any }>(`/client/requests/${id}/approve/options`, { method: 'POST', json: {} }),
  approve: (id: string, challengeId: string, response: unknown) => call<{ result: unknown }>(`/client/requests/${id}/approve`, { method: 'POST', json: { challengeId, response } }),
  // Settings, Setup and health: the hub owner's checks in plain words (src/setup-health.ts).
  setupHealth: (fresh = false) => call<SetupHealth>(`/client/setup/health${fresh ? '?fresh=1' : ''}`),
  bring: () => call<Bring>('/client/setup/bring'),
  bringToken: (token: string) => call<Bring>('/client/setup/bring', { method: 'POST', json: { token } }),
  bringDone: () => call<Bring>('/client/setup/bring', { method: 'DELETE' }),
  bringServer: (server: string) => call<Bring>(`/client/setup/bring/${server}`, { method: 'POST' }),
  move: () => call<Move>('/client/setup/discord'),
  moveFromDiscord: (copy: boolean) => call<Move>('/client/setup/discord', { method: 'POST', json: { copy } }),
  mendMove: () => call<Move>('/client/setup/discord', { method: 'PATCH', json: {} }),
  stopMove: () => call<Move>('/client/setup/discord', { method: 'DELETE' }),
  localMachine: () => call<LocalMachine>('/client/setup/machine'),
  awake: () => call<Awake>('/client/setup/awake'),
  keepAwake: (on: boolean) => call<Awake>('/client/setup/awake', { method: 'PUT', json: { on } }),
  connectComputer: () => call<LocalMachine>('/client/setup/machine', { method: 'POST', json: {} }),
  /** Whether other devices can connect, and the press that lets them (src/reach.ts): only on the hub's own computer. */
  reach: () => call<Reach>('/client/setup/reach'),
  wakeTailscale: () => call<Tailscale>('/client/setup/reach', { method: 'PUT', json: {} }),
  /** `account`: the one that signed in instead of the hub's own, which is his too. */
  openToDevices: (account?: string) => call<Reach>('/client/setup/reach', { method: 'POST', json: { account } }),
  localAccess: () => call<LocalAccess>('/client/setup/local-access'),
  /** From that browser itself, which has no passkey. `device`: what he was told he gets back in with. */
  closeLocalAccess: (device: string) => call<LocalAccess>('/client/setup/local-access/close', { method: 'POST', json: { device } }),
  computers: () => call<ComputersPage>('/client/computers'),
  computerLine: (body: { again?: string }) => call<Omit<ComputerLine, 'made'>>('/client/computers/line', { method: 'POST', json: body }),
  endComputerLine: () => call<void>('/client/computers/line', { method: 'DELETE' }),
  removeComputer: (name: string) => call<void>('/client/computers/remove', { method: 'POST', json: { name } }),
  seenComputer: (name: string) => call<void>('/client/computers/seen', { method: 'POST', json: { name } }),
  promiseAnswer: (id: string) => call<{ promised: boolean }>('/client/setup/machine/promised', { method: 'PUT', json: { message_id: id } }),
  cancelConnect: () => call<LocalMachine>('/client/setup/machine', { method: 'DELETE' }),
  // Where to send him to read his Discord server list (the hub's discord-servers.ts).
  // Bring one of his Discord servers over with the hub computer's bot (a background import).
  // Hide a row he does not want (a computer that is no machine, a Discord server), or show it again.
  ignoreHealthRow: (id: string, ignored: boolean) => call<{ id: string; ignored: boolean }>('/client/setup/health/ignore', { method: 'POST', json: { id, ignored } }),
  confirmDiscordAccount: (account: string) => call<{ account: string }>('/client/setup/health/confirm-account', { method: 'POST', json: { account } }),
  bringServerOver: (server: string) => call<{ started: string }>('/client/setup/health/import', { method: 'POST', json: { server } }),
  /** `opens`: the page outside where it goes on. */
  cureHealth: (id: string) => call<{ opens: string } | undefined>('/client/setup/health/cure', { method: 'POST', json: { id } }),
  discordServersCheck: () => call<{ url: string }>('/client/setup/discord-servers/check', { method: 'POST', json: {} }),
  // The secrets vault (docs/secrets-vault.md).
  secrets: () => call<{ secrets: SecretInfo[] }>('/client/secrets'),
  saveSecretAsk: (thread: string, ask: string, body: { rows: Array<{ asked: string | null; name: string } & ({ value: string } | { kept: true })>; machines: string[] }) => call<{ ask: SecretAsk }>(`/client/threads/${thread}/secret-asks/${ask}/save`, { method: 'POST', json: body }),
  dismissSecretAsk: (thread: string, ask: string) => call<{ ask: SecretAsk }>(`/client/threads/${thread}/secret-asks/${ask}/dismiss`, { method: 'POST' }),
  addSecret: (body: { name: string; value: string; machines: string[] }) => call<SecretInfo>('/client/secrets', { method: 'POST', json: body }),
  removeSecret: (name: string) => call<{ removed: string }>(`/client/secrets/${name}`, { method: 'DELETE' }),
  dismissRequest: (id: string) => call<HubRequest>(`/client/requests/${id}/dismiss`, { method: 'POST', json: {} }),
  deny: (id: string) => sentOnce(`/client/requests/${id}/deny`, { method: 'POST', json: {} }),
  undo: (id: string) => call<HubRequest>(`/client/requests/${id}/undo`, { method: 'POST', json: {} }),
  // Add a device: with no name the new device names itself. qr and app_link are null when no other device can reach the hub.
  pairDevice: (name = '', places = 1) => call<{ id: string; places: number; code: string; expires_at: number; hub: { name: string; short: string } | null; qr: string | null; /** The Tailscale account a phone has to be on first, while none of his is. */ needs?: string | null; app_link: string | null; downloads?: AppDownload[] }>('/client/devices/pair', { method: 'POST', json: { name, places } }),
  /** A code he made, or an invite into a server he manages: who came in by it. */
  madeCode: (id: string) => call<MadeCode>(`/client/codes/${id}`),
  endCode: (id: string) => call<MadeCode>(`/client/codes/${id}`, { method: 'DELETE' }),
  openInvites: (guildId: string) => call<MadeCode[]>(`/client/guilds/${guildId}/invites`),
  inviteMany: (guildId: string, places: number) => call<SignInCode & MadeCode>(`/client/guilds/${guildId}/invites`, { method: 'POST', json: { places } }),
  invite: (guildId: string, body: { username: string; global_name?: string } | { user_id: string }) => call<{ user: User } & (SignInCode | { code: null; expires_at: null })>(`/client/guilds/${guildId}/invites`, { method: 'POST', json: body }),
  removeMember: (guildId: string, userId: string) => call<{ removed: string }>(`/client/guilds/${guildId}/members/${userId}`, { method: 'DELETE' }),
  setMemberRoles: (guildId: string, userId: string, roles: string[]) => call<{ user_id: string; roles: string[] }>(`/client/guilds/${guildId}/members/${userId}/roles`, { method: 'PUT', json: { roles } }),
  createRole: (guildId: string, body: { name: string; color?: number; permissions?: string; hoist?: boolean; mentionable?: boolean }) => call<Role>(`/client/guilds/${guildId}/roles`, { method: 'POST', json: body }),
  moveRoles: (guildId: string, moves: Array<{ id: string; position: number }>) => call<Role[]>(`/client/guilds/${guildId}/roles`, { method: 'PATCH', json: moves }),
  patchRole: (guildId: string, roleId: string, body: { name?: string; color?: number; permissions?: string; hoist?: boolean; mentionable?: boolean; position?: number }) => call<Role>(`/client/guilds/${guildId}/roles/${roleId}`, { method: 'PATCH', json: body }),
  deleteRole: (guildId: string, roleId: string) => call<{ deleted: string }>(`/client/guilds/${guildId}/roles/${roleId}`, { method: 'DELETE' }),
  setOverwrite: (channelId: string, targetId: string, body: { type: 0 | 1; allow: string; deny: string } | null) =>
    call<{ channel_id: string; permission_overwrites: Overwrite[] }>(`/client/channels/${channelId}/permissions/${targetId}`, body ? { method: 'PUT', json: body } : { method: 'DELETE' }),
  setPrivate: (channelId: string, body: { private: boolean; seen: string }) =>
    call<{ channel_id: string; permission_overwrites: Overwrite[] }>(`/client/channels/${channelId}/private`, { method: 'PUT', json: body }),
  reviewCategory: (id: string) => call<{ channel_id: string; category_id: string; channel: string; category: string; before: Overwrite[]; source: Overwrite[]; revision: string }>(`/client/channels/${id}/category-sync`, { cache: 'no-store' }),
  syncCategory: (id: string, revision: string) => call<{ channel_id: string; category_id: string }>(`/client/channels/${id}/category-sync`, { method: 'POST', json: { revision } }),
}

// Where this window is, for presence: sent on change and again after every reconnect.
let liveSocket: WebSocket | null = null
// A try at the hub now, while its events are wanted and there are none.
let openNow: (() => unknown) | null = null
let reached = false
const tries = new Set<(online: boolean) => void>()
/** Retry on the connection's pill: tries the hub now, or joins the try under way. Whether that try reached it: told by the
 *  next word on the connection, the app's or the browser's own. */
export const reconnectNow = () => new Promise<boolean>((end) => {
  if (!openNow) return end(false)
  const over = (online: boolean) => {
    clearTimeout(timer)
    tries.delete(over)
    end(online)
  }
  const timer = setTimeout(() => over(false), TRY_MS)
  tries.add(over)
  // An app whose connection is alive after all leaves it alone, and says no word.
  void Promise.resolve(openNow()).then(() => { if (reached) over(true) }, () => over(false))
})
/** Each try at the hub that failed, his or its own, also where that changes nothing. Returns the way to stop. */
export const onTryFailed = (tell: () => void) => {
  const heard = (online: boolean) => { if (!online) tell() }
  tries.add(heard)
  return () => void tries.delete(heard)
}
// takes: the smaller forms of events this page reads (the hub sends the whole form to a page that does not say).
// pulse: a browser's page wants to hear every 15 seconds that the hub is there; the apps ask for themselves (events.rs).
// away: 'locked' while the computer's screen is locked, else not there.
// hand: how many seconds ago the last touch, press, wheel or key in this window was, null before the first (src/hand.ts).
// recording: true while a voice message is recorded, which is a hand too and goes on in a window nobody sees.
let focus: { channel_id: string | null; visible: boolean; front: boolean; away?: 'locked'; live: string[]; typing: string[]; takes: string[]; waits?: { id: string; beside: number; threads: string[] } } = { channel_id: null, visible: true, front: true, live: [], typing: [], takes: native ? ['open-here', 'confirm-here', 'services-delta', 'services-still', 'writing'] : ['open-here', 'confirm-here', 'services-delta', 'services-still', 'pulse', 'writing'] }
const writing = new WritingOut(() => sendFocus())
// When that last one was, and what the hub was told last: the time of one, and whether something was recorded.
let touched = -Infinity, told = -Infinity, toldRecording = false
const sendFocus = () => {
  const ago = performance.now() - touched, recording = busy.has('recording')
  if (ahead) return
  const d = { ...focus, hand: ago === Infinity ? null : Math.floor(ago / 1000), recording: recording || undefined, writing: writing.signal() }
  if (native) sendNativeFocus(d)
  else if (liveSocket?.readyState === WebSocket.OPEN) liveSocket.send(JSON.stringify({ op: 'focus', d }))
  else return
  told = touched
  toldRecording = recording
}
/** A hand is on this window (notify.ts): the hub hears of it at once after a pause, and seldom while it stays on; of a
 *  recording as it begins and ends too. */
export function reportHand() {
  touched = performance.now()
  const recording = busy.has('recording')
  if (recording !== toldRecording || (touched - told >= HAND_EVERY_MS && (recording || (focus.visible && focus.front)))) sendFocus()
}
const soonAt = new Map<string, number>()
/** A message to an agent may be on its way, and it gets ready meanwhile (src/agent-soon.ts). At each key, file or press on the
 *  microphone; the hub is asked at the first, and after five minutes again. */
export function agentSoon(channel: string) {
  const now = performance.now()
  if (now - (soonAt.get(channel) ?? -Infinity) < 5 * 60_000) return
  soonAt.set(channel, now)
  void call(`/client/channels/${channel}/soon`, { method: 'POST' }).catch(() => {})
}
// He pressed keys in this chat's message box (writing.ts), and he stopped: sent, emptied or left it.
export function reportWriting(channel: string, user: string) {
  if (focus.visible && focus.channel_id === channel) writing.input(channel, user)
}
export const stopWriting = (channel: string) => writing.stop(channel)
export function resetWriting() {
  writing.reset()
  if (focus.channel_id) sendFocus()
}
// An edition's page says here which smaller forms of its own events it reads, once, as it loads.
export function reportTakes(form: string) {
  if (focus.takes.includes(form)) return
  focus = { ...focus, takes: [...focus.takes, form] }
  sendFocus()
}
// While a list of the services is open, each reading of them is sent; else only what is news (src/services.ts, newsOf).
let lists = 0
export function showsServices() {
  const say = () => {
    focus = { ...focus, takes: [...focus.takes.filter((t) => t !== 'services-still'), ...(lists ? [] : ['services-still'])] }
    sendFocus()
  }
  if (!lists++) say()
  return () => { if (!--lists) say() }
}
export function reportFocus(next: { channel_id: string | null; visible: boolean; front: boolean; away: 'locked' | undefined }) {
  const same = next.channel_id === focus.channel_id && next.visible === focus.visible
  if (same && next.front === focus.front && next.away === focus.away) return
  if (!same) writing.reset()
  focus = { ...focus, ...next }
  sendFocus()
}
// The threads whose live run this window shows: the hub sends THREAD_LIVE for these only, and the
// run so far for one that is new here. An agent's run changes many times a second, and every
// window was sent every thread's.
export function reportLive(threads: string[]) {
  if (threads.length === focus.live.length && threads.every((id, i) => id === focus.live[i])) return
  focus = { ...focus, live: threads }
  sendFocus()
}
/** What this page counts in its red number beside his chats (src/icon-number.ts). `id` is another each time: an app says the
 *  last one again whenever it connects, also long after the page is gone. */
export function reportWaits(beside: number, threads: string[]) {
  focus = { ...focus, waits: { id: crypto.randomUUID(), beside, threads } }
  sendFocus()
}
// The channels whose typing notices this window shows, in the same way: a notice arrives every
// few seconds for as long as an agent works anywhere, and every window was sent every one.
export function reportTyping(channels: string[]) {
  if (channels.length === focus.typing.length && channels.every((id, i) => id === focus.typing[i])) return
  focus = { ...focus, typing: channels }
  sendFocus()
}

// How long a planned restart (HUB_RESTARTING) is taken at its word: a hub still away after this
// has not come back from it, and is out of reach as after a fault.
export const RESTART_MS = 60_000

// A connection whose other end went away without a word looks open for minutes: the page showed old
// chats as if they were live. One that has not said a thing for this long is given up, as the hub
// does (pulse.ts), and so is a try that gets no answer. After the page itself was held up or asleep
// it gets a moment first: what the hub said meanwhile is not read yet.
const SILENT_MS = 45_000
const TRY_MS = 15_000
const HANGS_MS = 3_000
const MOMENT_MS = 20_000
const LOOK_MS = 5_000
// While a question of the page waits and the line says nothing, the hub is asked for a sign of life: not more often than
// DOUBTS_MS, and it has ANSWERS_MS for it, or as long as opening the line took. As the apps do (events.rs).
const DOUBTS_MS = 4_000
const ANSWERS_MS = 2_000

/** The line as it greets: how the hub calls it, where the greeting is the hub's own; the number of the last thing it kept
 *  for this line, of the last heard here, and whether all it said since a number was. */
export type Line = { id?: string; held: number; last: () => number; whole: (since: number) => boolean }
export function windowStands() {
  if (!ahead) return
  ahead = false
  sendFocus()
}
// Reconnecting event socket. `onOpen` runs after every (re)connect so the app can resync; `focus`
// when the hub has just accepted the connection and is answering this window's focus, live runs included.
// `first`: opened beside the app's first questions; what this window shows is said once the page stands (windowStands).
export function connectEvents(onEvent: (t: string, d: any) => void, onOpen: (focus?: boolean, line?: Line) => void, onStatus: (online: boolean) => void, first = false): () => void {
  ahead = first
  const receive = (t: string, d: any) => {
    if (t !== 'WRITING_READY') return onEvent(t, d)
    if (focus.visible && focus.channel_id === d?.channel_id && typeof d?.scope === 'string') writing.accept(d)
  }
  const status = (online: boolean) => {
    reached = online
    writing.reset()
    onStatus(online)
    for (const over of [...tries]) over(online)
  }
  // The app's own line brings his events, with his rights: a view asks again now and then instead (guests/view.ts).
  if (native && view) {
    status(true)
    onOpen()
    const again = setInterval(() => { if (!view!.over) onOpen() }, 20_000)
    return () => clearInterval(again)
  }
  if (native) {
    sendFocus()
    openNow = freshHub
    // The app sends its last focus again by itself, with a hand as old as it was then: this page says it anew.
    const close = connectNativeEvents(receive, onOpen, (online) => {
      status(online)
      if (online && told > -Infinity) sendFocus()
    })
    return () => { openNow = null; resetWriting(); close() }
  }
  let socket: WebSocket | null = null
  let closed = false
  let delay = 500
  let retry: ReturnType<typeof setTimeout> | undefined
  // Until when the hub said it is restarting: it is back in a second or two, so it is tried every
  // 300 ms until its hello, not at a doubling delay that would leave him waiting seconds after it is back.
  let restarting = 0
  // When the hub was last heard. null: a hub of before, which sends no pulse, may be silent for long.
  let heard: number | null = null
  let began = 0
  // In doubt another line is tried for beside the one there is, and whichever says something first is the good one: a line
  // that is only full, or a hub that is busy, keeps what it has.
  let beside: WebSocket | null = null
  let answers = false, patience = ANSWERS_MS, doubted = -Infinity
  let doubts: ReturnType<typeof setTimeout> | undefined
  const trusted = () => {
    clearTimeout(doubts)
    doubts = undefined
    const other = beside
    beside = null
    other?.close()
  }
  // One socket at a time: opening clears the pending retry, and nothing is heard from a socket that was replaced.
  const open = () => {
    clearTimeout(retry)
    if (closed || socket) return
    heard = began = performance.now()
    socket = dial()
  }
  const dial = () => {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/client/events`, ahead ? [LINE] : []), dialled = performance.now()
    const accept = eventSequence(onOpen)
    ws.onmessage = (message) => {
      if (beside === ws) {
        const dead = socket
        beside = null
        ended(ws)
        dead?.close()
      }
      if (socket !== ws) return
      const frame = JSON.parse(String(message.data)) as { t: string; d: any; s?: number }
      if (heard !== null) heard = performance.now()
      if (doubts) {
        // It can be silent for that long and live.
        if (beside) patience = Math.min(performance.now() - doubted + 1000, TRY_MS)
        trusted()
      }
      if (frame.t === 'PULSE') return
      if (!accept(frame)) return
      const { t, d } = frame
      if (t === 'HELLO') {
        delay = 500
        restarting = 0
        if (!d?.pulse) heard = null
        answers = Boolean(d?.answers)
        patience = Math.min(Math.max(ANSWERS_MS, performance.now() - dialled), TRY_MS)
        liveSocket = ws
        sendFocus()
        status(true)
        onOpen(frame.s === 0, { id: d?.line, held: d?.held ?? 0, last: accept.last, whole: accept.whole })
        return
      }
      if (t === 'HUB_RESTARTING') restarting = performance.now() + RESTART_MS
      receive(t, d)
    }
    ws.onclose = () => {
      if (beside === ws) beside = null
      if (socket === ws) ended()
    }
    return ws
  }
  // `next`: the line that takes its place, there already or on its way.
  const ended = (next = beside) => {
    clearTimeout(doubts)
    doubts = undefined
    beside = liveSocket = null
    socket = next
    status(false)
    if (next) heard = began = performance.now()
    if (closed || next) return
    if (performance.now() < restarting) return void (retry = setTimeout(open, 300))
    retry = setTimeout(open, delay)
    delay = Math.min(delay * 2, 15_000)
  }
  // Runs `then` after `ms`, unless the line is heard before. Held up or asleep meanwhile, nothing was proved.
  const unheard = (ms: number, then: () => void) => {
    const from = Date.now()
    doubts = setTimeout(() => (Date.now() - from > ms + 1000 ? trusted() : then()), ms)
  }
  doubt = () => {
    const line = socket, now = performance.now()
    if (doubts || !answers || heard === null || line !== liveSocket || line?.readyState !== WebSocket.OPEN) return
    if (now - heard < DOUBTFUL_MS || now - doubted < DOUBTS_MS) return
    doubted = now
    line.send(JSON.stringify({ op: 'pulse' }))
    unheard(patience, () => {
      beside = dial()
      unheard(patience * 3, () => { ended(); line.close() })
    })
  }
  open()
  let looked = performance.now()
  const watch = setInterval(() => {
    const now = performance.now()
    const limit = socket?.readyState === WebSocket.OPEN ? SILENT_MS : TRY_MS
    if (heard !== null && now - looked > 2 * LOOK_MS) heard = Math.max(heard, now - limit + Math.min(limit, MOMENT_MS))
    looked = now
    if (!socket || heard === null || now - heard <= limit) return
    const silent = socket
    ended()
    // Its goodbye waits for an answer that does not come: nothing waits for it.
    silent.close()
  }, LOOK_MS)
  // A try that has got no word for a while hangs on the line that was lost.
  openNow = () => {
    const hangs = socket && socket !== liveSocket && began < performance.now() - HANGS_MS ? socket : null
    if (hangs) { socket = null; hangs.close() }
    if (!socket) { delay = 500; open() }
  }
  // Back on the page with the socket closed: reconnect now instead of when the retry is due.
  const wake = () => {
    if (document.visibilityState === 'visible' && !socket) open()
  }
  document.addEventListener('visibilitychange', wake)
  // The browser has its network back: the next try could be 15 s away.
  window.addEventListener('online', wake)
  return () => {
    closed = true
    clearTimeout(retry)
    clearInterval(watch)
    trusted()
    openNow = doubt = null
    document.removeEventListener('visibilitychange', wake)
    window.removeEventListener('online', wake)
    // Closing is asynchronous. Retire this viewer's callbacks before a new
    // subscription can receive HELLO, including any already queued frames.
    const retired = socket
    socket = null
    if (liveSocket === retired) liveSocket = null
    retired?.close()
  }
}

/** One thing this hub can do (src/extras.ts). `gb`: what is still to be fetched for it. */
export type Extra = { id: 'talk' | 'voice-notes' | 'alerts' | 'usage' | 'backup' | 'updates'; state: 'on' | 'loading' | 'waiting' | 'off' | 'failed'; line: string; sound?: true; /** Not on this computer; its line says why. */ never?: true; gb?: number; percent?: number }
export type VoiceNotesHere = {
  state: 'none' | 'loading' | 'on' | 'failed'
  percent?: number
  why?: string
  /** Why it cannot run there. */
  off: string | null
  download_gb: number
  /** Of the note asked about: it is done once this is on. */
  asked?: boolean
}
export type TalkStrength = 'best' | 'light'
export type TalkSetup = {
  state: 'none' | 'loading' | 'on' | 'failed'
  strength: TalkStrength | null
  percent?: number
  /** It goes on by itself, and `why` says when. */
  waits?: 'net' | 'room'
  /** What failed, or that Light stands in for Best. */
  why?: string
  /** He turned it off himself: it is not among what is not on yet. */
  unwanted?: true
  /** It was set up by hand there: nothing can be chosen here. */
  by_hand?: true
  /** The voice he hears (src/talk/voices.ts), where one can be chosen. */
  voice?: string
  /** `off`: why it cannot run on that computer. `download_gb`: what is still missing there. `card_gb`: of the graphics card's memory. */
  options: Array<{ id: TalkStrength; recommended: boolean; off: string | null; download_gb: number; memory_gb: number; card_gb?: number }>
}
