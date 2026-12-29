// /client/*: the PWA's API. Every route needs the network gate (checked by the
// hub) and, except /client/auth/*, a device session; the device's person is the
// viewer. Mutations check Origin. Every channel, message and search goes
// through Access: a person only reaches channels they can view, and acts only
// where their permissions allow. Human actions go through the twin's
// simulate* methods as that person, so bots see exactly what Discord would send.

import { CHANNEL_AGENT_FEATURE } from './channel-agent.ts'
import { OPEN_ELSEWHERE_FEATURE } from './open-elsewhere.ts'
import { JOB_CANCEL_FEATURE, JOBS_FEATURE } from './jobs.ts'
import { LOG_FEATURE, MACHINE_SERVICES_FEATURE, STATS_FEATURE } from './machine-live.ts'
import { BIO_FEATURE } from './bio.ts'
import { knownZone } from './schedule-contract.ts'
import { MAKE_SERVER_FEATURE } from './settings.ts'
import { BACKGROUND_FEATURE } from './thread-background.ts'
import { STEPS_FEATURE } from './thread-steps.ts'
import { TERMINAL_FEATURE } from './terminal.ts'
import { threadsTouched } from './thread-touched.ts'
import { LINK_PREVIEWS_FEATURE } from './link-previews.ts'
import { TELEMETRY_FEATURE } from './telemetry.ts'
import { TIMELINE_FEATURE } from './telemetry-timeline.ts'
import { SPEED_FEATURE } from './telemetry-speed.ts'
import { AskSettled, NamesTaken } from './secret-asks.ts'
import { checkForSecrets, SecretRefused } from './vault.ts'
import { takeLeftBehind } from './left-behind.ts'
import fs from 'node:fs'
import path from 'node:path'
import { readReplicaStatus } from './replica-status.ts'
import type http from 'node:http'
import { isDeepStrictEqual } from 'node:util'
import { asRead } from './thread-marks.ts'
import { ChannelType, MessageFlags, MessageType } from 'discord-api-types/v10'
import type { APIAttachment, APIMessage } from 'discord-api-types/v10'
import { generateSnowflake, knownSender, SentBefore, withThreads, type DigitalDiscordModalComponent, type InPlaceOf } from 'discord-digital-twin/src'
import { compareSnowflakes, snowflakeDate } from 'discord-digital-twin/src/snowflake'
import { channelToAPI, deleteRevision, isoTimestamp, messageToAPI, roleToAPI, userToAPI } from 'discord-digital-twin/src/serializers'
import { messageSnapshot, THREAD_STARTERS } from 'discord-digital-twin/src/server'
import { toOggOpus } from './attachments.ts'
import { spokenAs, type Spoken } from './upload-parts.ts'
import { ATTEMPTS_FEATURE, attemptOf } from './attempts.ts'
import { COPY_TYPE, type VideoCopy } from './video-copies.ts'
import { hasCopy } from './mirror-files.ts'
import type { MirrorFile } from './mirror-voice.ts'
import { ADD_COMPUTER_FEATURE } from './add-computer.ts'
import { CLOSE_LOCAL_FEATURE } from './local-access.ts'
import { FULL_ACCESS_FEATURE } from './full-access.ts'
import { HttpError } from './auth.ts'
import { initHub, loadConfig } from './config.ts'
import { sendDownload } from './app-releases.ts'
import { StillSignedIn } from './community.ts'
import { KnownPerson, NAMELESS } from './members.ts'
import { endJson, match, readBody, readJson, sendJson, sendUnkept, TEXT_LIMIT } from './http.ts'
import type { Hub } from './hub.ts'
import { BOOKMARKS_MAX, sha256, type AttachmentRow, type DeviceRow, type NotificationSetting } from './store.ts'
import { DEFAULT_LEVEL } from './notifications.ts'
import { GUESTS_FEATURE } from './guests.ts'
import { machineTitleOf } from './alert-face.ts'
import { readable, P, THREAD_TYPES } from './access.ts'
import { SharedReads } from './shared-reads.ts'
import { lineName } from './held-line.ts'
import type { ClientEvents } from './events.ts'
import { StateCheckpoints } from './state-checkpoints.ts'
import { SharedRows, StateRows } from './state-rows.ts'
import type { Pieces } from './state-pieces.ts'
import { traceInteraction } from './interaction-trace.ts'
import { UpdateRefused } from './updates.ts'
import { PROGRAMS_FEATURE } from './started-programs.ts'
import { SERVICE_LOG_FEATURE } from './service-log.ts'
import { MayHaveSent, SCHEDULE_ATTEMPTS_FEATURE, SCHEDULE_EDIT_FEATURE, SCHEDULE_FILES_FEATURE, SCHEDULE_START_FEATURE, ScheduleChanged } from './schedules.ts'
import { ADD_FEATURE, FEATURE, isDelivery, queueAnswer, QueueRefused, type Delivery, type Outcome } from './agent-queues.ts'
import { COORDINATOR_OFFER } from './channel-coordinator.ts'
import { DELIVERY_STATE_FEATURE } from './inbox.ts'
import { THREAD_NAMES_FEATURE } from './thread-names.ts'
import { BRIEFING_FEATURE, SITES_FEATURE, WORKSPACE_FEATURE } from './workspace-items.ts'
import { FORMS_FEATURE } from './workspace-forms.ts'
import { MAIL_FEATURE } from './workspace-mail.ts'
import { RETRYING_FEATURE } from './sessions.ts'
import { fillsScreen } from './tool-line.ts'
import { SEARCH_MEDIA_FEATURE } from './search.ts'
import { listedFiles, spoilerFile, type FileMark } from './spoiler-files.ts'
import { CALLBACK as DISCORD_SERVERS_CALLBACK, DISCORD_SERVERS_FEATURE, DONE as DISCORD_SERVERS_DONE } from './discord-servers.ts'
import { KEY_LIMIT_FEATURE, OWN_LIMIT_FEATURE, PLAN_ACCOUNT_FEATURE, PLAN_USAGE_FEATURE } from './plan-usage.ts'
import { SIGN_IN_FEATURE } from './sign-ins.ts'
import { TODAY_FEATURE } from './today.ts'
import { ASKS_FEATURE } from './asks.ts'
import { cure } from './gets.ts'
import { subscriptionKeys } from './push.ts'
import { HelpFilms } from './help-films.ts'
import { SETUP_HEALTH_FEATURE, SetupHealth } from './setup-health.ts'
import { extras, EXTRAS_FEATURE, turnOn } from './extras.ts'
import { cancelFfmpeg } from './ffmpeg.ts'
import { wants } from './not-wanted.ts'
import { bringNow, bringServer, DISCORD_BRING_FEATURE, forgetBot, takeToken } from './discord/bring.ts'
import { begin, DISCORD_MOVE_FEATURE, mend, moveNow } from './discord/move.ts'
import { cancelConnect, localMachine, localMachineAtOnce, hears, MACHINE_SETUP_FEATURE, promise, setsUpHere, startConnect } from './connect-machine.ts'
import { PROJECTS_FEATURE, PROJECT_REGISTRATION_FEATURE } from './machine-projects.ts'
import { CONNECT_FEATURE, CONNECT_OFF } from './connect.ts'
import { PASSES_FEATURE, withoutPass } from './passes.ts'
import type { KeptRows } from 'discord-digital-twin/src/kept-rows'
import { asOfToday } from './old-lines.ts'
import { messagePreview } from './preview-text.ts'
import { ADMIN_MACHINE } from './admin.ts'
import { DM_CALL_FEATURE } from './dm-calls.ts'
import { chooseTalk, chooseTalkVoice, TALK_SETUP_FEATURE, talkChoice } from './talk-choice.ts'
import { TALK_MACHINE } from './talk-post.ts'
import { writeWhole } from './whole-file.ts'
import { SERVICE_VERBS } from './services.ts'
import { isOpenList } from './open-lists.ts'
import { isTip } from './tips.ts'
import { DOCK_FEATURE, dockClientRoute } from './dock-routes.ts'
import { afterStep, readStep, without, withServers, type ServerOrder } from './server-order.ts'
import { cutTo } from './signs.ts'

const PROJECTS_ROW_MS = 8_000

const INTERACTION_WAIT_MS = 3000
// Code in a message, fenced or inline: a mention inside it is text.
// Consume escape pairs from the left. A doubled backslash leaves the next
// mention live. A gap keeps text on opposite sides of code from joining up.
const mentionText = (content: string) => content.replace(/\\[\\@<`]|```[\s\S]*?(```|$)|`[^`\n]*`/g, ' ')
const MAX_SELECTED_MESSAGES = 100

export type ClientReaction = { emoji: string; count: number; me: boolean }
export type ClientMessage = APIMessage & { reactions_summary?: ClientReaction[]; board_carrier?: true }

type Body = Record<string, unknown>
type View = Awaited<ReturnType<Hub['access']['view']>>
export type Viewer = { userId: string; device: DeviceRow }
const str = (value: unknown, name: string): string => {
  if (typeof value !== 'string' || value.length === 0) throw new HttpError(400, `${name} is required`)
  return value
}
// Discord's nonce: a string or number of at most 25 characters, kept as text.
const nonceOf = (value: unknown): string | null => {
  if (value === undefined || value === null) return null
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : typeof value === 'string' ? value : ''
  if (!text || text.length > 25) throw new HttpError(400, 'nonce must be a string or whole number of at most 25 characters')
  return text
}
// `at`: seconds into the recording. `n`: which of the files after it, from 1. What is no such pair is left out: the message
// goes with the rest.
const marksOf = (value: unknown, files: number): Array<{ at: number; n: number }> => (Array.isArray(value) ? value : []).slice(0, 100).flatMap((mark) => {
  const { at, n } = (mark ?? {}) as Body
  return typeof at === 'number' && at >= 0 && at < 86_400 && Number.isInteger(n) && (n as number) >= 1 && (n as number) <= files ? [{ at: Math.round(at * 100) / 100, n: n as number }] : []
})
// The model the thread this message begins runs on (docs/agent-queues.md).
export const startOf = (value: unknown): { model: string; variant?: string } | null => {
  if (value === undefined || value === null) return null
  const { model, variant } = (typeof value === 'object' ? value : {}) as Body
  if (typeof model !== 'string' || !/^[^\s/]+\/\S+$/.test(model) || model.length > 200) throw new HttpError(400, 'start.model must be a provider and its model, as provider/model')
  if (variant !== undefined && (typeof variant !== 'string' || !/^\S{1,64}$/.test(variant))) throw new HttpError(400, 'start.variant must be a thinking level')
  return { model, ...(variant && { variant }) }
}
type InteractionAnswer = { interactionId: string; acknowledged: boolean; type: number | null; data: unknown }

// A message was asked to carry a file the hub does not hold whole: it has no row for it (the upload
// never finished here), or fewer bytes on the disk than the row says. Nothing is posted. The app
// reads the reason, uploads the file again from its own copy and sends once more (docs/never-lost.md).
export class FileGone extends HttpError {
  readonly reason = 'file-gone'
}

// A press on a button or a menu that the message does not have: most often one it had, pressed
// from a page that still draws it (a second device, a page that was away while the buttons were
// taken off). The app reads the reason, says that the buttons are no longer active and reads the
// message again.
export class NoSuchComponent extends HttpError {
  readonly reason = 'no-such-component'
}

// In /client/state features: a send with a nonce and enforce_nonce happens once (postMessage).
export const MESSAGE_NONCE_FEATURE = 'message-nonce'

// What is set of all his devices on a page that reads it for itself: a page open on another of them reads it anew.
const READ_ANEW = /^\/client\/(?:devices\/(?!pair)[^/]+|secrets(?:\/[^/]+)?|threads\/[^/]+\/secret-asks\/[^/]+|backup|talk\/setup|voice-notes\/setup|discord-copy|channels\/[^/]+\/coordinator|setup\/(?:extras|health\/ignore))$/
// In /client/state features: mentions can be dismissed and restored (dismissMentions).
const MENTIONS_DISMISS_FEATURE = 'mentions-dismiss'
// In /client/state features: PATCH /client/guilds/:id/roles moves several roles at once (Members.moveRoles).
const ROLE_POSITIONS_FEATURE = 'role-positions'
const PRIVATE_CHANNEL_FEATURE = 'private-channel'
// PATCH /client/server-order, and `server_order` in the state (server-order.ts).
const SERVER_ORDER_FEATURE = 'server-order'
const SEARCH_SCOPE_FEATURE = 'search-scope'
// A sound's address takes ?waves=1 for its shape (attachments.ts). An older hub would answer with the whole sound.
const SOUND_WAVES_FEATURE = 'sound-waves'
const VIDEO_COPIES_FEATURE = 'video-copies'
// /client/uploads/parts: an upload goes on where it stopped (upload-parts.ts).
const UPLOAD_PARTS_FEATURE = 'upload-parts'
// DELETE /client/uploads/:id: a file that went up while it lay in the message box, and is taken out again.
const UPLOAD_LET_GO_FEATURE = 'upload-let-go'
// A message can come before its files, and the hub sends it when they are here (waiting-sends.ts).
const SEND_WHEN_UPLOADED_FEATURE = 'send-when-uploaded'
const SEND_IN_ORDER_FEATURE = 'send-in-order'
// POST /client/left-behind: all he had sent when he put the phone away, in one request (left-behind.ts).
const LEFT_BEHIND_FEATURE = 'left-behind'
// A voice note can come in parts too, so a message can come before it (upload-parts.ts `voice`).
const VOICE_IN_PARTS_FEATURE = 'voice-in-parts'
// A voice note may carry more files, the recording first, and `marks`: when one of them was tapped while it was spoken.
// An older hub makes such a message one with loose files.
const VOICE_WITH_FILES_FEATURE = 'voice-with-files'
const SEARCH_TOOLS_FEATURE = 'search-tools'

// What the headers of a raw upload say of its file.
const namedFile = (req: http.IncomingMessage) => {
  let filename = 'file'
  try {
    filename = decodeURIComponent(String(req.headers['x-filename'] ?? '')) || 'file'
  } catch {
    throw new HttpError(400, 'x-filename is not URI-encoded')
  }
  return { filename, type: String(req.headers['content-type'] ?? '').split(';')[0]!.trim() || 'application/octet-stream' }
}
// What an upload says of the voice note it is: its length and its loudness.
const spokenOf = (voice: unknown, secs: unknown, wave: unknown): Spoken | undefined => voice === '1' ? spokenAs(secs, wave) : undefined
const uploaded = (saved: AttachmentRow & { url: string }) => ({ id: saved.id, filename: saved.filename, size: saved.size, content_type: saved.contentType, url: saved.url, width: saved.width, height: saved.height })

const badDelivery = (): never => {
  throw new HttpError(400, 'delivery must be queue, fork or add')
}
// Messages of one person this close together in a thread belong together (ClientApi.joined).
const JOIN_MS = 15_000

// A message's text, whole: Vocorum sets no length limit and never cuts it short.
export function messageText(value: unknown): string {
  return typeof value === 'string' ? withoutPass(value) : ''
}

const FIRST_DAYS_MS = 14 * 24 * 60 * 60_000
/** His first steps, and after them the first days, in which what is not on yet still stands at the start of Home. */
export function firstTime(devices: readonly DeviceRow[], userId: string) {
  return {
    first_steps: devices.filter((d) => !d.revokedAt && !d.local && (d.userId ?? userId) === userId).length < 2,
    first_days: Date.now() - Math.min(Date.now(), ...devices.map((d) => d.createdAt)) < FIRST_DAYS_MS,
  }
}

function selectedIds(body: unknown): string[] {
  const ids = body && typeof body === 'object' && Object.keys(body).length === 1 && 'message_ids' in body ? body.message_ids : null
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_SELECTED_MESSAGES ||
      !ids.every((id): id is string => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id)) || new Set(ids).size !== ids.length) {
    throw new HttpError(400, `Select 1 to ${MAX_SELECTED_MESSAGES} distinct message IDs`)
  }
  return ids
}

/** The newest message of each thread this person may read, and its thread. */
function newestIn(threads: Array<{ id: string; lastMessageId: string | null }>, view: View) {
  const newest = new Map<string, string>()
  for (const c of threads) if (c.lastMessageId && ((view.listed.get(c.id) ?? 0n) & P.READ_MESSAGE_HISTORY) !== 0n) newest.set(c.lastMessageId, c.id)
  return newest
}

/** Promise.all for a long list that is nearly all there: a promise for each would cost more than the list. */
async function inPlace<T>(list: Array<T | Promise<T>>): Promise<T[]> {
  await Promise.all(list.flatMap((it, i) => (it instanceof Promise ? [it.then((row) => { list[i] = row })] : [])))
  return list as T[]
}

export type Grow = () => Promise<{ content: string; inPlaceOf: InPlaceOf }>

function requireMessageDelete(userId: string, authorId: string, permissions: bigint) {
  if (!(permissions & P.VIEW_CHANNEL)) throw new HttpError(404, 'Unknown channel')
  if (userId !== authorId && !(permissions & P.MANAGE_MESSAGES)) throw new HttpError(403, 'You can only delete your own messages')
}

export class ClientApi {
  readonly checkpoints: StateCheckpoints
  private readonly rows = new StateRows()
  private readonly people = new SharedRows()
  private readonly states = new SharedReads<{ view: View; lines: ReturnType<ClientEvents['lines']> } & Awaited<ReturnType<ClientApi['readState']>>>()
  private helpFilms: HelpFilms | null = null
  private get films() { return (this.helpFilms ??= new HelpFilms(this.hub.options.paths.root)) }
  private setupHealth: SetupHealth | null = null
  get health() {
    return (this.setupHealth ??= new SetupHealth(this.hub.options.paths, () => this.hub.discordServers.inventory(), {
      nodes: () => this.hub.machineNodes(),
      // Each machine whose Kimaki makes projects, asked at once; one that has not answered within
      // PROJECTS_ROW_MS is null, so the page does not wait for the slowest machine.
      projects: async () => {
        const machines = (await this.hub.sessions.machines()).filter((m) => m.features?.includes(PROJECTS_FEATURE))
        const late = () => new Promise<null>((resolve) => setTimeout(resolve, PROJECTS_ROW_MS, null).unref())
        return Promise.all(machines.map(async ({ name, registration_id }) => ({ machine: name, named: await machineTitleOf(this.hub, name), movable: this.hub.machineProjects.movesRoot(name), list: await Promise.race([this.hub.machineProjects.list(name, registration_id), late()]) })))
      },
    }, {
      ids: () => this.hub.options.config.ownerDiscordIds ?? [],
      add: (id) => this.isOnDiscord(id),
      readBy: () => this.hub.discordServers.readBy(),
    }, () => this.hub.notifications.appleHealth()))
  }

  // The owner has this account on Discord, or not after all. config.json as it is now, with only his accounts there changed (the CLI writes it too,
  // and the running hub's copy is the one from its start); the running copy then takes the same ids.
  private isOnDiscord(id: string, is = true) {
    const paths = this.hub.options.paths
    const ids = [...(loadConfig(paths)?.ownerDiscordIds ?? []).filter((other) => other !== id), ...(is ? [id] : [])]
    this.hub.options.config.ownerDiscordIds = initHub(paths, { ownerDiscordIds: ids }).ownerDiscordIds
  }

  constructor(
    private readonly hub: Hub,
    // The built app. A version that changes the app alone moves it (updates.ts serveApp).
    public webDir: string,
  ) {
    this.checkpoints = new StateCheckpoints((json) => hub.relativize(json), () => hub.ownAddresses().join(' '))
  }

  private get prisma() {
    return this.hub.twin.prisma
  }

  // The last message of each thread, as its card shows it, until that message changes.
  private lastMessages?: KeptRows<{ id: string; channelId: string; authorId: string; preview: ReturnType<typeof messagePreview> }>
  private get tips() {
    return (this.lastMessages ??= this.hub.twin.keep('Message', async (ids) =>
      (await this.prisma.message.findMany({ where: { id: { in: ids ?? [] } }, select: { id: true, channelId: true, authorId: true, content: true, attachments: true, components: true, flags: true, extra: true } }))
        .map((row) => ({ id: row.id, channelId: row.channelId, authorId: row.authorId, preview: messagePreview(row) }))))
  }

  async handle(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
    const method = req.method ?? 'GET'
    const mutating = method !== 'GET' && method !== 'HEAD'
    if (pathname.startsWith('/client/auth/')) return this.handleAuth(req, res, pathname, method)
    // Discord sends his browser back here from its own site, so the session cookie (SameSite=Strict)
    // does not come with it: the single-use state that his signed-in device asked for stands in.
    if (method === 'GET' && pathname === DISCORD_SERVERS_CALLBACK) {
      const query = new URL(req.url ?? '/', 'http://x').searchParams
      const done = await this.hub.discordServers.finish(query.get('code'), query.get('state')).then(() => 'ok', () => 'failed')
      res.writeHead(303, { location: `${DISCORD_SERVERS_DONE}?discord_servers=${done}`, 'cache-control': 'no-store' })
      return res.end()
    }
    if (mutating) this.hub.auth.checkCsrf(req)
    const device = await this.hub.auth.anyone(req)
    if (!device) throw new HttpError(401, 'Not signed in')
    const v: Viewer = { userId: this.hub.userOf(device), device }
    this.hub.checkIdentity(req, this.hub.holderOf(device))
    // A signed-in device: what it sends from here on is an upload a restart waits for (Hub.lastCall).
    knownSender(req)
    // An already open tab can share a newly paired window's cookies. Compare
    // its original writer to the authenticated viewer before reading a body.
    const input = req.headers['x-vocorum-input']
    if (mutating && input !== undefined) {
      // The server between the two is the home the hub had when that window began: another may have come in its place since.
      const [hub, writer] = String(input).split(':')
      if (hub!.split('.')[0] !== this.hub.options.config.botUserId || writer !== v.userId) {
        return endJson(res, 409, JSON.stringify({ error: 'Another account is signed in here now.', reason: 'other-account' }))
      }
    }
    // The one door for a guest: his short list, and nothing below is ever asked for him.
    if (this.hub.guests.is(v.userId)) return this.hub.guests.handle(req, res, pathname, v)
    const send = (status: number, value: unknown) => {
      if (mutating && status < 300 && READ_ANEW.test(pathname)) this.hub.events.send('SETTINGS_CHANGED', { by: device.id }, { userId: v.userId })
      return endJson(res, status, value === undefined ? '' : this.hub.relativize(JSON.stringify(value)))
    }
    let params: Record<string, string> | null
    if (this.hub.dock && await dockClientRoute(this.hub.dock, device.id, this.hub.access.isHubOwner(v.userId), req, method, pathname, send, async (id) => (await this.hub.store.listDevices()).some((d) => d.id === id && !d.revokedAt && this.hub.userOf(d) === v.userId), this.hub.dockListener, { options: (purpose) => this.hub.stepUp.options(v, purpose, typeof req.headers.origin === 'string' ? req.headers.origin : null), confirmed: (purpose, body) => this.hub.stepUp.confirmed(v, purpose, body, typeof req.headers.origin === 'string' ? req.headers.origin : null) }, {
      facts: async (id) => {
        const d = await this.hub.store.getDevice(id)
        if (!d || d.revokedAt || this.hub.userOf(d) !== v.userId) return null
        return { id, name: d.name, kind: (await this.hub.store.deviceApps()).get(id)?.platform ?? (d.kind === 'app' ? 'app' : 'browser'), signed_in: d.createdAt }
      },
      all: async () => {
        const apps = await this.hub.store.deviceApps()
        return (await this.hub.store.listDevices()).filter((d) => !d.revokedAt && this.hub.userOf(d) === v.userId).map((d) => ({ id: d.id, name: d.name, kind: apps.get(d.id)?.platform ?? (d.kind === 'app' ? 'app' : 'browser'), signed_in: d.createdAt }))
      },
      canConfirm: (id) => this.hub.store.canConfirm(id),
    }, (status, bytes) => {
      const body = status === 204 ? {} : { 'content-type': 'application/octet-stream', 'content-length': bytes.length, 'x-content-type-options': 'nosniff' }
      res.writeHead(status, { ...body, 'cache-control': 'no-store' })
      res.end(status === 204 ? undefined : bytes)
    })) {
      // The parts of a history copy never leave this hub, and there are thousands of them.
      if (mutating && !pathname.startsWith('/client/docks/own/copy/')) this.hub.dockListener?.kick()
      return
    }
    if (method === 'GET' && pathname === '/client/state') {
      const since = req.headers['x-vocorum-state']
      const pieces = typeof since === 'string' && /^v3(?:$|[-.])/.test(since) ? since : undefined
      // The line of the page that asks (held-line.ts): begun here, before anything is read, also where it has to ask again.
      const line = lineName(req.headers['x-vocorum-line'])
      if (line) this.hub.events.begins(req, device, line)
      // Nothing of the state is in this: only that its last answer is not known here.
      if (pieces && this.checkpoints.lost(pieces, v.userId, v.device.id)) return sendJson(res, 200, { checkpoint: { v: 3, lost: true } satisfies Pieces })
      if (/iPhone|iPad|Android/.test(req.headers['user-agent'] ?? '')) void this.hub.store.proveAlert(v.device.id, 'handheld').catch(() => {})
      const shared = await this.sharedState(v, this.hub.atThisComputer(req), () => this.hub.auth.requireDevice(req))
      const { state } = shared, pages_origin = this.hub.workspace.pages.originFor(req), by_name = this.hub.workspace.sites.namedFor(req)
      const lines = line && Object.fromEntries(shared.lines.filter((one) => one.deviceId === v.device.id).map((one) => [one.line, one.sequence]))
      const own = { ...shared.own, ...(pages_origin && { pages_origin }), ...(by_name && { by_name }), ...(lines && { lines }) }
      if (pieces) return endJson(res, 200, this.checkpoints.replyPieces(state, own, v.userId, v.device.id, pieces))
      return endJson(res, 200, this.checkpoints.reply(state, own, v.userId, v.device.id, typeof since === 'string' && /^v[12](?:-|$)/.test(since) ? since : undefined))
    }
    if (method === 'GET' && pathname === '/client/threads/touched') return send(200, await this.threadsTouched(v))
    // Every item in every thread this person can read (pages, documents, sites), newest first.
    if (method === 'GET' && pathname === '/client/workspace') return send(200, await this.hub.workspace.sites.list(v.userId))
    // Kept beside the thread, so a person reads it (and acts on it) where they may read its earlier messages.
    // What agents put beside the thread (workspace-items.ts): its items and all their versions.
    if (method === 'GET' && (params = match('/client/threads/:id/workspace', pathname))) {
      await this.channel(v, params['id']!, P.READ_MESSAGE_HISTORY)
      return send(200, await this.hub.workspace.read(params['id']!, v.device.id, v.userId))
    }
    if (method === 'POST' && (params = match('/client/threads/:id/workspace/:item/seen', pathname))) {
      await this.channel(v, params['id']!, P.READ_MESSAGE_HISTORY)
      return send(200, await this.hub.workspace.seen(params['id']!, params['item']!, v.device.id, v.userId, (await readJson(req))['v']))
    }
    if (method === 'POST' && (params = match('/client/threads/:id/workspace/:item/form', pathname))) {
      await this.channel(v, params['id']!, P.READ_MESSAGE_HISTORY)
      return send(200, await this.hub.workspace.forms.dismiss(params['id']!, params['item']!, v.userId, await readJson(req)))
    }
    if (method === 'POST' && (params = match('/client/threads/:id/workspace/:item/actions', pathname))) return send(200, await this.workspaceAction(v, params['id']!, params['item']!, await readJson(req)))
    // The owner's decision on an email draft (workspace-mail.ts).
    if (method === 'POST' && (params = match('/client/threads/:id/workspace/:item/email', pathname))) return send(200, await this.workspaceAction(v, params['id']!, params['item']!, await readJson(req), true))
    // What the thread's agent is doing right now (live-runs.ts): its reasoning and tools, whole.
    if (method === 'GET' && (params = match('/client/threads/:id/live', pathname))) {
      await this.channel(v, params['id']!, P.READ_MESSAGE_HISTORY)
      return send(200, this.hub.liveRuns.read(params['id']!))
    }
    // His finger is on the button to talk there (voice.ts talkSoon).
    if (method === 'POST' && (params = match('/client/threads/:id/talk-soon', pathname))) {
      await this.channel(v, params['id']!)
      this.hub.voice.talkSoon()
      await this.hub.soon.write(v.userId, params['id']!)
      return send(200, {})
    }
    // He begins to write there: its agent gets ready (agent-soon.ts).
    if (method === 'POST' && (params = match('/client/channels/:id/soon', pathname))) {
      await this.hub.soon.write(v.userId, params['id']!)
      return send(200, {})
    }
    // What it did in a stretch of the chat (thread-steps.ts), asked of its machine.
    if (method === 'GET' && (params = match('/client/threads/:id/steps', pathname))) {
      await this.channel(v, params['id']!, P.READ_MESSAGE_HISTORY)
      return send(200, await this.hub.threadSteps.read(params['id']!, new URL(req.url ?? '/', 'http://x').searchParams))
    }
    // What goes on beside it, its background shells and subagents (thread-background.ts), asked of its machine.
    if (method === 'GET' && (params = match('/client/threads/:id/background', pathname))) {
      await this.channel(v, params['id']!, P.READ_MESSAGE_HISTORY)
      return send(200, await this.hub.threadBackground.read(params['id']!, new URL(req.url ?? '/', 'http://x').searchParams.get('open')))
    }
    if (method === 'POST' && (params = match('/client/threads/:id/background/:item/stop', pathname))) {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner can stop background work')
      await this.channel(v, params['id']!, P.READ_MESSAGE_HISTORY)
      return send(200, await this.hub.threadBackground.stop(params['id']!, params['item']!))
    }
    // The thread's long jobs, running and finished (jobs.ts).
    if (method === 'POST' && (params = match('/client/threads/:id/jobs/:job/cancel', pathname))) {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner can cancel jobs')
      await this.channel(v, params['id']!, P.READ_MESSAGE_HISTORY)
      return send(200, await this.hub.jobs.cancel(params['id']!, params['job']!, (await readJson(req))['run_id']))
    }
    if (method === 'GET' && (params = match('/client/threads/:id/jobs', pathname))) {
      await this.channel(v, params['id']!, P.READ_MESSAGE_HISTORY)
      return send(200, await this.hub.jobs.read(params['id']!))
    }
    // What the thread's agent holds back, as its machine's bot last reported it (agent-queues.ts).
    if (method === 'GET' && (params = match('/client/threads/:id/queue', pathname))) {
      await this.channel(v, params['id']!, P.READ_MESSAGE_HISTORY)
      return send(200, await this.hub.queues.readFor(v.userId, params['id']!))
    }
    // Remove, move first or retry an item: a click to that bot alone, and what it answered.
    if (method === 'POST' && (params = match('/client/threads/:id/queue/actions', pathname))) {
      try {
        return send(200, await this.queueAction(v, params['id']!, await readJson(req), req.headers['x-queue-revision']?.toString()))
      } catch (error) {
        if (error instanceof QueueRefused) return send(error.status, { error: error.message, reason: error.reason })
        throw error
      }
    }
    // App updates (Tauri's updater format; 204 when up to date) and their files.
    if (method === 'GET' && (params = match('/client/app/update/:target/:arch/:current', pathname))) {
      const host = typeof req.headers.host === 'string' ? req.headers.host : ''
      // Only one of the hub's own names: the download URL never follows a Host header elsewhere.
      const listener = this.hub.privateListener
      const own = listener && [...listener.config.names, listener.config.address].includes(host.replace(/:\d+$/, '').toLowerCase())
      const origin = listener?.owns(req) ? (own ? `https://${host}` : `https://${listener.config.names[0] ?? listener.config.address}:${listener.port}`) : (this.hub.options.config.publicUrl ?? `http://${host}`)
      const asked = new URL(req.url ?? '/', 'http://x').searchParams
      const update = await this.hub.friendApps.update(params['target']!, params['arch']!, decodeURIComponent(params['current']!), origin, asked.get('bundle'), asked.get('now') === '1')
      return update ? send(200, update) : send(204, undefined)
    }
    // The publisher's signed list by itself, for an app that is up to date; 204 where the hub has releases of its own.
    if (method === 'GET' && pathname === '/client/app/list') {
      const list = this.hub.friendApps.list()
      return list ? send(200, list) : send(204, undefined)
    }
    if ((method === 'GET' || method === 'HEAD') && (params = match('/client/app/files/:version/:file', pathname))) {
      const name = decodeURIComponent(params['file']!)
      await this.hub.friendApps.beforeFile()
      const file = this.hub.apps.file(params['version']!, name)
      if (!file) throw new HttpError(404, 'Unknown file')
      return sendDownload(req, res, file, name)
    }
    if (pathname === '/client/today' || pathname.startsWith('/client/today/')) {
      const today = await this.hub.today.handleClient(req, new URL(req.url ?? '/', 'http://x'), v)
      if (today !== undefined) return send(200, today)
    }
    if (pathname === '/client/asks' || pathname.startsWith('/client/asks/')) {
      const asks = await this.hub.asks.handleClient(req, new URL(req.url ?? '/', 'http://x'), v)
      if (asks !== undefined) return send(200, asks)
    }
    if (method === 'GET' && pathname === '/client/overview') return send(200, await this.overview(v))
    // A device's own stall log (web/src/perf.ts: event names, timings, counts; no text, no ids),
    // kept so how the app runs on a phone can be read on the hub's machine. One file per device, the
    // latest only, in <root>/perf/; nothing reads it back over the network.
    if (method === 'PUT' && pathname === '/client/perf') {
      const log = await readJson(req, 512 * 1024)
      const dir = path.join(this.hub.options.paths.root, 'perf')
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      const file = path.join(dir, `${v.device.id.replace(/[^\w-]/g, '')}.json`)
      writeWhole(file, JSON.stringify({ device: v.device.name, at: new Date().toISOString(), agent: String(req.headers['user-agent'] ?? '').slice(0, 200), log }), { made: true })
      return sendUnkept(res, 204, undefined)
    }
    if (method === 'PUT' && pathname === '/client/read') {
      const body = await readJson(req)
      if (body['viewer'] !== undefined && body['viewer'] !== `${this.hub.options.config.botUserId}:${v.userId}`) throw new HttpError(409, 'The signed-in viewer changed')
      const visible = await this.hub.access.visibleChannels(v.userId)
      const pick = (value: unknown) => Object.entries((value ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => /^\d{1,20}$/.test(e[0]) && visible.has(e[0]) && typeof e[1] === 'string' && /^\d{1,20}$/.test(e[1])).slice(0, 5000)
      const entries = await this.pastOwn(v.userId, pick(body['read']))
      await this.hub.store.markRead(v.userId, entries)
      this.hub.voice.readOn(v.device.id, v.userId, entries)
      // "Mark unread": read up to just before that message, even if that moves back.
      const unread = pick(body['unread']).map(([channelId, messageId]): [string, string] => [channelId, String(BigInt(messageId) - 1n)])
      await this.hub.store.setRead(v.userId, unread)
      // The person's other devices follow (Discord's MESSAGE_ACK).
      const position = await this.hub.store.readState(v.userId)
      for (const [channelId] of entries) this.hub.events.send('MESSAGE_ACK', { channel_id: channelId, message_id: position[channelId] ?? null, manual: false }, { userId: v.userId })
      // Hundreds come back at once with Undo of Mark All as Read, and a device asks what counts in each: not where nothing does.
      const waits = unread.length ? await this.hub.search.mentionCounts(v.userId, position, new Set(unread.map(([id]) => id))) : {}
      for (const [channelId] of unread) this.hub.events.send('MESSAGE_ACK', { channel_id: channelId, message_id: position[channelId] ?? null, manual: true, ...(!waits[channelId] && { none: true }) }, { userId: v.userId })
      return send(204, undefined)
    }
    if ((params = match('/client/channels/:id/output', pathname)) && (method === 'PUT' || method === 'DELETE')) {
      await this.channel(v, params['id']!)
      const output = method === 'PUT' ? (await readJson(req))['output'] === true : null
      await this.hub.store.setOutputView(v.userId, params['id']!, output)
      this.hub.events.send('OUTPUT_VIEW', { id: params['id'], output }, { userId: v.userId })
      return send(204, undefined)
    }
    // His tips (tips.ts), for all his devices: { on } turns them on or off, /:tip counts one shown, or { done: true } once he did it.
    if ((method === 'PUT' && pathname === '/client/tips') || ((params = match('/client/tips/:tip', pathname)) && method === 'POST')) {
      const body = await readJson(req)
      if (method === 'PUT') {
        if (typeof body['on'] !== 'boolean') throw new HttpError(400, 'on must be true or false')
        await this.hub.store.setTips(v.userId, body['on'])
      } else {
        const tip = params!['tip']
        if (!isTip(tip)) throw new HttpError(404, 'Unknown tip')
        await this.hub.store.countTip(v.userId, tip, body['done'] === true)
      }
      this.hub.events.send('TIPS', { tips: await this.hub.store.tips(v.userId) }, { userId: v.userId })
      return send(204, undefined)
    }
    // A part of the list over the message box, folded or opened for all his devices (open-lists.ts).
    if (method === 'PUT' && (params = match('/client/open-lists/:list', pathname))) {
      const list = params['list'], open = (await readJson(req))['open']
      if (!isOpenList(list)) throw new HttpError(404, 'Unknown list')
      if (typeof open !== 'boolean') throw new HttpError(400, 'open must be true or false')
      await this.hub.store.setOpenList(v.userId, list, open)
      this.hub.events.send('OPEN_LISTS', { open_lists: await this.hub.store.openLists(v.userId) }, { userId: v.userId })
      return send(204, undefined)
    }
    // Resolve a single open roster, never a guild-wide membership index.
    if (method === 'GET' && (params = match('/client/channels/:id/thread-members', pathname))) {
      const id = params['id']!
      const view = await this.hub.access.view(v.userId)
      const thread = await this.channel(v, id, P.READ_MESSAGE_HISTORY)
      const unknown = () => new HttpError(404, 'Unknown thread')
      if (!THREAD_TYPES.has(thread.type) || !thread.guildId || !view.listed.has(id)) throw unknown()
      const rows = await this.prisma.threadMember.findMany({ where: { channelId: id }, select: { userId: true } })
      // On Discord whoever starts a thread is in it. A thread mirrored from there arrives without its
      // members, so the agent that made it, and works in it, is named here as well.
      const maker = thread.ownerId && !rows.some(row => row.userId === thread.ownerId) ? await this.prisma.user.findUnique({ where: { id: thread.ownerId }, select: { bot: true } }) : null
      if (maker?.bot) rows.push({ userId: thread.ownerId! })
      // As on Discord, everyone who may read the thread sees who is in it, joined or not (before, only
      // those who joined did, so nine in ten threads showed no list). Reading it is checked above.
      // Project only identities already in this server, never profiles or devices.
      const members = await this.prisma.guildMember.findMany({ where: { guildId: thread.guildId, userId: { in: rows.map(row => row.userId) } }, select: { userId: true } })
      // A parent permission change need not delete the thread membership row.
      // Apply the same current read requirement to each projected participant.
      const ids: string[] = []
      for (const { userId } of members) if (await this.hub.access.can(userId, id, P.READ_MESSAGE_HISTORY)) ids.push(userId)
      const current = await this.hub.auth.requireDevice(req)
      if (current.id !== v.device.id || this.hub.userOf(current) !== v.userId || !this.hub.access.isCurrent(view)) throw unknown()
      return send(200, { user_ids: ids })
    }
    // Join Thread and Leave Thread, Discord's PUT and DELETE /channels/{id}/thread-members/@me.
    if ((params = match('/client/channels/:id/thread-members/@me', pathname)) && (method === 'PUT' || method === 'DELETE')) return send(204, await this.threadMembership(v, params['id']!, method === 'PUT'))
    if (method === 'PUT' && pathname === '/client/favourites') {
      const body = await readJson(req)
      const ids = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 && value.length <= 5000 &&
        value.every(id => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id)) && new Set(value).size === value.length
      const { order, previous } = body
      if (!ids(order) || !ids(previous)) throw new HttpError(400, 'Invalid pin order')
      const visible = await this.hub.access.listedChannels(v.userId)
      const ok = await this.hub.store.reorderFavourites(v.userId, visible, previous, order)
      if (!ok) throw new HttpError(409, 'Your pins changed. Try again.')
      return this.publishFavourites(v.userId, favourites => send(200, { favourites }))
    }
    if (method === 'PATCH' && pathname === '/client/server-order') return send(200, await this.moveServers(v.userId, await readJson(req)))
    if ((params = match('/client/favourites/:id', pathname)) && (method === 'PUT' || method === 'DELETE')) {
      if (method === 'PUT') await this.channel(v, params['id']!)
      await this.hub.store.setFavourite(v.userId, params['id']!, method === 'PUT')
      return this.publishFavourites(v.userId, () => send(204, undefined))
    }
    // Close DM and opening it again, the person's own (Discord's Close DM). Only a direct message.
    if ((params = match('/client/closed-dms/:id', pathname)) && (method === 'PUT' || method === 'DELETE')) {
      const channel = await this.channel(v, params['id']!)
      if (channel.type !== 1 && channel.type !== 3) throw new HttpError(400, 'Only a direct message closes')
      await this.hub.store.setDmClosed(v.userId, params['id']!, method === 'PUT')
      // As in the state: only what the person can see, as FAVOURITES_UPDATE does.
      const visible = await this.hub.access.listedChannels(v.userId)
      this.hub.events.send('CLOSED_DMS_UPDATE', { closed_dms: Object.fromEntries(Object.entries(await this.hub.store.closedDms(v.userId)).filter(([id]) => visible.has(id))) }, { userId: v.userId })
      return send(204, undefined)
    }
    // Profile pictures stored with the hub (<hub dir>/media/avatar-<user id>.png), of people the viewer shares a guild with.
    if ((params = match('/client/avatars/:id', pathname)) && method === 'GET') {
      const id = params['id']!.replace(/\D/g, '')
      const user = await this.prisma.user.findUnique({ where: { id } })
      if (!user || (!user.bot && id !== v.userId && !(await this.hub.access.peers(v.userId)).has(id) && !this.hub.friends.of(v.userId).some((f) => f.id === id))) throw new HttpError(404, 'No avatar')
      return this.hub.settings.serveImage(req, res, path.join(this.hub.options.paths.media, `avatar-${id}.png`))
    }
    // Forum posts and welcoming imported people (community.ts).
    if ((params = match('/client/channels/:id/threads', pathname)) && method === 'POST') return send(200, await this.hub.community.forumPost(v, params['id']!, await readJson(req, TEXT_LIMIT)))
    if ((params = match('/client/users/:id/welcome', pathname)) && method === 'POST') {
      try { return send(200, await this.hub.community.welcome(v, params['id']!, (await readJson(req))['again'] === true)) }
      catch (error) {
        if (error instanceof StillSignedIn) return send(error.status, { error: error.message, reason: error.reason, devices: error.devices })
        throw error
      }
    }
    if (method === 'GET' && pathname === '/client/messages/when-uploaded') return send(200, { waiting: await this.hub.waitingSends.list(v) })
    if (method === 'POST' && (params = match('/client/channels/:id/messages/when-uploaded', pathname))) {
      try {
        const { message, waiting } = await this.early(v, params['id']!, await readJson(req, TEXT_LIMIT))
        return message ? send(200, await asRead(this.hub, v.userId, await this.hub.inbox.withInbox(v.userId, message))) : send(202, { waiting: true, ...waiting })
      } catch (error) {
        if (error instanceof SecretRefused) return send(409, { error: error.message, reason: 'looks_secret', spans: error.spans })
        throw error
      }
    }
    if (method === 'POST' && pathname === '/client/left-behind') {
      const { parts } = this.hub.attachments, hubOwner = this.hub.access.isHubOwner(v.userId)
      return send(200, await takeLeftBehind(req, {
        begin: (file) => parts.begin({ ...file, device: device.id, hubOwner }),
        post: async (channelId, body) => void (await this.early(v, channelId, body)),
        bring: (id, bytes) => parts.part(id, device.id, 0, bytes, true),
      }))
    }
    if (method === 'DELETE' && (params = match('/client/channels/:id/messages/when-uploaded/:nonce', pathname))) {
      const sent = await this.hub.waitingSends.cancel(v, params['id']!, nonceOf(params['nonce'])!)
      return sent ? send(409, { error: 'It is sent already', message_id: sent }) : send(204, undefined)
    }
    if ((params = match('/client/channels/:id/messages', pathname))) {
      if (method === 'GET') return send(200, await this.messages(v, params['id']!, new URL(req.url ?? '/', 'http://x').searchParams))
      if (method === 'POST') {
        const body = await readJson(req, TEXT_LIMIT)
        await this.hub.passes.take(v, params['id']!, body)
        try {
          checkForSecrets(body)
        } catch (error) {
          if (error instanceof SecretRefused) return send(409, { error: error.message, reason: 'looks_secret', spans: error.spans })
          throw error
        }
        const channelId = params['id']!
        const { message, replay } = await this.submitMessage(v, channelId, body)
        if (!replay) return send(200, await asRead(this.hub, v.userId, await this.hub.inbox.withInbox(v.userId, message)))
        // Only the send is shared. Each retry must still be readable by this
        // device. A changed projection retries reads, never the send or announcement.
        const version = () => this.hub.events.history(id => id === channelId, v.userId)
        for (let attempt = 0; attempt < 3; attempt++) {
          const before = version()
          const { inbox } = await this.hub.inbox.withInbox(v.userId, message)
          const grant = this.hub.access.generation
          const channel = await this.channel(v, channelId, P.READ_MESSAGE_HISTORY)
          const device = await this.hub.auth.requireDevice(req)
          if (device.id !== v.device.id || this.hub.userOf(device) !== v.userId) throw new HttpError(404, 'Unknown channel')
          const author = await this.prisma.user.findUniqueOrThrow({ where: { id: v.userId } })
          const row = await this.sentRow(v, channelId, message.id)
          const after = version()
          if (grant !== this.hub.access.generation || before.instance !== after.instance || before.versions[channelId] !== after.versions[channelId]) continue
          return send(200, await asRead(this.hub, v.userId, { ...messageToAPI(row, author, channel.guildId ?? undefined), ...(inbox && { inbox }) }))
        }
        throw new HttpError(409, 'The chat changed meanwhile. Try again.')
      }
    }
    if (method === 'POST' && (params = match('/client/channels/:id/messages/:mid/threads', pathname))) return send(200, await this.startThread(v, params['id']!, params['mid']!, await readJson(req, TEXT_LIMIT)))
    if (method === 'POST' && (params = match('/client/channels/:id/messages/bulk-delete', pathname))) {
      return send(200, await this.deleteSelectedMessages(v, params['id']!, selectedIds(await readJson(req))))
    }
    if ((params = match('/client/channels/:id/private-replies/:mid', pathname)) && method === 'DELETE') {
      const id = params['mid']!, channelId = params['id']!
      await this.channel(v, channelId)
      const privateReplies = this.hub.twin.privateReplies
      if (privateReplies?.forUser(v.userId, channelId, id)) privateReplies.remove(id)
      return send(204, undefined)
    }
    if (method === 'POST' && (params = match('/client/channels/:id/messages/:mid/delete-if-unchanged', pathname))) {
      const body = await readJson(req)
      const expected = body['expected_revision']
      if (Object.keys(body).length !== 1 || typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected)) throw new HttpError(400, 'Send the original expected_revision only.')
      return send(204, await this.deleteMessage(v, params['id']!, params['mid']!, { req, expected }))
    }
    if ((params = match('/client/channels/:id/messages/:mid', pathname))) {
      if (method === 'GET') {
        const channelId = params['id']!, id = params['mid']!
        const view = await this.hub.access.view(v.userId)
        const channel = await this.channel(v, channelId, P.READ_MESSAGE_HISTORY)
        const row = await this.prisma.message.findUnique({ where: { id } })
        if (!row || row.channelId !== channelId) throw new HttpError(404, 'Unknown message')
        const [message] = await this.toClient(v, [row], () => channel.guildId ?? undefined)
        const device = await this.hub.auth.requireDevice(req)
        if (device.id !== v.device.id || this.hub.userOf(device) !== v.userId || !this.hub.access.isCurrent(view)) throw new HttpError(404, 'Unknown message')
        return send(200, message)
      }
      if (method === 'PATCH') {
        const body = await readJson(req, TEXT_LIMIT)
        if ('flags' in body) throw new HttpError(400, 'Message flags cannot be set directly')
        if ('suppress_embeds' in body) {
          const stamp = body['edited_timestamp']
          if (body['suppress_embeds'] !== true || Object.keys(body).length !== 2 || !(stamp === null || typeof stamp === 'string')) {
            throw new HttpError(400, 'Send suppress_embeds: true and the last edited_timestamp only')
          }
          return send(200, await asRead(this.hub, v.userId, await this.suppressEmbeds(req, v, params['id']!, params['mid']!, stamp)))
        }
        await this.hub.passes.take(v, params['id']!, body)
        try {
          checkForSecrets(body)
        } catch (error) {
          if (error instanceof SecretRefused) return send(409, { error: error.message, reason: 'looks_secret', spans: error.spans })
          throw error
        }
        return send(200, await asRead(this.hub, v.userId, await this.editMessage(v, params['id']!, params['mid']!, body)))
      }
      if (method === 'DELETE') return send(204, await this.deleteMessage(v, params['id']!, params['mid']!))
    }
    // A copy of a video of this message that every app can play: asked for by an app that cannot show it (video-copies.ts).
    if (method === 'POST' && (params = match('/client/channels/:id/messages/:mid/playable/:file', pathname))) {
      const { id: channelId, mid, file } = params as { id: string; mid: string; file: string }
      const message = await this.messageIn(v, channelId, mid, P.READ_MESSAGE_HISTORY)
      const row = /^\d{1,20}$/.test(file) && [message.attachments, message.components, message.extra].some((part) => this.hub.attachments.signedIn(part, file)) ? await this.hub.store.getAttachment(file) : null
      if (!row || !(await this.hub.attachments.whole(row))) throw new HttpError(404, 'Unknown attachment')
      const about = { channel_id: channelId, message_id: mid, attachment_id: file }
      const url = (copy: VideoCopy) => copy.state === 'ready' ? { url: `/attachments/${file}/${encodeURIComponent(row.filename)}?playable=1`, content_type: COPY_TYPE } : {}
      return send(200, await this.hub.attachments.videos.want(row, `${channelId}/${mid}`, (copy) => this.hub.events.send('VIDEO_COPY', { ...about, ...copy, ...url(copy) }, { channelId })).then((copy) => ({ ...copy, ...url(copy) })))
    }
    if ((params = match('/client/channels/:id/messages/:mid/poll', pathname)) && (method === 'GET' || method === 'PUT')) {
      const body = method === 'PUT' ? await readJson(req, 4096) : null
      const permission = P.READ_MESSAGE_HISTORY | (body ? P.ADD_REACTIONS : 0n)
      const channel = params['id']!
      const row = await this.messageIn(v, channel, params['mid']!, permission)
      const read = async () => {
        const message = (await this.toClient(v, [row], () => undefined))[0]!
        // Projecting counts can outlive the viewer's access or the poll itself.
        // Recheck before accepting a ballot and before returning private results.
        const current = await this.prisma.message.findUnique({ where: { id: row.id }, select: { extra: true, channelId: true } })
        const device = await this.hub.auth.requireDevice(req)
        if (device.id !== v.device.id || this.hub.userOf(device) !== v.userId) throw new HttpError(403, 'Viewer changed')
        await this.channel(v, channel, permission)
        if (!current || current.channelId !== row.channelId) throw new HttpError(404, 'Unknown poll')
        if (current.extra !== row.extra) throw new HttpError(409, 'Poll changed')
        return message
      }
      const message = await read()
      const poll = message.poll
      if (!poll) throw new HttpError(404, 'Unknown poll')
      if (!body) return send(200, poll)
      if ('origin' in message || 'discord_echo' in message) throw new HttpError(403, 'This poll is read-only')
      const answers = body['answers']
      if (!Array.isArray(answers) || (!poll.allow_multiselect && answers.length > 1) || new Set(answers).size !== answers.length || answers.some(id => !poll.answers.some(a => a.answer_id === id))) throw new HttpError(400, 'Invalid ballot')
      if (poll.results?.is_finalized || (poll.expiry != null && !(Date.parse(poll.expiry) > Date.now()))) throw new HttpError(409, 'Poll closed')
      await this.hub.store.ballot(row.id, row.channelId, v.userId, answers)
      this.hub.events.send('POLL_CHANGED', { message_id: row.id }, { channelId: row.channelId })
      return send(200, (await read()).poll)
    }
    // Who reacted with an emoji, as Discord's GET .../reactions/{emoji}: users by ID, after= and limit= (1-100, default 25).
    if ((params = match('/client/channels/:id/messages/:mid/reactions/:emoji', pathname)) && method === 'GET') {
      const message = await this.messageIn(v, params['id']!, params['mid']!, P.READ_MESSAGE_HISTORY)
      const query = new URL(req.url ?? '/', 'http://x').searchParams
      const limit = Math.min(Math.max(Number(query.get('limit')) || 25, 1), 100)
      const after = /^\d{1,20}$/.test(query.get('after') ?? '') ? query.get('after')! : ''
      const ids = (await this.prisma.reaction.findMany({ where: { messageId: message.id, emoji: params['emoji']! }, select: { userId: true } }))
        .map((r) => r.userId).filter((id) => compareSnowflakes(id, after) > 0).sort(compareSnowflakes).slice(0, limit)
      const users = new Map((await this.prisma.user.findMany({ where: { id: { in: ids } } })).map((u) => [u.id, u]))
      return send(200, ids.flatMap((id) => (users.has(id) ? [userToAPI(users.get(id)!)] : [])))
    }
    // ?everyone=1: every reaction with the emoji (Discord's DELETE .../reactions/{emoji}, which here
    // without it removes one's own, as apps before it send).
    if ((params = match('/client/channels/:id/messages/:mid/reactions/:emoji', pathname)) && method === 'DELETE' && new URL(req.url ?? '/', 'http://x').searchParams.get('everyone') === '1') {
      await this.messageIn(v, params['id']!, params['mid']!, P.MANAGE_MESSAGES)
      await this.removeReactions(params['id']!, params['mid']!, { emoji: params['emoji']! })
      return send(204, undefined)
    }
    if ((params = match('/client/channels/:id/messages/:mid/reactions/:emoji', pathname)) && (method === 'PUT' || method === 'DELETE')) {
      await this.messageIn(v, params['id']!, params['mid']!, method === 'PUT' ? P.ADD_REACTIONS : 0n)
      if (method === 'PUT') this.hub.friends.shows(params['id']!, params['emoji']!)
      await this.hub.twin.simulateUserReaction({ channelId: params['id']!, messageId: params['mid']!, userId: v.userId, emoji: params['emoji']!, remove: method === 'DELETE' })
      return send(204, undefined)
    }
    // One person's reaction (Discord's DELETE .../reactions/{emoji}/{user}): another's needs Manage Messages.
    if ((params = match('/client/channels/:id/messages/:mid/reactions/:emoji/:user', pathname)) && method === 'DELETE') {
      const user = /^\d{1,20}$/.test(params['user']!) ? params['user']! : params['user'] === '@me' ? v.userId : (() => { throw new HttpError(400, 'user must be a user id') })()
      await this.messageIn(v, params['id']!, params['mid']!, user === v.userId ? 0n : P.MANAGE_MESSAGES)
      await this.removeReactions(params['id']!, params['mid']!, { emoji: params['emoji']!, userId: user })
      return send(204, undefined)
    }
    // All reactions of a message (Discord's DELETE .../reactions).
    if ((params = match('/client/channels/:id/messages/:mid/reactions', pathname)) && method === 'DELETE') {
      await this.messageIn(v, params['id']!, params['mid']!, P.MANAGE_MESSAGES)
      await this.removeReactions(params['id']!, params['mid']!, {})
      return send(204, undefined)
    }
    if ((params = match('/client/channels/:id', pathname)) && method === 'PATCH') return send(200, await this.patchThread(v, params['id']!, await readJson(req)))
    if ((params = match('/client/channels/:id', pathname)) && method === 'GET') {
      const id = params['id']!
      // That it was deleted is for the hub's owner alone: another would learn of a chat he was never shown.
      const deleted = this.hub.access.isHubOwner(v.userId) && !(await this.prisma.channel.findUnique({ where: { id }, select: { id: true } })) ? await this.hub.goneChats.of(id) : undefined
      return deleted ? send(404, { error: 'Unknown channel', deleted }) : send(200, await this.channelById(v, id))
    }
    if (method === 'GET' && pathname === '/client/search') {
      const query = new URL(req.url ?? '/', 'http://x').searchParams
      return send(200, await this.search(v, query.get('q') ?? '', {
        offset: Number(query.get('offset')) || 0, order: query.get('order') === 'oldest' ? 'oldest' : query.get('order') === 'relevance' ? 'relevance' : 'newest',
        context: query.get('context') === '1', zone: query.get('zone'),
        channelId: query.get('channel_id'), guildId: query.get('guild_id'),
      }))
    }
    // Plans and keys the agents run on (plan-usage.ts): the hub owner's alone.
    if (method === 'GET' && pathname === '/client/usage/plans') {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner sees plans and keys')
      return send(200, await this.hub.planUsage.read())
    }
    if (pathname.startsWith('/client/usage/plans/')) {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner changes plans and keys')
      const acted = await this.hub.planUsage.handleClient(req, pathname, v.userId)
      if (acted !== undefined) return send(200, acted)
    }
    if (pathname === '/client/usage/sign-ins' || pathname.startsWith('/client/usage/sign-ins/')) {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner signs its computers in')
      return send(200, await this.hub.planUsage.signIns.handleClient(req, pathname, v.userId))
    }
    // His Discord servers the hub does not hold (discord-servers.ts): the hub owner's alone.
    if (pathname.startsWith('/client/setup/discord-servers')) {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner checks Discord servers')
      if (method === 'GET' && pathname === '/client/setup/discord-servers') return send(200, await this.hub.discordServers.inventory())
      if (method === 'POST' && pathname === '/client/setup/discord-servers/check') return send(200, this.hub.discordServers.begin(v.device.id))
    }
    // The films of Help (help-films.ts): the same for everybody, and nothing of anybody's.
    const film = method === 'GET' ? /^\/client\/help\/([0-9a-f]{12})\/([a-z-]+\.[a-z0-9]+)$/.exec(pathname) : null
    if (film) return this.films.serve(req, res, film[1]!, film[2]!)
    // Settings, Setup and health (setup-health.ts): what is set up on the hub machine, the owner's alone.
    if (method === 'GET' && pathname === '/client/setup/health') {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner sees setup and health')
      return send(200, await this.health.read(new URL(req.url ?? '/', 'http://x').searchParams.get('fresh') === '1', v.device.id))
    }
    // An agent on the hub's own computer (connect-machine.ts). It installs and starts something there,
    // so only the owner, sitting at that computer, starts it; his other devices see how far it is.
    if (pathname === '/client/setup/machine' && (method === 'GET' || method === 'POST' || method === 'DELETE')) {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner connects its computer')
      const here = this.hub.atThisComputer(req)
      // An agent that was set up there and has stopped is started again from any of his devices.
      const starts = method === 'POST' && !here && (await localMachine(this.hub.options.paths, here, await this.hub.sessions.computers())).starts
      if (method !== 'GET' && !here && !starts) throw new HttpError(403, 'Open Vocorum on the hub computer to connect it')
      if (method === 'POST' && !setsUpHere()) throw new HttpError(404, 'Not on this computer yet')
      if (method === 'POST') await startConnect(this.hub.options.paths, path.resolve(import.meta.dirname, '..'))
      if (method === 'DELETE') await cancelConnect(this.hub.options.paths)
      return send(method === 'POST' ? 202 : 200, await localMachine(this.hub.options.paths, here, await this.hub.sessions.computers(), await this.hub.homeGeneral()))
    }
    // The hub's computer stays awake while it is plugged in (keep-awake.ts): its owner's, from any of his devices.
    if (pathname === '/client/setup/awake' && (method === 'GET' || method === 'PUT')) {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner sets up its computer')
      const { awake, keepAwake } = await import('./keep-awake.ts')
      if (method === 'GET') return send(200, { ...await awake(this.hub.options.paths), sleeps: this.hub.sleep.says().sleeps })
      const { on } = await readJson<{ on?: unknown }>(req)
      if (typeof on !== 'boolean') throw new HttpError(400, 'on is true or false')
      return send(200, { ...await keepAwake(this.hub.options.paths, on), sleeps: this.hub.sleep.says().sleeps })
    }
    // The same for whoever has no Kimaki there (discord/bring.ts): from any device of the owner's, as it only reads on Discord.
    const bring = /^\/client\/setup\/bring(?:\/(\d{15,21}))?$/.exec(pathname)
    if (bring) {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner moves from Discord')
      const { paths } = this.hub.options
      if (method === 'POST' && bring[1]) await bringServer(paths, bring[1])
      else if (method === 'POST') {
        const you = await takeToken(paths, (await readJson<{ token?: unknown }>(req)).token, Boolean(this.hub.options.config.ownerDiscordIds?.length))
        if (you) this.isOnDiscord(you)
      } else if (method === 'DELETE' && !bring[1]) {
        const other = await forgetBot(paths)
        if (other) this.isOnDiscord(other, false)
      } else if (method !== 'GET' || bring[1]) throw new HttpError(405, 'Not here')
      return send(200, await bringNow(paths))
    }
    // Move from Discord (discord/connect.ts): it stops and starts programs there, so it is begun at that computer too.
    // Started again, caught up or given back it is from any device of the owner's.
    if (pathname === '/client/setup/discord' && (method === 'GET' || method === 'POST' || method === 'PATCH' || method === 'DELETE')) {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner moves from Discord')
      const here = this.hub.atThisComputer(req), { paths } = this.hub.options
      if (method === 'POST') {
        if (!here) throw new HttpError(403, 'Open Vocorum on the hub computer to move from Discord')
        const { copy } = await readJson<{ copy?: unknown }>(req)
        if (typeof copy !== 'boolean') throw new HttpError(400, 'copy: true or false')
        await begin(paths, copy)
      }
      if (method === 'PATCH') await mend(paths)
      if (method === 'DELETE') await begin(paths, null)
      return send(method === 'GET' ? 200 : 202, await moveNow(paths, here))
    }
    // His other devices (reach.ts): it opens a port on his private network, so only at that computer, by its owner.
    if (pathname === '/client/setup/reach' && (method === 'GET' || method === 'POST' || method === 'PUT')) {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner lets other devices in')
      if (!this.hub.atThisComputer(req)) throw new HttpError(403, 'Open Vocorum on the hub computer for this')
      const { openToDevices, reach, wakeTailscale } = await import('./reach.ts')
      const { paths, config } = this.hub.options
      if (method === 'PUT') return send(200, await wakeTailscale(paths, this.hub.ownWay))
      if (method === 'GET') return send(200, await reach(paths, config, this.hub.store, this.hub.ownWay))
      const { account } = await readJson<{ account?: unknown }>(req)
      return send(202, await openToDevices(paths, config, this.hub.store, path.resolve(import.meta.dirname, '..'), this.hub.ownWay, typeof account === 'string' ? account : undefined))
    }
    // Every browser pairs, also the one on the hub's computer (local-access.ts).
    const closed = await this.hub.localAccess.handleClient(req, pathname, v, typeof req.headers.origin === 'string' ? req.headers.origin : null)
    if (closed !== undefined) return send(200, closed)
    // Talk on the hub's computer (talk-choice.ts): the owner's alone, from any of his devices. It fetches and runs only
    // what is named with its hash in the hub itself.
    if (pathname === '/client/talk/setup' && (method === 'GET' || method === 'PUT')) {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner sets up Talk')
      if (method === 'GET') return send(200, await talkChoice(this.hub.options.paths, this.hub.store))
      const { strength, voice } = await readJson<{ strength?: unknown; voice?: unknown }>(req)
      if (voice !== undefined) return send(200, await chooseTalkVoice(this.hub.options.paths, this.hub.store, voice))
      if (strength !== 'best' && strength !== 'light' && strength !== 'none') throw new HttpError(400, 'strength: best, light or none')
      const was = strength === 'none' && (await talkChoice(this.hub.options.paths, this.hub.store)).state === 'on'
      const made = await chooseTalk(this.hub.options.paths, this.hub.store, strength)
      // A download taken back is no Talk he did not want: it is offered as before.
      if (strength !== 'none' || was) wants(this.hub.options.paths, 'talk', !was)
      return send(200, made)
    }
    // All that is possible beside the agent, with one press for what is not on (extras.ts): the owner's alone.
    if (pathname === '/client/setup/extras' && (method === 'GET' || method === 'POST')) {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner sets this up')
      return send(200, method === 'GET' ? await extras(this.hub) : await turnOn(this.hub, (await readJson<{ ids?: unknown }>(req)).ids))
    }
    // Voice notes written out on the hub's computer (voice-notes.ts): the owner's alone, from any of his devices.
    if (pathname === '/client/voice-notes/setup' && (method === 'GET' || method === 'PUT')) {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner sets this up')
      const noteOf = (channel: unknown, message: unknown) => (typeof channel === 'string' && typeof message === 'string' ? { channel, message } : undefined)
      const asked = new URL(req.url ?? '/', 'http://x').searchParams
      if (method === 'GET') return send(200, await this.hub.voiceNotes.state(noteOf(asked.get('channel'), asked.get('message'))))
      const body = await readJson<{ on?: unknown; sound?: unknown; channel?: unknown; message?: unknown }>(req)
      if (typeof body.on !== 'boolean') throw new HttpError(400, 'on: true or false')
      // Only what reads the recordings was being fetched: what writes them out stays.
      if (!body.on && body.sound === true) {
        cancelFfmpeg(this.hub.options.paths)
        return send(200, this.hub.voiceNotes.state())
      }
      const was = !body.on && this.hub.voiceNotes.state().state === 'on'
      const made = await this.hub.voiceNotes.choose(body.on, noteOf(body.channel, body.message))
      if (body.on || was) wants(this.hub.options.paths, 'voice-notes', !was)
      return send(200, made)
    }
    // Before the app says under his message in Home #general that an agent will answer it.
    if (method === 'PUT' && pathname === '/client/setup/machine/promised') {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner connects its computer')
      const id = String((await readJson<{ message_id?: unknown }>(req)).message_id ?? '')
      const row = await this.hub.twin.prisma.message.findUnique({ where: { id }, select: { id: true, authorId: true, channelId: true, timestamp: true } })
      if (!row || row.authorId !== v.userId || row.channelId !== await this.hub.homeGeneral()) throw new HttpError(404, 'Not a message of yours in Home #general')
      const { agent } = await this.hub.sessions.computers()
      return send(200, { promised: (agent === 'none' || agent === 'setup') && (hears(this.hub.options.paths, row.channelId) || promise(this.hub.options.paths, row)) })
    }
    if (method === 'POST' && pathname === '/client/setup/health/ignore') {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner changes setup and health')
      const body = await readJson<{ id?: unknown; ignored?: unknown }>(req)
      return send(200, await this.health.ignore(String(body.id ?? ''), body.ignored === true))
    }
    if (method === 'POST' && pathname === '/client/setup/health/cure') {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner changes setup and health')
      const opens = await cure(this.hub, String((await readJson<{ id?: unknown }>(req)).id ?? '')).finally(() => this.health.changed())
      return opens ? send(200, { opens }) : send(204, undefined)
    }
    if (method === 'POST' && pathname === '/client/setup/health/confirm-account') {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner confirms his Discord account')
      return send(200, await this.health.confirmAccount(String((await readJson<{ account?: unknown }>(req)).account ?? ''), v.device.id))
    }
    if (method === 'POST' && pathname === '/client/setup/health/import') {
      if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner brings servers over')
      return send(200, await this.health.bringOver(String((await readJson<{ server?: unknown }>(req)).server ?? '')))
    }
    // The hub machine's services are the hub owner's alone.
    if (pathname.startsWith('/client/services') && !this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner manages services')
    if (method === 'GET' && pathname === '/client/services') return send(200, { available: await this.hub.sessions.services.available, services: this.hub.sessions.services.list(), host: this.hub.sessions.services.host(), replicas: await readReplicaStatus(this.hub.options.paths.root) })
    if (method === 'GET' && pathname === '/client/services/programs') return send(200, { programs: await this.hub.sessions.services.programs() })
    if (method === 'POST' && pathname === '/client/services/programs/stop') {
      const { ids } = await readJson<{ ids?: unknown }>(req)
      if (!Array.isArray(ids) || !ids.length || ids.length > 50 || !ids.every((id) => typeof id === 'string' && /^[\w.:@-]{1,120}$/.test(id))) throw new HttpError(400, 'ids must be a list of programs')
      return send(200, await this.hub.sessions.services.stopPrograms([...new Set(ids as string[])]))
    }
    if ((params = match('/client/services/:unit/events', pathname)) && method === 'GET') {
      const unit = decodeURIComponent(params['unit']!)
      return send(200, { events: await this.hub.store.serviceEvents(unit), usage: this.hub.sessions.services.usage(unit) })
    }
    if ((params = match('/client/services/:unit/log', pathname)) && method === 'GET') {
      const lines = await this.hub.sessions.services.log(decodeURIComponent(params['unit']!)).catch((e: unknown) => { throw e instanceof HttpError ? e : new HttpError(502, 'The log was not read') })
      return send(200, { lines })
    }
    if ((params = match('/client/services/:unit/:verb', pathname)) && method === 'POST') {
      const verb = SERVICE_VERBS.find((v) => v === params!['verb'])
      if (!verb) throw new HttpError(400, 'Bad action')
      const outcome = await this.hub.sessions.services.control(decodeURIComponent(params['unit']!), verb).catch((e: Error) => {
        throw e instanceof HttpError ? e : new HttpError(e.message === 'Unknown service' ? 404 : 500, e.message)
      })
      return send(200, { services: this.hub.sessions.services.list(), outcome })
    }
    if ((params = match('/client/channels/:id/links', pathname)) && method === 'GET') {
      await this.channel(v, params['id']!, P.READ_MESSAGE_HISTORY)
      const view = await this.hub.access.view(v.userId)
      const links = (await this.hub.sessions.links.of(params['id']!, readable(view))).filter((link) => view.listed.has(link.id))
      return send(200, { links: this.hub.access.isHubOwner(v.userId) ? [...this.hub.friends.jobs.linksOf(params['id']!), ...links] : links })
    }
    const mode = await this.hub.channelCoordinator.handleClient(req, pathname, v)
    if (mode !== undefined) return send(200, mode)
    const handled = await this.hub.settings.handle(req, res, pathname, v)
    if (handled === null) return
    if (handled !== undefined) return send(200, handled)
    const ui = await this.hub.uiBundles.handle(req, res, pathname, v)
    if (ui === null) return
    if (ui !== undefined) return send(200, ui)
    const icon = await this.hub.machineIcons.handle(req, res, pathname, v)
    if (icon === null) return
    if (icon !== undefined) return send(200, icon)
    const direct = await this.hub.dms.handleClient(req, pathname, v)
    if (direct !== undefined) return send(200, direct)
    if (pathname.startsWith('/client/shares') || pathname.startsWith('/client/people/')) {
      const shared = await this.hub.shares.handle(req, pathname, v)
      if (shared !== undefined) return shared === null ? send(204, undefined) : send(200, shared)
    }
    if (pathname.startsWith('/client/people/')) {
      const ended = await this.hub.fullAccess.handle(req, pathname, v)
      if (ended !== undefined) return ended === null ? send(204, undefined) : send(200, ended)
    }
    if (pathname === '/client/computers' || pathname.startsWith('/client/computers/')) {
      const added = await this.hub.addComputer.handleClient(req, pathname, v, typeof req.headers.origin === 'string' ? req.headers.origin : null)
      if (added !== undefined) return added === null ? send(204, undefined) : send(200, added)
    }
    // A call in a direct message (dm-calls.ts). Joining it is /client/voice.
    if (method === 'POST' && (params = match('/client/channels/:id/call/decline', pathname))) {
      await this.channel(v, params['id']!)
      this.hub.dmCalls.decline(params['id']!, v.userId)
      return send(204, undefined)
    }
    if (method === 'POST' && (params = match('/client/channels/:id/call/ring', pathname))) {
      await this.channel(v, params['id']!)
      this.hub.dmCalls.ring(params['id']!, v.userId)
      return send(204, undefined)
    }
    if (method === 'GET' && pathname === '/client/routines') return send(200, await this.hub.routines.list(v.userId))
    let scheduled: unknown
    try {
      scheduled = await this.hub.schedules.handleClient(req, pathname, v)
    } catch (error) {
      if (error instanceof ScheduleChanged) return send(409, { error: error.message, schedule: error.schedule })
      if (error instanceof MayHaveSent) return send(409, { error: error.message, reason: 'may_have_sent' })
      throw error
    }
    if (scheduled !== undefined) return send(200, scheduled)
    const previewing = await this.hub.linkPreviews.handleClient(req, pathname, v)
    if (previewing !== undefined) return send(200, previewing)
    const recorded = await this.hub.telemetry.handleClient(req, pathname, v, new URL(req.url ?? '/', 'http://x').searchParams)
    if (recorded !== undefined) return method === 'POST' && pathname === '/client/telemetry' ? sendUnkept(res, 200, recorded) : send(200, recorded)
    const copying = await this.hub.discordCopy.handleClient(req, pathname, v)
    if (copying !== undefined) return send(200, copying)
    const fixtures = await this.hub.fixtures.handleClient(req, pathname, v)
    if (fixtures !== undefined) return send(200, fixtures)
    const befriended = await this.hub.friends.handleClient(req, pathname, v)
    if (befriended !== undefined) return send(200, befriended)
    // The keys an agent asked for (secret-asks.ts): a refusal says which names are taken, or how it ended elsewhere.
    const passed = await this.hub.passes.handleClient(req, pathname, v)
    if (passed !== undefined) return send(passed === null ? 204 : 200, passed ?? undefined)
    try {
      const asked = await this.hub.secretAsks.handleClient(req, pathname, v)
      if (asked !== undefined) return send(200, asked)
    } catch (error) {
      if (error instanceof NamesTaken) return send(409, { error: error.message, reason: 'taken', names: error.names })
      if (error instanceof AskSettled) return send(409, { error: error.message, reason: 'settled', ask: error.ask })
      throw error
    }
    const back = await this.hub.bringBack.handleClient(req, pathname, v)
    if (back !== undefined) return send(200, back)
    const backup = await this.hub.nightCopies.handleClient(req, pathname, v, typeof req.headers.origin === 'string' ? req.headers.origin : null)
    if (backup !== undefined) return send(200, backup)
    const vaulted = await this.hub.vault.handleClient(req, pathname, v, typeof req.headers.origin === 'string' ? req.headers.origin : null)
    const terminal = await this.hub.terminal.handleClient(req, pathname, v, typeof req.headers.origin === 'string' ? req.headers.origin : null)
    if (terminal !== undefined) return send(200, terminal)
    const machines = await this.hub.machineLive.handleClient(req, pathname, v)
    if (machines !== undefined) return send(200, machines)
    const projects = await this.hub.machineProjects.handleClient(req, pathname, v)
    if (projects !== undefined) return send(200, projects)
    if (vaulted !== undefined) return send(200, vaulted)
    const requested = await this.hub.requests.handleClient(req, pathname, v, typeof req.headers.origin === 'string' ? req.headers.origin : null)
    if (requested !== undefined) return send(200, requested)
    let updating: unknown
    try {
      updating = await this.hub.updates.handleClient(req, pathname, v.userId)
    } catch (error) {
      if (error instanceof UpdateRefused) return send(409, { error: error.message, summary: error.summary })
      throw error
    }
    if (updating !== undefined) return send(200, updating)
    let managed
    try {
      managed = await this.hub.members.handle(req, pathname, v)
    } catch (error) {
      if (error instanceof KnownPerson) return send(error.status, { error: error.message, reason: error.reason, user: error.user })
      throw error
    }
    if (managed !== undefined) return send(200, managed)
    if (method === 'GET' && pathname === '/client/inbox') return send(200, await this.inbox(v, new URL(req.url ?? '/', 'http://x').searchParams))
    if (method === 'POST' && pathname === '/client/inbox/alerts') return send(200, await this.acknowledgeAlerts(v, await readJson(req)))
    if (method === 'POST' && (pathname === '/client/mentions/dismiss' || pathname === '/client/mentions/restore')) return send(200, await this.dismissMentions(v, await readJson(req, TEXT_LIMIT), pathname.endsWith('/restore')))
    if (method === 'GET' && pathname === '/client/notifications') return send(200, await this.notificationState(v))
    if ((params = match('/client/guilds/:id/settings', pathname)) && method === 'PATCH') return send(200, await this.setGuildSettings(v, params['id']!, await readJson(req)))
    if ((params = match('/client/notifications/:scope', pathname)) && method === 'PUT') return send(200, await this.setNotification(v, params['scope']!, await readJson(req)))
    if (pathname === '/client/push' && method === 'PUT') return send(204, await this.subscribe(v, await readJson(req)))
    if (pathname === '/client/push' && method === 'DELETE') {
      await this.hub.store.deletePushSubscription(device.id)
      return send(204, undefined)
    }
    if (pathname === '/client/push/test' && method === 'POST') return send(200, await this.hub.notifications.test(device))
    // The page's worker, as an alert comes; later, with when it was, where the hub could not be reached then.
    if (pathname === '/client/push/arrived' && method === 'POST') {
      const { at } = await readJson<{ at?: unknown }>(req)
      this.hub.notifications.arrived(device.id, typeof at === 'number' && Number.isSafeInteger(at) && at > 0 ? at : undefined)
      return send(204, undefined)
    }
    if ((params = match('/client/channels/:id/pins', pathname)) && method === 'GET') return send(200, await this.pins(v, params['id']!))
    if ((params = match('/client/channels/:id/pins/:mid', pathname)) && (method === 'PUT' || method === 'DELETE')) {
      const message = await this.messageIn(v, params['id']!, params['mid']!)
      if (!(await this.hub.access.can(v.userId, params['id']!, P.MANAGE_MESSAGES)) && !(await this.hub.access.can(v.userId, params['id']!, P.PIN_MESSAGES))) throw new HttpError(403, 'You cannot pin messages here')
      // `undo`: unpinned by mistake. It is pinned as before, not anew: the chat says nothing.
      const { undo } = method === 'PUT' ? await readJson<{ undo?: unknown }>(req) : {}
      await this.hub.twin.simulateUserPin({ channelId: message.channelId, messageId: message.id, userId: v.userId, pinned: method === 'PUT', quiet: undo === true })
      return send(204, undefined)
    }
    // Bookmarks (Discord's saved messages): private, on every device of this person.
    if (method === 'GET' && pathname === '/client/bookmarks') return send(200, { bookmarks: await this.bookmarks(v) })
    if ((params = match('/client/bookmarks/:id/:mid', pathname)) && (method === 'PUT' || method === 'DELETE')) {
      if (method === 'DELETE') {
        if (await this.hub.store.setBookmark(v.userId, params['id']!, params['mid']!, false)) this.hub.events.send('SAVED_MESSAGE_DELETE', { channel_id: params['id'], message_id: params['mid'] }, { userId: v.userId })
        return send(204, undefined)
      }
      const message = await this.messageIn(v, params['id']!, params['mid']!, P.READ_MESSAGE_HISTORY)
      // `undo`: when it was saved, for one taken away by mistake: it stands where it stood.
      const { undo } = await readJson<{ undo?: unknown }>(req), was = typeof undo === 'string' ? Date.parse(undo) : NaN
      const added = await this.hub.store.setBookmark(v.userId, message.channelId, message.id, true, was <= Date.now() ? was : undefined)
      const [entry] = await this.bookmarks(v, message.id)
      if (!entry && !added) throw new HttpError(400, `You can keep ${BOOKMARKS_MAX} bookmarks. Remove one to save another.`)
      if (!entry) throw new HttpError(404, 'Unknown message')
      if (added) this.hub.events.send('SAVED_MESSAGE_CREATE', entry, { userId: v.userId, channelId: message.channelId,
        shape: async user => await this.hub.access.can(user, message.channelId, P.READ_MESSAGE_HISTORY) ? entry : null })
      return send(200, entry)
    }
    // A file of any size as the raw body (x-filename: its name, URI-encoded), or a multipart form.
    if (method === 'POST' && pathname === '/client/uploads')
      return send(200, String(req.headers['content-type'] ?? '').startsWith('multipart/form-data') ? await this.upload(req, device) : await this.uploadStream(req, device))
    if (method === 'POST' && pathname === '/client/uploads/parts') {
      const asked = new URL(req.url ?? '/', 'http://x').searchParams
      const size = asked.get('size') ?? req.headers['x-size'], voice = spokenOf(asked.get('voice'), asked.get('durationSecs'), asked.get('waveform'))
      return send(200, await this.hub.attachments.parts.begin({ device: device.id, hubOwner: this.hub.access.isHubOwner(v.userId), ...(typeof req.headers['x-upload-named'] === 'string' && { named: req.headers['x-upload-named'] }), key: asked.get('key') ?? String(req.headers['x-upload-key'] ?? ''), size: typeof size === 'string' && /^\d{1,15}$/.test(size) ? Number(size) : -1, ...namedFile(req), ...(voice && { voice, type: String(req.headers['content-type'] || 'application/octet-stream') }) }))
    }
    if ((params = match('/client/uploads/parts/:id', pathname)) && method === 'PUT') {
      const asked = new URL(req.url ?? '/', 'http://x').searchParams, at = asked.get('at') ?? ''
      if (!/^\d{1,15}$/.test(at)) throw new HttpError(400, 'at must be where this part begins')
      const { ok, have } = await this.hub.attachments.parts.part(params['id']!, device.id, Number(at), req, asked.get('again') === '1')
      return send(ok ? 200 : 409, { have })
    }
    if (params && method === 'DELETE') {
      await this.hub.attachments.parts.drop(params['id']!, device.id)
      return send(204, undefined)
    }
    if ((params = match('/client/uploads/:id', pathname)) && method === 'DELETE') {
      await this.hub.attachments.parts.letGo(params['id']!, device.id)
      return send(204, undefined)
    }
    if ((params = match('/client/uploads/parts/:id/done', pathname)) && method === 'POST') {
      const { saved, have } = await this.hub.attachments.parts.done(params['id']!, device.id)
      return saved ? send(200, uploaded(saved)) : send(409, { have })
    }
    if (method === 'POST' && pathname === '/client/interactions') return send(200, await this.interaction(v, await readJson(req)))
    if (method === 'POST' && pathname === '/client/commands') return send(200, await this.command(v, await readJson(req)))
    if (method === 'POST' && pathname === '/client/autocomplete') return send(200, await this.autocomplete(v, await readJson(req)))
    // The last /model lists this person was given in the channel's project (model-catalogue.ts).
    if (method === 'GET' && pathname === '/client/model-catalogue') {
      const channelId = new URL(req.url ?? '/', 'http://x').searchParams.get('channelId') ?? ''
      await this.checkCommand(v, str(channelId, 'channelId'), 'model')
      const catalogue = await this.hub.modelCatalogues.get(v.userId, channelId)
      return catalogue ? send(200, catalogue) : send(204, undefined)
    }
    for (const extension of this.hub.extensions) {
      if (!pathname.startsWith(`/client/x/${extension.id}/`)) continue
      const value = await extension.handleClient?.(req, pathname, v)
      if (value === null) return send(204, undefined)
      if (value !== undefined) return send(200, value)
    }
    throw new HttpError(404, 'Not found')
  }

  private async handleAuth(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, method: string) {
    const auth = this.hub.auth
    // Whether the hub is there, and nothing else (web/src/line-back.ts).
    if (method === 'HEAD' && pathname === '/client/auth/status') return void res.writeHead(204, { 'cache-control': 'no-store' }).end()
    if (method === 'GET' && pathname === '/client/auth/status') {
      const device = await auth.anyone(req)
      // open: this computer may sign in with no code or passkey (POST /client/auth/local).
      // local: signed in that way, so signing out would only sign in again.
      const reason = !device && this.hub.isNobody(req) ? await auth.nobodys(req, pathname) : undefined
      return sendJson(res, 200, { signedIn: Boolean(device), ...(reason && { reason }), device: device && { id: device.id, name: device.name }, userId: device ? this.hub.userOf(device) : null, ...(!device && this.hub.localOpen(req) && { open: true }), ...(device && auth.isLocal(req) && { local: true }) })
    }
    if (method !== 'POST') throw new HttpError(404, 'Not found')
    const peer = `${req.socket.remoteAddress ?? ''} ${this.hub.identityOf(req) ?? ''}`
    // Apps: no ambient credentials, so no Origin check; never a cookie.
    if (pathname.startsWith('/client/auth/app/')) {
      const body = await readJson(req)
      if (pathname === '/client/auth/app/register') {
        auth.checkPairingLock(peer, body['code'])
        const pairing = typeof body['code'] === 'string' ? await this.hub.store.findPairing(body['code']) : null
        // Counted like a wrong code: a refused account cannot test codes without limit.
        if (pairing) await this.hub.pairingAllowed(req, pairing.userId).catch((e: unknown) => { auth.noteWrongCode(peer); throw e })
        const registered = await auth.registerApp(body, peer)
        await this.hub.bindFirstPairing(req, registered.device)
        return sendJson(res, 200, { ...registered, device: { id: registered.device.id, name: registered.device.name } })
      }
      if (pathname === '/client/auth/app/challenge') return sendJson(res, 200, auth.appChallenge())
      if (pathname === '/client/auth/app/login') return sendJson(res, 200, await auth.loginApp(body))
      throw new HttpError(404, 'Not found')
    }
    if (auth.usesBearer(req)) {
      if (pathname !== '/client/auth/logout') throw new HttpError(400, 'Passkey routes do not take a bearer token')
      await this.logOut(req)
      return sendJson(res, 200, { ok: true })
    }
    const origin = auth.checkOrigin(req)
    const body = await readJson(req)
    switch (pathname) {
      case '/client/auth/register/options': {
        // From an unknown Tailscale account only a friend's own first code works, from a known one only a code of whose it is. A refused code is not spent.
        auth.checkPairingLock(peer, body['code'])
        const pairing = typeof body['code'] === 'string' ? await this.hub.store.findPairing(body['code']) : null
        // Counted like a wrong code: a refused account cannot test codes without limit.
        if (pairing) await this.hub.pairingAllowed(req, pairing.userId).catch((e: unknown) => { auth.noteWrongCode(peer); throw e })
        // The transport address plus the Tailscale login the network gate verified; never a raw header.
        return sendJson(res, 200, await auth.registrationOptions(origin, body, peer))
      }
      case '/client/auth/register/verify': {
        const { device, cookie } = await auth.register(origin, body)
        await this.hub.bindFirstPairing(req, device)
        return sendJson(res, 200, { device: { id: device.id, name: device.name } }, { 'set-cookie': cookie })
      }
      case '/client/auth/local': {
        if (!this.hub.localOpen(req)) throw new HttpError(403, 'This hub asks every device to pair')
        const { device, cookie } = await auth.localSession(this.hub.options.config.ownerUserId)
        return sendJson(res, 200, { device: { id: device.id, name: device.name } }, { 'set-cookie': cookie })
      }
      case '/client/auth/login/options':
        return sendJson(res, 200, await auth.loginOptions(origin))
      case '/client/auth/login/verify': {
        const { device, cookie } = await auth.login(origin, body)
        return sendJson(res, 200, { device: { id: device.id, name: device.name } }, { 'set-cookie': cookie! })
      }
      case '/client/auth/logout':
        await this.logOut(req)
        return sendJson(res, 200, { ok: true }, { 'set-cookie': auth.clearCookie() })
    }
    throw new HttpError(404, 'Not found')
  }

  private async logOut(req: http.IncomingMessage) {
    const device = await this.hub.auth.device(req)
    await this.hub.auth.logout(req)
    await this.hub.events.endExpired()
    if (device) await this.hub.terminal.disconnectDevice(device.id, 'Signed out on that device')
  }

  // --- reads

  // One person's devices that ask together share one build of what they all get. What belongs to the
  // device is put on for each of them, and each is checked for itself last, with nothing awaited
  // between the check and its answer: signed in still, and no access changed since the build.
  private async sharedState(v: Viewer, here: boolean, signedIn: () => Promise<DeviceRow>) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { view, lines, state, computers } = await this.states.read(v.userId, async () => {
        const lines = this.hub.events.lines(v.userId), view = await this.hub.access.view(v.userId)
        return { lines, view, ...(await this.readState(v.userId, view)) }
      })
      const push_subscribed = await this.pushSubscribed(v)
      // Where this person can confirm what needs a passkey or the key of an app: this device or others.
      const confirm_on = await this.hub.settings.elsewhere.confirmers(v.userId)
      // The hub's own computer, where it has no agent yet (GET /client/setup/machine): the app draws the line
      // under a message right the first time. To the owner alone, and it says whether he asks from that computer.
      const local_machine = (computers.agent === 'none' || computers.agent === 'setup') && setsUpHere() && this.hub.access.isHubOwner(v.userId)
        ? await localMachineAtOnce(this.hub.options.paths, here, computers, await this.hub.homeGeneral()) : undefined
      // `nameless`: in by an invite for several, which could not say who comes (Members.comesIn). The page asks for the name.
      const who = this.hub.access.isHubOwner(v.userId) ? null : await this.hub.twin.prisma.user.findUnique({ where: { id: v.userId }, select: { username: true, globalName: true } })
      const nameless = who && !who.globalName && NAMELESS.test(who.username)
      const device = await signedIn()
      if (device.id !== v.device.id || this.hub.userOf(device) !== v.userId) throw new HttpError(401, 'Not signed in')
      // `here`: he sits at the hub's own computer, where something else keeps him from the hub than on another device (web/src/why-away.ts).
      if (this.hub.access.isCurrent(view)) return { state, lines, own: { device: { id: device.id, name: device.name, ...(here && { here }) }, confirm_on, notifications: { ...state.notifications, push_subscribed }, ...(local_machine && { local_machine }), ...(nameless && { nameless }) } }
    }
    throw new HttpError(503, 'Channel access is changing. Try again.')
  }

  /** The whole state as one object, for a caller inside the hub. */
  async state(v: Viewer, here = false) {
    const { state, own } = await this.sharedState(v, here, async () => v.device)
    return { ...state, ...own }
  }

  /** As the hub starts: what takes longest of its owner's first state is read before his devices are back, a second or two later. */
  async readAhead() {
    const view = await this.hub.access.view(this.hub.options.config.ownerUserId)
    await this.tips.get(newestIn((await this.hub.twin.channels.all()).filter((c) => THREAD_TYPES.has(c.type)), view).keys())
  }

  // Shared between a person's devices, so it knows the person alone, and nobody may write to it.
  private async readState(userId: string, view: View) {
    const { config } = this.hub.options
    const guilds = this.hub.guilds.filter((g) => view.guilds.has(g.id))
    // Before the first count is read (thread-counts.ts).
    const counted = this.hub.counts.now()
    // Test fixtures are left out of every list (fixtures.ts): they open by id alone.
    const everyChannel = await this.hub.twin.channels.all()
    const shown = new Set(guilds.map((g) => g.id))
    const channels = everyChannel.filter((c) => c.guildId && shown.has(c.guildId) && view.listed.has(c.id))
      .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1))
    const overwrites = await this.hub.store.overwrites()
    const members = await Promise.all(guilds.map((g) => this.hub.twin.members.list(g.id)))
    const guests = this.hub.guests.on && this.hub.access.isHubOwner(userId) ? this.hub.guests.all() : []
    const everybody = [...new Set([...members.flat().map((m) => m.userId), userId, config.botUserId, ...guests])].sort()
    const users = await this.hub.twin.users.get(everybody)
    const activeMachines = new Set((await this.hub.store.listBots()).filter((b) => !b.revokedAt).map((b) => b.machine))
    // Each machine's guilds, as syncBots puts its bot in them.
    const agentGuilds = new Set((await Promise.all([...activeMachines].map((machine) => this.hub.guildsOf(machine)))).flat())
    const roles = await this.prisma.role.findMany({ where: { guildId: { in: guilds.map((g) => g.id) } }, orderBy: [{ position: 'desc' }, { id: 'asc' }] })
    const profiles = await this.hub.store.profiles()
    const pending = await this.hub.community.pending()
    const onDiscord = new Set([...await this.hub.community.onDiscord(pending), ...await this.hub.community.botsOnDiscord()])
    // Both lists are the same for all who are in the same servers (state-rows.ts).
    const people = this.people.list(`people ${guilds.map((g) => g.id).join()} ${guests.join()}`, [...users.values()].map((u) => {
      const { color = null, bio = null } = profiles[u.id] ?? {}, waits = pending.has(u.id), copied = onDiscord.has(u.id), guest = this.hub.guests.is(u.id)
      return this.people.row(u, [color, bio, waits, copied, guest], () => ({ ...userToAPI(u), color, ...(bio && { bio }), ...(waits && { pending: true }), ...(copied && { discord: true }), ...(guest && { guest: true }) }))
    }))
    const rosters = guilds.map((g, i) => [g.id, this.people.list(`members ${g.id}`, members[i]!.filter((m) => m.userId !== config.botUserId || agentGuilds.has(g.id)).map((m) =>
      this.people.row(m, [], () => ({ user_id: m.userId, roles: JSON.parse(m.roles) as string[], nick: m.nick, joined_at: m.joinedAt.toISOString() }))))] as const)
    const guildCommands = Object.fromEntries(await Promise.all(guilds.map(async (g) => [g.id, await this.hub.twin.getRegisteredCommands({ guildId: g.id })] as const)))
    const primary = guilds.find((g) => g.id === config.guildId) ?? guilds[0]
    const visible = new Set(view.listed.keys())
    const general = config.generalAgent
    // A starter card needs only the writer of the last visible reply. Look up
    // the indexed ids together, without loading each thread or its contents.
    const threads = channels.filter(c => THREAD_TYPES.has(c.type))
    const tips = newestIn(threads, view)
    const tipped = new Map<string, { authorId: string; preview: ReturnType<typeof messagePreview> }>()
    if (tips.size) {
      const ids = [...tips.keys()]
      const [replies, carriers] = await Promise.all([
        this.tips.get(ids),
        this.hub.boards.carriers(ids),
      ])
      for (const row of replies.values()) if (tips.get(row.id) === row.channelId && !carriers.has(row.id)) tipped.set(row.channelId, row)
      const last = new Set<string>()
      for (const c of everyChannel) if (c.lastMessageId) last.add(c.lastMessageId)
      this.tips.keepOnly(last)
    }
    const links = this.hub.sessions.links.counts(this.hub.access.isHubOwner(userId) ? undefined : view)
    const withPerms = (c: (typeof channels)[number]) => ({ ...channelToAPI(c), permission_overwrites: overwrites.get(c.id) ?? [], permissions: String(view.channels.get(c.id) ?? 0n) })
    const rows = this.rows.answer(userId)
    const readText = await this.hub.store.readText(userId)
    const read = rows.row('read', [readText, view], () => {
      const all = JSON.parse(readText) as Record<string, string>
      for (const id in all) if (!visible.has(id)) delete all[id]
      return all
    })
    const threadRow = (c: (typeof channels)[number]) => {
      const last = tipped.get(c.id)?.preview, author = tipped.get(c.id)?.authorId, archived = Boolean(c.archived)
      const make = () => ({ ...withPerms(c), last_message_id: c.lastMessageId, last_author_id: author, last_message: last, ...this.hub.threadNames.fields(c.id, archived) })
      // Who wrote its last line is told as this person may know it now.
      if (last?.writer) return asRead(this.hub, userId, make())
      return rows.row(c.id, [c, overwrites.get(c.id), view.channels.get(c.id), last, author, ...this.hub.threadNames.parts(c.id, archived)], make)
    }
    const machines = await this.hub.sessions.machines()
    const seesMachines = await this.hub.visibleMachines(userId, machines)
    const computers = await this.hub.sessions.computers(machines)
    const dms = await Promise.all(this.hub.dms.of(userId).map((dm) => this.hub.dms.toAPI(dm, userId)))
    const justCounted: string[] = []
    const categoryMachines = new Set(channels.filter((c) => c.type === ChannelType.GuildCategory).map((c) => this.hub.sessions.named(c.name ?? '', c.guildId)?.toLowerCase()))
    const state = {
      history: this.hub.events.history((id) => ((view.listed.get(id) ?? 0n) & P.READ_MESSAGE_HISTORY) !== 0n, userId),
      me: { id: userId },
      // True for the person who runs the hub: services, bots and guild registration.
      hub_owner: this.hub.access.isHubOwner(userId),
      // Said by the devices while the hub does not answer.
      hub_computer: this.hub.sleep.says(),
      // Whether anything answers here, for the first steps and the line under a message (computers.ts).
      agent: computers.agent,
      // To the owner until a second device has signed in: the first steps stay when the first agent is there, which takes a minute.
      ...(this.hub.access.isHubOwner(userId) && firstTime(await this.hub.store.listDevices(), userId)),
      inbox_alerts: await this.hub.store.inboxAlerts(userId),
      // A login that ends with none to go on with (login-news.ts), to the one who can sign in again.
      ...(this.hub.access.isHubOwner(userId) && this.hub.planUsage.logins.current().length > 0 && { login_news: this.hub.planUsage.logins.current() }),
      // What this hub can do that an older one cannot. delivery: a send may ask to queue or fork
      // (offered per thread: a session's sendChoice). telemetry: to the hub's owner alone, as its setting below.
      features: [FEATURE, COORDINATOR_OFFER, BIO_FEATURE, PROGRAMS_FEATURE, SERVICE_LOG_FEATURE, MACHINE_SERVICES_FEATURE, ADD_FEATURE, THREAD_NAMES_FEATURE, MESSAGE_NONCE_FEATURE, ATTEMPTS_FEATURE, WORKSPACE_FEATURE, SITES_FEATURE, BRIEFING_FEATURE, FORMS_FEATURE, MAIL_FEATURE, RETRYING_FEATURE, PLAN_USAGE_FEATURE, STEPS_FEATURE, BACKGROUND_FEATURE, PLAN_ACCOUNT_FEATURE, MENTIONS_DISMISS_FEATURE, ROLE_POSITIONS_FEATURE, PRIVATE_CHANNEL_FEATURE, SERVER_ORDER_FEATURE, 'suppress-embeds', OPEN_ELSEWHERE_FEATURE, 'threads-touched', 'delete-if-unchanged', SOUND_WAVES_FEATURE, VIDEO_COPIES_FEATURE, UPLOAD_PARTS_FEATURE, UPLOAD_LET_GO_FEATURE, SEND_WHEN_UPLOADED_FEATURE, SEND_IN_ORDER_FEATURE, LEFT_BEHIND_FEATURE, VOICE_IN_PARTS_FEATURE, VOICE_WITH_FILES_FEATURE, SCHEDULE_EDIT_FEATURE, SCHEDULE_FILES_FEATURE, SCHEDULE_START_FEATURE, SCHEDULE_ATTEMPTS_FEATURE, SEARCH_MEDIA_FEATURE, SEARCH_SCOPE_FEATURE, SEARCH_TOOLS_FEATURE, LINK_PREVIEWS_FEATURE, JOBS_FEATURE, STATS_FEATURE, LOG_FEATURE, TERMINAL_FEATURE, DELIVERY_STATE_FEATURE, DM_CALL_FEATURE, ...(this.hub.access.isHubOwner(userId) ? [...(this.hub.guests.on ? [GUESTS_FEATURE] : []), this.hub.friends.on ? CONNECT_FEATURE : CONNECT_OFF, ...(this.hub.passes.on ? [PASSES_FEATURE] : this.hub.passes.off ? ['passes-off'] : this.hub.passes.refused ? ['passes-refused'] : []), FULL_ACCESS_FEATURE, ADD_COMPUTER_FEATURE, KEY_LIMIT_FEATURE, SIGN_IN_FEATURE, ...(this.hub.queues.showing(OWN_LIMIT_FEATURE).length ? [OWN_LIMIT_FEATURE] : []), TODAY_FEATURE, ...(this.hub.queues.showing(ASKS_FEATURE).length ? [ASKS_FEATURE] : []), MAKE_SERVER_FEATURE, CHANNEL_AGENT_FEATURE, TELEMETRY_FEATURE, TIMELINE_FEATURE, SPEED_FEATURE, JOB_CANCEL_FEATURE, SETUP_HEALTH_FEATURE, CLOSE_LOCAL_FEATURE, PROJECT_REGISTRATION_FEATURE, ...(this.hub.dock ? [DOCK_FEATURE] : []), ...(setsUpHere() ? [MACHINE_SETUP_FEATURE, DISCORD_MOVE_FEATURE, DISCORD_BRING_FEATURE, EXTRAS_FEATURE] : []), TALK_SETUP_FEATURE, 'backup', ...(this.hub.discordServers.ready ? [DISCORD_SERVERS_FEATURE] : [])] : [])],
      ...(this.hub.passes.on && this.hub.access.isHubOwner(userId) && { passes: this.hub.passes.names(userId) }),
      // Link previews made by the hub (link-previews.ts): on for the whole hub unless its owner turned them off.
      link_previews: this.hub.linkPreviews.enabled,
      // The owner's own devices record how he uses the app while this is on (telemetry.ts). Told to him alone.
      ...(this.hub.access.isHubOwner(userId) && { telemetry: this.hub.telemetry.enabled, telemetry_gen: this.hub.telemetry.generation }),
      // The private Admin server (owner and admin agent only), so the app can mark it apart.
      ...(this.hub.access.isHubOwner(userId) && this.hub.options.config.adminGuildId && { admin_guild_id: this.hub.options.config.adminGuildId }),
      ...(this.hub.access.isHubOwner(userId) && { discord: await this.hub.discordCopy.there() }),
      bot: { id: config.botUserId },
      input_guild_id: config.guildId,
      // The guilds this person is in, primary first. Channels and threads carry guild_id.
      guilds: guilds.map((g) => ({ id: g.id, name: g.name, icon: g.icon, owner_id: config.ownerUserId, permissions: String(view.guilds.get(g.id)!.perms) })),
      // The order this person gave them, and their folders.
      server_order: await this.serverOrder(userId, [...view.guilds.keys()]),
      // Primary guild only: kept for older clients, use guilds and guildCommands.
      guild: primary ? { id: primary.id, name: primary.name } : null,
      channels: channels.filter((c) => !THREAD_TYPES.has(c.type)).map(withPerms),
      // original_title, title_history, role_line, lifecycle: thread-names.ts.
      threads: await this.hub.boards.withoutCarriers(await inPlace(threads.map(threadRow))),
      // The order of every count above, for all of them.
      thread_counts: counted,
      // color: the name colour from the user's profile (0xRRGGBB or null).
      // bio: what they say of themselves, for those who wrote one.
      // pending: never had a device (imported from Discord, or invited and not joined yet).
      // discord: pending and brought from Discord by a machine's mirror; their presence is not known here.
      users: people,
      // Per guild: roles (highest first) and members with their roles.
      roles: Object.fromEntries(guilds.map((g) => [g.id, roles.filter((r) => r.guildId === g.id).map(roleToAPI)])),
      // The agents' bot only where a machine's agent is (not in a server of friends).
      members: this.people.row(rosters[0]?.[1] ?? rosters, rosters.map(([, list]) => list), () => Object.fromEntries(rosters)),
      commands: primary ? (guildCommands[primary.id] ?? []) : [],
      guildCommands,
      // Keep a configured machine's assignment through disconnects. Availability
      // comes separately from the live fleet; a channel name is never a route.
      general_agent: general && this.hub.access.isHubOwner(userId)
        && channels.some(c => c.id === general.channelId && c.guildId === config.guildId && c.type === ChannelType.GuildText)
        && activeMachines.has(general.machine) && ![ADMIN_MACHINE, TALK_MACHINE].includes(general.machine.toLowerCase())
        && machines.some(m => m.name === general.machine) && await this.hub.machineInGuild(general.machine, config.guildId)
        ? { channel_id: general.channelId, machine: general.machine } : null,
      read,
      mentions: await this.hub.search.mentionCounts(userId, read, visible, new Map([...channels.map((c) => [c.id, c.lastMessageId] as const), ...dms.map((d) => [d.id, 'last_message_id' in d ? d.last_message_id ?? null : null] as const)]), justCounted),
      // The newest of those: an app may be told of them only after this answer.
      mentions_just_counted: justCounted,
      // Absent for the seconds after a start in which they are not known yet: SESSION_LINKS follows.
      ...(links && { links: Object.fromEntries(Object.entries(links).filter(([id]) => visible.has(id))) }),
      sessionThreads: Object.fromEntries(Object.entries(await this.hub.sessions.links.sessionThreads()).filter(([, thread]) => visible.has(thread))),
      favourites: (await this.hub.store.favourites(userId)).filter((id) => visible.has(id)),
      closed_dms: Object.fromEntries(Object.entries(await this.hub.store.closedDms(userId)).filter(([id]) => visible.has(id))),
      // Threads this person left (hidden from their sidebar until they join again).
      left_threads: (await this.hub.store.leftThreads(userId)).filter((id) => visible.has(id)),
      presence: await this.hub.presence.snapshotFor(userId, seesMachines),
      ...(this.hub.access.isHubOwner(userId) && { full_access: await this.hub.fullAccess.list(), computers: await this.hub.addComputer.list() }),
      // Who is in which voice channel (people and bots), where the viewer can see it.
      voice_states: await this.hub.voice.statesFor(userId),
      // Calls in this person's direct messages (dm-calls.ts), which voice_states leaves out.
      dm_calls: this.hub.dmCalls.for(userId),
      // The Talk bot's user while one is live: a thread can be talked to aloud (voice.ts talk rooms).
      talk: this.hub.voice.talkBot,
      notifications: await this.sharedNotifications(userId),
      output: Object.fromEntries(Object.entries(await this.hub.store.outputViews(userId)).filter(([id]) => visible.has(id))),
      tips: await this.hub.store.tips(userId),
      open_lists: await this.hub.store.openLists(userId),
      machines: machines.map((m) => m.name).filter((name) => this.hub.access.isHubOwner(userId) || categoryMachines.has(name.toLowerCase())),
      category_machines: this.hub.sessions.categoriesFor(visible, seesMachines),
      privacy: await this.hub.settings.privacy(userId),
      help_in_bar: await this.hub.settings.helpInBar(userId),
      // The status this person chose and their custom status (Discord's user settings).
      user_status: this.hub.presence.settingsOf(userId),
      // Per machine: hashes of its bot avatar and Discord server icon; images at
      // /client/machine-icons/:machine/avatar|guild_icon?v=<hash>.
      machine_icons: await this.machineIconsFor(seesMachines),
      // The server's only computer, where it has one: whose agent it is in a channel that no category gives to a computer.
      guild_machines: Object.fromEntries(guilds.flatMap((g) => {
        const machine = this.hub.sessions.onlyMachineIn(g.id)
        return machine && seesMachines.has(machine.toLowerCase()) ? [[g.id, machine]] : []
      })),
      // The servers no computer is in, brought over from Discord or people's own: nobody answers an agent's chat there.
      unattended_guilds: guilds.map((g) => g.id).filter((id) => !this.hub.attended?.has(id)),
      // Each machine's own Discord bot (its Kimaki on Discord): messages by that user are the machine's.
      machine_bots: await this.machineBotsFor(seesMachines),
      // Direct messages the viewer is in (Discord's private_channels).
      private_channels: dms,
      // Discord user ids that are a hub user here (the owner's Discord account): resolve <@id> through it.
      user_aliases: this.hub.mirror.aliases(),
      // Where Workspace pages and the kit are served: a version's page_url and /kit/ are paths on it.
      // An empty string is this hub's own origin; frame a page from here, never from a guess.
      workspace_origin: this.hub.workspace.origin,
      // The forms agents put beside their threads that still wait for this person's answers (workspace-forms.ts).
      forms: await this.hub.workspace.forms.open(userId),
    }
    rows.done()
    return { computers, state }
  }

  private async machineBotsFor(visible: ReadonlySet<string>) {
    return Object.fromEntries(Object.entries(await this.hub.mirror.machineBots()).filter(([machine]) => visible.has(machine.toLowerCase())))
  }

  private async machineIconsFor(visible: ReadonlySet<string>) {
    return Object.fromEntries(Object.entries(await this.hub.machineIcons.list()).filter(([machine]) => visible.has(machine.toLowerCase())))
  }

  // Sessions in threads the viewer can see; machines only where they can see a category of it.
  async overview(v: Viewer) {
    const view = await this.hub.access.view(v.userId)
    const sessions = await this.hub.sessions.forView(new Set(view.listed.keys()), readable(view))
    // A machine can serve several audiences. Count the same rows the viewer receives.
    const machines = await this.hub.sessions.machines(sessions)
    const server_time_ms = Date.now()
    if (this.hub.access.isHubOwner(v.userId)) return { machines, sessions, server_time_ms }
    const names = new Set(sessions.map((s) => s.machine?.toLowerCase()))
    return { machines: machines.filter((m) => names.has(m.name.toLowerCase())).map(({ registration_id, agent_guilds, agent_joins, ...m }) => m), sessions, server_time_ms }
  }

  async notificationState(v: Viewer) {
    return { ...await this.sharedNotifications(v.userId), push_subscribed: await this.pushSubscribed(v) }
  }

  private async pushSubscribed(v: Viewer) {
    return (await this.hub.store.pushSubscriptions()).some((s) => s.deviceId === v.device.id)
  }

  private async sharedNotifications(userId: string) {
    const { guilds, listed } = await this.hub.access.view(userId)
    return {
      // A chat deleted before its setting went with it still has a row: it is nobody's to reset.
      settings: Object.fromEntries(Object.entries(await this.hub.store.notificationSettings(userId)).filter(([id]) => guilds.has(id) || listed.has(id))),
      default_level: DEFAULT_LEVEL,
      vapid_public_key: this.hub.notifications.keys.publicKey,
      // Guilds where muted channels leave the sidebar (Discord's hide_muted_channels).
      hide_muted: (await this.hub.store.hideMutedGuilds(userId)).filter((id) => guilds.has(id)),
    }
  }

  async threadMembership(v: Viewer, threadId: string, joined: boolean) {
    const thread = await this.channel(v, threadId)
    if (!THREAD_TYPES.has(thread.type)) throw new HttpError(400, 'Not a thread')
    if (joined && thread.archived) throw new HttpError(400, 'Cannot join a closed thread')
    await this.hub.store.setLeftThread(v.userId, threadId, !joined)
    await this.hub.twin.simulateThreadMember({ channelId: threadId, userId: v.userId, joined })
    await this.hub.access.threadMembersChanged(threadId)
    this.hub.events.send('THREAD_MEMBER_UPDATE', { id: threadId, guild_id: thread.guildId, user_id: v.userId, joined }, { userId: v.userId })
  }

  // A member of a thread again (they posted in it, or were added) has not left it: their devices show it again.
  async threadRejoined(userId: string, thread: { id: string; guildId?: string | null }) {
    if (await this.hub.store.setLeftThread(userId, thread.id, false)) this.hub.events.send('THREAD_MEMBER_UPDATE', { id: thread.id, guild_id: thread.guildId, user_id: userId, joined: true }, { userId })
  }

  // Of the order he keeps, only the servers he is in now.
  private async serverOrder(userId: string, servers: string[], order?: ServerOrder): Promise<ServerOrder> {
    const { revision, items } = order ?? await this.hub.store.serverOrder(userId)
    const here = new Set(servers)
    return { revision, items: without(items, (id) => !here.has(id)) }
  }

  private async moveServers(userId: string, body: Record<string, unknown>) {
    const step = readStep(body)
    if (!step) throw new HttpError(400, 'Unknown change to the order of the servers')
    const view = await this.hub.access.view(userId)
    // As the state lists them: that is the order he sees before he has made one of his own.
    const servers = this.hub.guilds.filter((g) => view.guilds.has(g.id)).map((g) => g.id)
    const { changed, ...order } = await this.hub.store.changeServerOrder(userId, (items) => {
      const all = withServers(items, servers), next = afterStep(all, step)
      return next === all ? items : next
    })
    const shown = await this.serverOrder(userId, servers, order)
    if (changed) this.hub.events.send('SERVER_ORDER_UPDATE', shown, { userId })
    return shown
  }

  // Discord's PATCH /users/@me/guilds/{guild.id}/settings, the one field the hub keeps there.
  async setGuildSettings(v: Viewer, guildId: string, body: Record<string, unknown>) {
    if (!(await this.hub.access.guild(v.userId, guildId))) throw new HttpError(404, 'Unknown guild')
    if (typeof body['hide_muted_channels'] !== 'boolean') throw new HttpError(400, 'hide_muted_channels must be true or false')
    await this.hub.store.setHideMuted(v.userId, guildId, body['hide_muted_channels'])
    const settings = { guild_id: guildId, hide_muted_channels: body['hide_muted_channels'] }
    this.hub.events.send('USER_GUILD_SETTINGS_UPDATE', settings, { userId: v.userId })
    return settings
  }

  // Body: { level: 'all' | 'mentions' | 'nothing' | null, muted_until: ms | null }; omitted fields keep their value.
  // Where a browser's push service takes this device's alerts.
  async subscribe(v: Viewer, body: Record<string, unknown>) {
    const keys = (body['keys'] ?? {}) as Record<string, unknown>
    const endpoint = str(body['endpoint'], 'endpoint')
    if (!this.hub.notifications.allowEndpoint(endpoint)) throw new HttpError(400, 'Not a known push service')
    const target = { endpoint, p256dh: str(keys['p256dh'], 'keys.p256dh'), auth: str(keys['auth'], 'keys.auth') }
    if (!subscriptionKeys(target.p256dh, target.auth)) throw new HttpError(400, 'Bad subscription keys')
    await this.hub.store.setPushSubscription(v.device.id, target)
  }

  async setNotification(v: Viewer, scopeId: string, body: Record<string, unknown>) {
    if (!(await this.hub.access.guild(v.userId, scopeId))) await this.channel(v, scopeId)
    const current = (await this.hub.store.notificationSettings(v.userId))[scopeId] ?? { level: null, muted_until: null }
    const level = body['level'] === undefined ? current.level : body['level']
    if (level !== null && level !== 'all' && level !== 'mentions' && level !== 'nothing') throw new HttpError(400, 'level must be all, mentions, nothing or null')
    const mutedUntil = body['muted_until'] === undefined ? current.muted_until : body['muted_until']
    if (mutedUntil !== null && (typeof mutedUntil !== 'number' || !Number.isFinite(mutedUntil))) throw new HttpError(400, 'muted_until must be a timestamp in ms or null')
    const setting: NotificationSetting = { level, muted_until: mutedUntil }
    await this.hub.store.setNotificationSetting(v.userId, scopeId, setting)
    this.hub.events.send('NOTIFICATION_SETTINGS_UPDATE', { scope_id: scopeId, ...setting }, { userId: v.userId })
    return { scope_id: scopeId, ...setting }
  }

  // Messages by id, each with the channel (or thread) it is in, in the given order.
  private async withChannels(v: Viewer, ids: string[]) {
    const visible = await this.hub.access.listedChannels(v.userId)
    const rows = await this.prisma.message.findMany({ where: { id: { in: ids } } })
    const channels = new Map((await this.prisma.channel.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.channelId))] } } })).map((c) => [c.id, c]))
    const messages = new Map((await this.toClient(v, rows.filter((r) => visible.has(r.channelId)), (channelId) => channels.get(channelId)?.guildId ?? undefined)).map((m) => [m.id, m]))
    return ids.flatMap((id) => {
      const message = messages.get(id)
      const channel = message && channels.get(message.channel_id)
      if (!message || !channel || !visible.has(channel.id)) return []
      return [{ message, channel: { id: channel.id, name: channel.name, type: channel.type, parent_id: channel.parentId, guild_id: channel.guildId } }]
    })
  }

  async search(v: Viewer, q: string, options: { offset: number; order: 'newest' | 'oldest' | 'relevance'; context?: boolean; zone?: string | null; channelId?: string | null; guildId?: string | null }) {
    // The place the search was opened limits the channels searched. It is not
    // another in: term: those are alternatives, and the query has a size limit.
    const { channelId, guildId, offset, order } = options
    if ((channelId != null && !/^\d{1,20}$/.test(channelId)) || (guildId != null && !/^\d{1,20}$/.test(guildId)) || (channelId && guildId)) throw new HttpError(400, 'Choose one channel or server')
    const view = await this.hub.access.view(v.userId)
    const channels = readable(view)
    if (guildId || channelId) {
      if (guildId && !view.guilds.has(guildId)) throw new HttpError(404, 'Unknown server')
      if (channelId && !channels.has(channelId)) throw new HttpError(404, 'Unknown channel')
      const where = guildId ? { guildId } : { parentId: channelId, type: { in: [...THREAD_TYPES] } }
      const within = new Set((await this.prisma.channel.findMany({ where, select: { id: true } })).map(c => c.id))
      if (channelId) within.add(channelId)
      for (const id of channels) if (!within.has(id)) channels.delete(id)
    }
    const searched = await this.hub.search.search(q.slice(0, 500), { offset, order, userId: v.userId, channels, context: options.context, zone: options.zone && knownZone(options.zone) ? options.zone : null })
    const { total, results } = searched
    const found = await this.withChannels(v, results.map((r) => r.messageId))
    const snippets = new Map(results.map((r) => [r.messageId, r.snippet]))
    return { total, ...('total_capped' in searched && { total_capped: true }), results: found.map((entry) => ({ ...entry, snippet: snippets.get(entry.message.id) ?? null })) }
  }

  // This endpoint has no authority to answer the alert or change its source.
  async acknowledgeAlerts(v: Viewer, body: Body) {
    if (!body || typeof body !== 'object') throw new HttpError(400, 'Invalid Inbox acknowledgement')
    const { keys, revision, undo, viewer } = body
    if (viewer !== `${this.hub.options.config.botUserId}:${v.userId}`) throw new HttpError(409, 'The signed-in viewer changed')
    if (!Array.isArray(keys) || !keys.length || keys.length > 2000 || new Set(keys).size !== keys.length ||
        keys.some(k => typeof k !== 'string' || !/^[a-f0-9]{64}$/.test(k)) ||
        typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 ||
        (undo !== undefined && (typeof undo !== 'number' || !Number.isSafeInteger(undo) || undo < 1))) throw new HttpError(400, 'Invalid Inbox acknowledgement')
    const result = await this.hub.store.acknowledgeAlerts(v.userId, keys, revision, undo)
    if (!result) throw new HttpError(409, 'Inbox changed. Refresh and try again.')
    const receipt = { ...result, viewer }
    this.hub.events.send('INBOX_ALERTS_UPDATE', receipt, { userId: v.userId })
    return receipt
  }

  // Mentions he no longer wants in his list: gone from it and from the counts on all his devices
  // (search.ts). One of {message_ids}, {channel_id} (every mention in that chat) or {before,
  // guild_id?} (every mention older than that message, in one server if named). Restore takes the
  // same, and brings back exactly what a dismissal answered when given its message_ids.
  async dismissMentions(v: Viewer, body: Body, restore: boolean) {
    const snowflake = (value: unknown, name: string) => (typeof value === 'string' && /^\d{1,20}$/.test(value) ? value : (() => { throw new HttpError(400, `${name} must be an id`) })())
    const view = await this.hub.access.view(v.userId)
    const channels = readable(view)
    const given = ['message_ids', 'channel_id', 'before'].filter((key) => body[key] !== undefined)
    if (given.length !== 1) throw new HttpError(400, 'Give one of message_ids, channel_id or before')
    let pick: Parameters<typeof this.hub.search.dismissMentions>[2]
    if (body['message_ids'] !== undefined) {
      if (!Array.isArray(body['message_ids'])) throw new HttpError(400, 'message_ids must be a list')
      pick = { messageIds: body['message_ids'].map((id) => snowflake(id, 'message_ids')) }
    } else if (body['channel_id'] !== undefined) {
      pick = { channelId: snowflake(body['channel_id'], 'channel_id') }
      if (!channels.has(pick.channelId!)) throw new HttpError(404, 'Unknown channel')
    } else {
      const guildId = body['guild_id'] === undefined || body['guild_id'] === null ? null : snowflake(body['guild_id'], 'guild_id')
      if (guildId && !view.guilds.has(guildId)) throw new HttpError(404, 'Unknown server')
      pick = { before: snowflake(body['before'], 'before'), ...(guildId && { guildChannels: new Set((await this.prisma.channel.findMany({ where: { guildId }, select: { id: true } })).map((c) => c.id)) }) }
    }
    const ids = await this.hub.search.dismissMentions(v.userId, channels, pick, restore)
    // The unread mention counts as they are now: the rail badge and the bell follow.
    const mentions = await this.hub.search.mentionCounts(v.userId, await this.hub.store.readState(v.userId), new Set(view.listed.keys()))
    const result = { message_ids: ids, mentions }
    if (ids.length) this.hub.events.send(restore ? 'MENTIONS_RESTORED' : 'MENTIONS_DISMISSED', result, { userId: v.userId })
    return result
  }

  async inbox(v: Viewer, query = new URLSearchParams()) {
    const channelId = query.get('channel_id'), guildId = query.get('guild_id'), before = query.get('before'), through = query.get('through')
    for (const id of [before, through]) if (id !== null && !/^\d{1,20}$/.test(id)) throw new HttpError(400, 'before and through are message ids')
    if ((channelId !== null && !/^\d{1,20}$/.test(channelId)) || (guildId !== null && !/^\d{1,20}$/.test(guildId)) || (channelId && guildId)) throw new HttpError(400, 'Choose one channel or server')
    const view = await this.hub.access.view(v.userId)
    if (channelId) await this.channel(v, channelId, P.READ_MESSAGE_HISTORY)
    if (guildId && !view.guilds.has(guildId)) throw new HttpError(404, 'Unknown server')
    const guildChannels = guildId ? new Set((await this.prisma.channel.findMany({ where: { guildId }, select: { id: true } })).map(c => c.id)) : null
    const channels = new Set([...view.listed].filter(([id, bits]) => (bits & P.READ_MESSAGE_HISTORY) !== 0n && (!channelId || id === channelId) && (!guildChannels || guildChannels.has(id))).map(([id]) => id))
    const read = await this.hub.store.readState(v.userId)
    const { mentions, more } = await this.hub.search.mentions(v.userId, channels, read, { ...(before !== null && { before }), ...(through !== null && { through }) })
    const found = await this.withChannels(v, mentions.map((m) => m.messageId))
    // Of one chat also what its red number counts, which in a direct chat is every message.
    const counted = channelId ? (await this.hub.search.unread(v.userId, read, channels)).map((m) => m.message) : undefined
    const final = await this.hub.access.view(v.userId)
    return { ...(counted && { counted }), ...(more && { next: mentions.at(-1)!.messageId }), mentions: found.filter(e => channels.has(e.channel.id) && ((final.channels.get(e.channel.id) ?? 0n) & P.READ_MESSAGE_HISTORY) !== 0n).map((entry) => ({ ...entry, read: compareSnowflakes(entry.message.id, read[entry.channel.id] ?? '') <= 0 })) }
  }

  // Newest first. A bookmark the person cannot read now is left out but kept, so it comes back
  // with their access; one whose message no longer exists is dropped for good.
  async bookmarks(v: Viewer, only?: string) {
    const saved = await this.hub.store.bookmarks(v.userId, only)
    const view = await this.hub.access.view(v.userId)
    const readable = (channelId: string) => ((view.listed.get(channelId) ?? 0n) & P.READ_MESSAGE_HISTORY) !== 0n
    const found = new Map((await this.withChannels(v, saved.filter((b) => readable(b.channelId)).map((b) => b.messageId))).map((e) => [e.message.id, e]))
    const unseen = saved.filter((b) => !found.has(b.messageId)).map((b) => b.messageId)
    const exists = new Set(unseen.length ? (await this.prisma.message.findMany({ where: { id: { in: unseen } }, select: { id: true } })).map((m) => m.id) : [])
    const out = []
    for (const b of saved) {
      const entry = found.get(b.messageId)
      if (entry) {
        if (readable(entry.channel.id)) out.push({ ...entry, saved_at: new Date(b.savedAt).toISOString() })
      } else if (!exists.has(b.messageId) && (await this.hub.store.setBookmark(v.userId, b.channelId, b.messageId, false)) && readable(b.channelId)) {
        this.hub.events.send('SAVED_MESSAGE_DELETE', { channel_id: b.channelId, message_id: b.messageId }, { userId: v.userId })
      }
    }
    if (this.hub.access.isCurrent(view)) return out
    const final = await this.hub.access.view(v.userId)
    return out.filter(entry => ((final.listed.get(entry.channel.id) ?? 0n) & P.READ_MESSAGE_HISTORY) !== 0n)
  }

  // Deleted messages and channels take what was kept about them along: their bookmarks (only
  // people who could read them hear of it), favourites, left threads and forwarded files.
  async gone(by: { messageIds: string[] } | { channelId: string }) {
    for (const b of await this.hub.store.dropBookmarks(by)) {
      if (this.hub.access.cachedCan(b.userId, b.channelId)) this.hub.events.send('SAVED_MESSAGE_DELETE', { channel_id: b.channelId, message_id: b.messageId }, { userId: b.userId })
    }
    if ('messageIds' in by) await this.hub.search.forgetDismissals(by.messageIds)
    if ('messageIds' in by) return this.hub.store.dropKept(by)
    // A channel's messages go without an event each: the forwards among them are those no longer there.
    const forwards = await this.hub.store.forwards()
    const left = new Set((await this.prisma.message.findMany({ where: { id: { in: forwards } }, select: { id: true } })).map((m) => m.id))
    await this.hub.store.dropKept({ ...by, messageIds: forwards.filter((id) => !left.has(id)) })
  }

  async pins(v: Viewer, channelId: string) {
    const channel = await this.channel(v, channelId, P.READ_MESSAGE_HISTORY)
    const rows = await this.prisma.message.findMany({ where: { channelId, pinned: true }, orderBy: { id: 'desc' }, take: 250 })
    return { messages: await this.toClient(v, rows, () => channel.guildId ?? undefined) }
  }

  async toClient(v: Viewer, rows: Awaited<ReturnType<typeof this.prisma.message.findMany>>, guildOf: (channelId: string) => string | undefined): Promise<ClientMessage[]> {
    // Authors, and the people mentioned in the text (Discord lists those in `mentions`).
    const mentioned = (row: { content: string }) => [...new Set([...row.content.matchAll(/<@!?(\d{1,20})>/g)].map((m) => m[1]!))]
    const authorIds = [...new Set([...rows.map((row) => row.authorId), ...rows.flatMap(mentioned)])]
    const authors = new Map((await this.prisma.user.findMany({ where: { id: { in: authorIds } } })).map((user) => [user.id, user]))
    // In the order they were first added: the table's index would give them by user and emoji.
    const reactions = (await this.prisma.reaction.findMany({ where: { messageId: { in: rows.map((row) => row.id) } } })).sort((a, b) => a.id - b.id)
    // origin: 'discord' for messages mirrored from Discord; discord_echo: the Discord copy of one typed here.
    const origins = await this.hub.mirror.origins(rows.map((row) => row.id))
    const ballots = await this.hub.store.pollCounts(rows.filter(row => row.extra?.includes('"poll"') && !origins.has(row.id)).map(row => row.id), v.userId)
    // The Workspace shows the board; the chat leaves out the message that carries it.
    const carriers = this.hub.boards.carriers(rows.map((row) => row.id))
    // Where the viewer's own messages to an agent stand (inbox.ts); nobody else's.
    const inboxes = await this.hub.inbox.forAuthor(v.userId, rows)
    // The thread started from a message rides on it, as on Discord.
    const messages: ClientMessage[] = await withThreads(this.prisma, await this.tinted(rows.map((row) => {
      const author = authors.get(row.authorId)
      if (!author) throw new Error(`missing author ${row.authorId}`)
      const summary = new Map<string, ClientReaction>()
      for (const reaction of reactions) {
        if (reaction.messageId !== row.id) continue
        const entry = summary.get(reaction.emoji) ?? { emoji: reaction.emoji, count: 0, me: false }
        entry.count++
        entry.me ||= reaction.userId === v.userId
        summary.set(reaction.emoji, entry)
      }
      const api = messageToAPI(row, author, guildOf(row.channelId))
      if (api.poll && origins.has(row.id)) {
        // An imported viewer's selection is not the hub reader's ballot.
        for (const count of api.poll.results?.answer_counts ?? []) count.me_voted = false
      } else if (api.poll) {
        const previous = api.poll.results?.answer_counts ?? []
        api.poll.results = { is_finalized: !!api.poll.results?.is_finalized, answer_counts: api.poll.answers.map(({ answer_id: id }) => {
          const local = ballots.get(row.id)?.get(id)
          return { id, count: (previous.find(c => c.id === id)?.count ?? 0) + (local?.count ?? 0), me_voted: !!local?.me_voted }
        }) }
      }
      const listed = new Set(api.mentions.map((u) => u.id))
      api.mentions = [...api.mentions, ...mentioned(row).flatMap((id) => (authors.has(id) && !listed.has(id) ? [userToAPI(authors.get(id)!)] : []))]
      return { ...api, ...(summary.size > 0 && { reactions_summary: [...summary.values()] }), ...origins.get(row.id), ...(carriers.has(row.id) && { board_carrier: true }), ...inboxes.get(row.id) }
    })))
    return Promise.all(messages.map(async (message) => asRead(this.hub, v.userId, await this.hub.merged.told(asOfToday(message)))))
  }

  // Each picture's colours, drawn in its place until it is there (attachments.ts). Never a spoiler's. Nor by the id
  // of a file the hub has no copy of for this message: that id is its sender's word (mirror-files.ts). And its size
  // where the message came without one: with no room kept for it, it pushes the chat as it loads.
  private async tinted<T extends { attachments: object[]; components?: unknown; message_snapshots?: Array<{ message: { attachments?: object[]; components?: unknown } }> }>(messages: T[]): Promise<T[]> {
    type Drawn = FileMark & { tint?: string; width?: number | null; height?: number | null }
    type Holder = { attachments?: Drawn[]; components?: unknown }
    const holders = messages.flatMap((m) => [m, ...(m.message_snapshots ?? []).flatMap((s) => (s.message ? [s.message] : []))]) as Holder[]
    const files = holders.flatMap((m) => {
      const listed = listedFiles(m)
      return (m.attachments ?? []).map((a, i) => ({ a, open: !spoilerFile(listed[i]!), copy: hasCopy(a as MirrorFile) }))
    })
    const looks = await this.hub.store.looks([...new Set(files.filter((f) => f.copy && (f.open || !f.a.width)).map((f) => f.a.id))])
    // Only the hub's own: a copied message keeps whatever its sender put beside a file.
    for (const { a, open, copy } of files) {
      const look = copy ? looks.get(a.id) : undefined
      if (open && look?.tint) a.tint = look.tint
      else delete a.tint
      // A film that lay on its side as its message was written stands up by now. A picture stays as its message has it: the
      // hub's size of one is as it lies in its file.
      if (look?.width && (!(a.width && a.height) || (look.upright && a.width === look.height && a.height === look.width))) Object.assign(a, { width: look.width, height: look.height })
    }
    return messages
  }

  // `read` with the newest page: how far he has read as his device knows it, 0 for not at all; what is kept here counts
  // where it is further. The chat opens at that message, so where it lies above the page, the stretch round it comes in the
  // same answer, its two sides as after= and before= give them, and he waits once instead of twice. `history`: the chat's
  // count of changes from before it was read.
  // `jobs=1`: with the jobs whose cards stand on these messages, which would otherwise come after them and take their place.
  // Without them where they cannot be read: the messages wait for none.
  async messages(v: Viewer, channelId: string, query: URLSearchParams) {
    if (query.get('jobs') !== '1') return this.around(v, channelId, query)
    const read = this.hub.jobs.read(channelId).catch((error: unknown) => { console.error('[jobs] left out of a page:', error); return { jobs: [] } })
    const [page, { jobs }] = await Promise.all([this.around(v, channelId, query), read])
    const stretch = 'read' in page ? [...page.read.newer.messages, ...page.read.older.messages] : []
    const ids = new Set([...page.messages, ...stretch].map((m) => m.id)), cards = jobs.filter((job) => job.message_id && ids.has(job.message_id))
    return cards.length ? { ...page, jobs: cards } : page
  }

  private async around(v: Viewer, channelId: string, query: URLSearchParams) {
    const told = query.get('read')
    if (query.get('before') || query.get('after')) return this.page(v, channelId, query)
    if (!told) return this.filled(v, channelId, query)
    if (!/^\d{1,20}$/.test(told)) throw new HttpError(400, 'read must be a message id')
    const history = this.hub.events.history((id) => id === channelId, v.userId), page = await this.filled(v, channelId, query)
    const kept = (await this.hub.store.readIn(v.userId, channelId)) ?? '0', read = compareSnowflakes(kept, told) > 0 ? kept : told
    if (BigInt(read) === 0n) return { ...page, history }
    if (!page.hasMore || compareSnowflakes(page.messages[0]?.id ?? read, read) <= 0) return { ...page, read_to: read, history }
    const side = async (query: Record<string, string>) => {
      const { messages, hasMore } = await this.page(v, channelId, new URLSearchParams(query))
      return { messages, hasMore }
    }
    const [newer, older, count] = await Promise.all([side({ after: String(BigInt(read) - 1n), limit: '100' }), side({ before: read }), this.newSince(v, channelId, read)])
    return { ...page, read: { id: read, newer, older, history, count } }
  }

  // An agent's steps fold: fifty messages can be less than the screen holds, and the chat then opened with outlines over
  // them and asked again. The page above comes with such a page.
  private async filled(v: Viewer, channelId: string, query: URLSearchParams) {
    const page = await this.page(v, channelId, query)
    if (!page.hasMore || page.messages.length !== 50 || fillsScreen(page.messages)) return page
    const above = await this.page(v, channelId, new URLSearchParams({ before: page.messages[0]!.id }))
    return { ...page, messages: [...above.messages, ...page.messages], hasMore: above.hasMore }
  }

  /** How many messages others wrote after this one: the bar over a chat says it where more is new than its pages hold. */
  private async newSince(v: Viewer, channelId: string, id: string) {
    const at = (await this.prisma.message.findFirst({ where: { id, channelId }, select: { timestamp: true } }))?.timestamp ?? snowflakeDate(id)
    return this.prisma.message.count({ where: { channelId, authorId: { not: v.userId }, timestamp: { gte: at }, NOT: { timestamp: at, id: { lte: id } } } })
  }

  // `count=1` with after=: and how many there are in all (newSince).
  // Oldest first. A thread's first page starts with its starter message, like Discord.
  private async page(v: Viewer, channelId: string, query: URLSearchParams) {
    const grant = this.hub.access.generation
    const channel = await this.channel(v, channelId, P.READ_MESSAGE_HISTORY)
    const limit = Math.min(Math.max(Number(query.get('limit')) || 50, 1), 100)
    const cursor = (name: string) => {
      const id = query.get(name)
      if (id && !/^\d{1,20}$/.test(id)) throw new HttpError(400, `${name} must be a message id`)
      return id || null
    }
    const before = cursor('before')
    // Discord's after=: the oldest messages newer than it, and hasMore says newer ones remain.
    const after = before ? null : cursor('after')
    const order = after ? 'asc' : 'desc'
    // A page is cut where it is ordered: at the cursor message's time, then its id. Not at its
    // id alone, which as text puts every 19-digit id below most 18-digit ones. A cursor that
    // is no message of this channel (deleted since) stands at the time its id was made.
    const anchor = before ?? after
    const at = anchor ? ((await this.prisma.message.findFirst({ where: { id: anchor, channelId }, select: { timestamp: true } }))?.timestamp ?? snowflakeDate(anchor)) : null
    const history = this.prisma.message.findMany({
      where: {
        channelId,
        ...(before && at && { timestamp: { lte: at }, NOT: { timestamp: at, id: { gte: before } } }),
        ...(after && at && { timestamp: { gte: at }, NOT: { timestamp: at, id: { lte: after } } }),
      },
      orderBy: [{ timestamp: order }, { id: order }],
      take: limit,
    })
    // A bounded page may omit both the beginning and the newest reply.
    // Read the thread totals in the same snapshot only for a reconciliation.
    const stamp = this.hub.counts.stamp(channelId)
    const [rows, thread] = query.get('thread_card') === '1' && THREAD_TYPES.has(channel.type)
      ? await this.prisma.$transaction([history, this.prisma.channel.findUniqueOrThrow({
          where: { id: channelId }, select: { id: true, messageCount: true, lastMessageId: true },
        })])
      : [await history, undefined] as const
    if (!after) rows.reverse()
    const hasMore = rows.length === limit
    if (!after && !hasMore && channel.starterMessageId && !rows.some((row) => row.id === channel.starterMessageId)) {
      const starter = await this.starterOf(channel)
      if (starter) rows.unshift(starter)
    }
    const messages = await this.toClient(v, rows, () => channel.guildId ?? undefined)
    const count = after && query.get('count') === '1' ? await this.newSince(v, channelId, after) : undefined
    if (grant !== this.hub.access.generation) await this.channel(v, channelId, P.READ_MESSAGE_HISTORY)
    return { messages, hasMore, ...(count !== undefined && { count }),
      ...(thread && { thread_card: (await this.hub.boards.withoutCarriers([{ id: thread.id, message_count: thread.messageCount, last_message_id: thread.lastMessageId, ...stamp }]))[0] }),
      ...(!before && !after && { privateReplies: this.hub.twin.privateReplies?.list(v.userId, channelId) ?? [] }) }
  }

  // A channel the viewer can view (404 otherwise, so hidden channels do not
  // even exist for them) and where they hold `perm` (403 otherwise).
  // One channel or thread by id, as /client/state lists them: also one no list shows (a test
  // fixture, fixtures.ts), which is how #/c/<id> opens it.
  async channelById(v: Viewer, channelId: string) {
    const c = await this.channel(v, channelId)
    const permissions = String(await this.hub.access.channel(v.userId, c.id))
    const overwrites = (await this.hub.store.overwrites()).get(c.id) ?? []
    const thread = THREAD_TYPES.has(c.type)
    const [row] = await this.hub.boards.withoutCarriers([{ ...channelToAPI(c), permission_overwrites: overwrites, permissions, ...(thread && { last_message_id: c.lastMessageId, ...this.hub.threadNames.fields(c.id, Boolean(c.archived)) }) }])
    return row!
  }

  // Manage Threads: when somebody last wrote in each open thread he sees (thread-touched.ts).
  async threadsTouched(v: Viewer): Promise<Record<string, string | null>> {
    const { listed } = await this.hub.access.view(v.userId)
    return Object.fromEntries((await threadsTouched(this.prisma)).filter((t) => listed.has(t.id)).map((t) => [t.id, t.touched]))
  }

  private channel(v: Viewer, channelId: string, perm = 0n) {
    return this.hub.access.viewable(v.userId, channelId, perm)
  }

  // Reactions removed as each person taking theirs back, so every client, bot and copy hears it.
  private async removeReactions(channelId: string, messageId: string, which: { emoji?: string; userId?: string }) {
    const rows = await this.prisma.reaction.findMany({ where: { messageId, ...(which.emoji !== undefined && { emoji: which.emoji }), ...(which.userId !== undefined && { userId: which.userId }) } })
    for (const row of rows) await this.hub.twin.simulateUserReaction({ channelId, messageId, userId: row.userId, emoji: row.emoji, remove: true })
  }

  private async messageIn(v: Viewer, channelId: string, messageId: string, perm = 0n) {
    await this.channel(v, channelId, perm)
    const message = await this.prisma.message.findUnique({ where: { id: messageId } })
    if (!message) throw new HttpError(404, 'Unknown message')
    // A thread's starter message lives in the parent channel.
    if (message.channelId !== channelId) {
      const thread = await this.prisma.channel.findUnique({ where: { id: channelId } })
      if (!thread || thread.starterMessageId !== messageId || !(await this.starterOf(thread))) throw new HttpError(404, 'Unknown message')
    }
    return message
  }

  // The message a thread was started from, in its parent, as Discord has it: one a thread can start
  // from (THREAD_STARTERS). A mirrored thread is taken to share its starter's id; where that id is
  // the parent's "started a thread" notice (type 18) the thread has no starter: the notice belongs
  // to the parent and is not shown in the thread.
  async starterOf(thread: { starterMessageId: string | null; parentId: string | null }) {
    if (!thread.starterMessageId) return null
    const starter = await this.prisma.message.findUnique({ where: { id: thread.starterMessageId } })
    return starter && starter.channelId === thread.parentId && THREAD_STARTERS.includes(starter.type) ? starter : null
  }

  // --- writes

  // Count only successful writes, while their readbacks overlap. A later
  // pin, unpin or drag owns the event. An older drag still needs a current
  // answer, but must never broadcast its old snapshot to the other windows.
  private readonly pinReads = new Map<string, { version: number; pending: number }>()
  private async publishFavourites(userId: string, reply: (favourites: string[]) => void) {
    const reads = this.pinReads.get(userId) ?? { version: 0, pending: 0 }
    this.pinReads.set(userId, reads)
    reads.pending++
    const mine = ++reads.version
    let published = false
    const finish = () => {
      if (--reads.pending === 0) this.pinReads.delete(userId)
    }
    const publish = async (respond?: (favourites: string[]) => void) => {
      const version = reads.version
      const saved = await this.hub.store.favourites(userId)
      const view = await this.hub.access.view(userId)
      if (version !== reads.version || !this.hub.access.isCurrent(view)) return false
      const favourites = saved.filter(id => view.listed.has(id))
      if (mine === version) {
        this.hub.events.send('FAVOURITES_UPDATE', { favourites }, { userId })
        published = true
      }
      respond?.(favourites)
      return true
    }
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (await publish(reply)) return
      }
      throw new HttpError(503, 'Pins or permissions are changing. Try again.')
    } catch (error) {
      // The write committed. Other sessions cannot hear the writer's local
      // recovery. Give just the latest publication one fresh, scoped read.
      if (!published && mine === reads.version) {
        reads.pending++
        setTimeout(() => {
          if (mine !== reads.version) return finish()
          void publish().catch(() => {}).finally(finish)
        }, 250).unref()
      }
      throw error
    } finally {
      finish()
    }
  }

  // With a nonce and enforce_nonce (Discord's), a send this person already made here comes back
  // as that message, and nothing new is made, posted or delivered: an outbox may send again
  // after a lost answer, a reload or a restart. The receipt is written with the message itself
  // (the twin's send-once.ts), so no stop of the hub leaves one without the other; the same send
  // twice at once is one send.
  // spoken: the Talk bot posts what he said in the thread's talk room (talk-post.ts); the message is
  // marked talk: true. Never taken from a body: a client cannot mark a typed message as spoken.
  // grow: the send is the author's last message made longer (talk-post.ts), and takes its place.
  async postMessage(v: Viewer, channelId: string, body: Body, { spoken = false, grow, unheard, line, written }: { spoken?: boolean; grow?: Grow; unheard?: string[]; line?: boolean; /** It comes only now: when it was written. */ written?: string } = {}): Promise<Awaited<ReturnType<ClientApi['post']>>> {
    const forItsBot = { ...(unheard?.length && { unheard }), ...(line && { line }) }
    return (await this.submitMessage(v, channelId, body, spoken, grow, Object.keys(forItsBot).length ? forItsBot : undefined, written)).message
  }

  private async submitMessage(v: Viewer, channelId: string, body: Body, spoken = false, grow?: Grow, forItsBot?: Record<string, unknown>, written?: string) {
    const nonce = nonceOf(body['nonce'])
    if (nonce === null || body['enforce_nonce'] !== true) return { message: await this.post(v, channelId, body, nonce, false, spoken, grow, forItsBot, written), replay: false }
    const key = { channelId, authorId: v.userId, nonce }
    let replay = true
    const message = await this.hub.twin.joinedSend(key, async () => {
      const earlier = await this.hub.twin.sentBefore(key)
      if (earlier) return this.sentBefore(v, channelId, earlier)
      const message = await this.post(v, channelId, body, nonce, true, spoken, grow, forItsBot, written).then(created => {
        replay = false
        return created
      }, (error) => {
        if (error instanceof SentBefore) return this.sentBefore(v, channelId, error.messageId)
        throw error
      })
      // A version of the hub from before the receipt was written with the message looks for it in
      // the hub's own database. Kept there too, so going back to that version does not post twice.
      await this.hub.store.saveNonce(channelId, v.userId, nonce, message.id).catch((error) => console.error('[hub] receipt for an older version not kept:', error))
      return message
    })
    await this.hub.waitingSends.sent(channelId, v.userId, nonce).catch((error) => console.error('[waiting sends]', error))
    return { message, replay }
  }

  private async sentRow(v: Viewer, channelId: string, messageId: string) {
    const row = await this.prisma.message.findUnique({ where: { id: messageId } })
    // Sent, and deleted since: it is not sent again.
    if (!row) throw new HttpError(410, 'This message was sent and has been deleted since')
    if (row.authorId !== v.userId || row.channelId !== channelId) throw new HttpError(404, 'Unknown message')
    return row
  }

  private async sentBefore(v: Viewer, channelId: string, messageId: string) {
    const channel = await this.channel(v, channelId, P.READ_MESSAGE_HISTORY)
    const row = await this.sentRow(v, channelId, messageId)
    // Taken in, and never given out (the hub failed at that moment): given now.
    await this.hub.twin.announceIfOwed(messageId)
    const author = await this.prisma.user.findUniqueOrThrow({ where: { id: row.authorId } })
    return messageToAPI(row, author, channel.guildId ?? undefined)
  }

  // A message that comes before its files.
  private async early(v: Viewer, channelId: string, body: Body) {
    await this.hub.passes.take(v, channelId, body)
    checkForSecrets(body)
    const nonce = nonceOf(body['nonce'])
    if (nonce === null || body['enforce_nonce'] !== true) throw new HttpError(400, 'nonce and enforce_nonce: true are required')
    body['after'] = nonceOf(body['after'])
    return this.hub.waitingSends.accept(v, channelId, nonce, body)
  }

  // The channel, where this person may write in it now.
  async writable(v: Viewer, channelId: string) {
    const channel = await this.channel(v, channelId)
    // A voice channel has its own chat, as on Discord; Send Messages decides, as in a text channel.
    if (channel.type === ChannelType.GuildCategory) throw new HttpError(400, 'Cannot post here')
    const thread = THREAD_TYPES.has(channel.type)
    const closed = this.hub.dms.closedNote(channelId)
    if (closed) throw new HttpError(409, closed)
    if (!(await this.hub.access.can(v.userId, channelId, thread ? P.SEND_MESSAGES_IN_THREADS : P.SEND_MESSAGES))) throw new HttpError(403, 'You cannot send messages here')
    if (thread) await this.notLocked(v, channel)
    return channel
  }

  private async post(v: Viewer, channelId: string, body: Body, nonce: string | null, once: boolean, spoken = false, grow?: Grow, forItsBot?: Record<string, unknown>, written?: string) {
    const grant = this.hub.access.generation
    const channel = await this.writable(v, channelId)
    const thread = THREAD_TYPES.has(channel.type)
    // Queue, fork or add instead of interrupting: only where the thread's agent takes it now, never
    // turned into an interrupt. A forward carries none.
    const chosen = body['delivery'] === undefined || body['delivery'] === null ? null : isDelivery(body['delivery']) ? body['delivery'] : badDelivery()
    const start = startOf(body['start'])
    if (start && thread) throw new HttpError(400, 'start goes with a message that begins a thread, not one in it')
    // Writing in an archived thread opens it (thread-touched.ts, for whoever writes). A send opens it first, as on
    // Discord: a bot that started since knows only the open threads, and hears nothing said in another. Nor is a
    // queue on offer there before: the hub keeps no session of an archived thread.
    const reopen = async (archived = false) => { if (thread && channel.archived) await this.hub.twin.simulateThreadArchive({ channelId, archived }) }
    // Sending a message in a thread joins it, as on Discord.
    const sent = async <T>(message: T) => {
      if (thread) await this.hub.twin.simulateThreadMember({ channelId, userId: v.userId, joined: true })
      return message
    }
    // A forward (Discord's message_reference type 1): a snapshot of a message the viewer can read, and nothing else.
    const reference = body['message_reference'] as Body | undefined
    if (reference?.['type'] === 1) {
      const source = await this.messageIn(v, str(reference['channel_id'], 'message_reference.channel_id'), str(reference['message_id'], 'message_reference.message_id'), P.READ_MESSAGE_HISTORY)
      if (body['content'] || chosen || start || (Array.isArray(body['attachmentIds']) && body['attachmentIds'].length)) throw new HttpError(400, 'A forward carries only the forwarded message')
      const from = await this.prisma.channel.findUnique({ where: { id: source.channelId } })
      if (grant !== this.hub.access.generation) throw new HttpError(409, 'Permissions changed. Check the source and destination again.')
      await reopen()
      const forwarded = await this.hub.twin.simulateUserMessage({
        channelId,
        userId: v.userId,
        content: '',
        messageReference: { type: 1, message_id: source.id, channel_id: source.channelId, ...(from?.guildId && { guild_id: from.guildId }) },
        extra: { message_snapshots: [messageSnapshot(source)] },
        ...(nonce !== null && { nonce, once }),
      })
      // The forwarder could read the source: its files go with the forward, even to another server, and stay after the source is deleted.
      await this.hub.noteForward(forwarded, true)
      return sent(forwarded)
    }
    if (Array.isArray(body['attachmentIds']) && body['attachmentIds'].length && !(await this.hub.access.can(v.userId, channelId, P.ATTACH_FILES))) throw new HttpError(403, 'You cannot attach files here')
    const grown = await grow?.()
    const content = messageText(grown?.content ?? body['content'])
    const attachments = await this.attachmentsFor(v, body['attachmentIds'], body['descriptions'])
    if (!content.trim() && attachments.length === 0) throw new HttpError(400, 'Empty message')
    this.hub.friends.fits(channelId, attachments)
    // The recording comes first; pictures may come with it, as they do not on Discord.
    const voice = body['voice'] === true && attachments[0]?.content_type?.startsWith('audio/') === true
    const marks = voice ? marksOf(body['marks'], attachments.length - 1) : []
    // Discord's message_reference and allowed_mentions.replied_user (pings by default, off when
    // allowed_mentions leaves it out); replyTo is the older field.
    const replyTo = typeof reference?.['message_id'] === 'string' ? reference['message_id'] : typeof body['replyTo'] === 'string' ? body['replyTo'] : null
    const allowed = body['allowed_mentions'] as { replied_user?: unknown } | undefined
    // A message deleted meanwhile leaves nothing to answer: his words go without it (Discord's fail_if_not_exists: false).
    // So do those of one who may not read here what was said before: a reply would name its author to him.
    const replied = replyTo && await this.hub.access.can(v.userId, channelId, P.READ_MESSAGE_HISTORY) ? await this.messageIn(v, channelId, replyTo).catch((error) => { if (error instanceof HttpError && error.status === 404) return null; throw error }) : null
    const pinged = replied && replied.authorId !== v.userId && (allowed ? allowed.replied_user === true : true) ? await this.prisma.user.findUnique({ where: { id: replied.authorId } }) : null
    const delivery = chosen ?? (this.hub.agentChats.has(channel) && body['join'] === true ? await this.joined(v, channelId, body['join_after']) : null)
    // After every other check: what is refused leaves the thread as he closed it.
    await reopen()
    if (chosen && !(await this.hub.queues.offered(channelId, chosen))) {
      await reopen(true)
      throw new HttpError(409, chosen === 'add' ? 'This thread does not take an added message now' : 'This thread does not take a queued or forked message now')
    }
    const message = await this.hub.twin.simulateUserMessage({
      channelId,
      userId: v.userId,
      content,
      attachments,
      mentionEveryone: await this.mentionsEveryone(v, channel, content),
      mentionRoles: await this.mentionedRoles(v, channel, content),
      flags: (voice ? MessageFlags.IsVoiceMessage : 0) | (Number(body['flags']) & MessageFlags.SuppressNotifications),
      ...(pinged && { mentions: [userToAPI(pinged)] }),
      ...(replied && { type: MessageType.Reply, messageReference: { message_id: replied.id, channel_id: replied.channelId, guild_id: channel.guildId ?? undefined } }),
      ...((delivery || spoken || marks.length || start || written) && { extra: { ...(delivery && { delivery } satisfies { delivery: Delivery }), ...(spoken && { talk: true }), ...(marks.length && { voice_marks: marks }), ...(start && { start }), ...(written && { written }) } }),
      ...(nonce !== null && { nonce, once }),
      ...(grown && { inPlaceOf: grown.inPlaceOf }),
      ...(forItsBot && { forItsBot }),
    })
    return sent(message)
  }

  // His own words are no news to him. Where he had read all before them the chat stays read, also with no window of his
  // open there: a scheduled message, one the hub sent for him, a forward, a new post, one he wrote on Discord. Called for
  // every message as it goes out (events.ts), so his devices hear this first.
  async readOwn(userId: string, channelId: string, messageId: string) {
    const others = await this.newest({ channelId, id: { not: messageId } })
    const before = others.find((id) => compareSnowflakes(id, messageId) < 0), read = await this.hub.store.readIn(userId, channelId)
    if (before ? !read || compareSnowflakes(before, read) > 0 : others.length) return
    // Who has not opened the app yet gets no position: with one, the page would not take all it shows at first sight for read.
    if (!read && !(await this.hub.store.hasRead(userId))) return
    await this.hub.store.markRead(userId, [[channelId, messageId]])
    this.hub.events.send('MESSAGE_ACK', { channel_id: channelId, message_id: messageId, manual: false }, { userId })
  }

  /** A thread that is begun while the owner is away: all of it is new to him, so it opens at its first message, as every chat
   *  with news does at the first of those. One that is begun while he is there opens at its end; so does one that comes
   *  from Discord, where he can have read it. */
  async begunAway(threadId: string) {
    const owner = this.hub.options.config.ownerUserId
    if (!this.hub.daysThere.away() || !(await this.hub.store.hasRead(owner)) || (await this.hub.store.isFromDiscord(threadId))) return
    await this.hub.store.markRead(owner, [[threadId, threadId]])
    this.hub.events.send('MESSAGE_ACK', { channel_id: threadId, message_id: threadId, manual: false }, { userId: owner })
  }

  // A read that comes after such a message was sent (his phone had been away): with only his own words behind it, up to the last.
  private async pastOwn(userId: string, entries: Array<[string, string]>) {
    if (!entries.length) return entries
    const stood = await this.hub.store.readState(userId)
    const last = new Map((await this.prisma.channel.findMany({ where: { id: { in: entries.map(([id]) => id) } }, select: { id: true, lastMessageId: true } })).map((c) => [c.id, c.lastMessageId]))
    return Promise.all(entries.map(async ([channelId, at]): Promise<[string, string]> => {
      const newest = last.get(channelId)
      // One that moves nothing says nothing new: he may have marked the chat unread since.
      if (!newest || compareSnowflakes(newest, at) <= 0 || (stood[channelId] && compareSnowflakes(at, stood[channelId]) <= 0)) return [channelId, at]
      return [channelId, (await this.newest({ channelId, NOT: { authorId: userId } })).some((id) => compareSnowflakes(id, at) > 0) ? at : newest]
    }))
  }

  // By time: as text, a longer ID of Discord's sorts before a shorter, older one. A few, for those of one moment.
  private async newest(where: { channelId: string; id?: { not: string }; NOT?: { authorId: string } }) {
    return (await this.prisma.message.findMany({ where, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }], take: 5, select: { id: true } })).map((m) => m.id)
  }

  // How a message goes that belongs to the person's last one in the thread, sent moments before from
  // any device: it is queued with one that still waits, else added to the run, so it stops nothing.
  // Null: it goes as any other. `after`: the ms between the two presses, which outlives a slow
  // upload or a time without a connection. The way is written with the message, so a send that
  // comes again has the one it had.
  private async joined(v: Viewer, channelId: string, after: unknown): Promise<Delivery | null> {
    // The agent asks something: what he writes is the answer, and added it would wait behind the question.
    if (this.hub.sessions.summaryOf(channelId)?.state === 'waiting') return null
    const pressed = typeof after === 'number' && after >= 0 && after <= JOIN_MS
    const last = await this.prisma.message.findFirst({
      where: { channelId, authorId: v.userId, type: { in: [MessageType.Default, MessageType.Reply] }, ...(!pressed && { timestamp: { gte: new Date(Date.now() - JOIN_MS) } }) },
      orderBy: { id: 'desc' },
      select: { extra: true },
    })
    if (!last) return null
    const { delivery, delivery_outcome: outcome } = JSON.parse(last.extra || '{}') as { delivery?: Delivery; delivery_outcome?: Outcome }
    if (delivery === 'fork' || outcome === 'removed' || outcome === 'dropped') return null
    const way = delivery === 'queue' && !outcome ? 'queue' : 'add'
    return (await this.hub.queues.offered(channelId, way)) ? way : null
  }

  // Files this person uploaded, from any of their devices, as Discord attachment objects with signed URLs. Any number:
  // Discord's 10 per message does not hold on Vocorum, and none is ever left out.
  // descriptions: optional alt text per attachment id, as Discord's `description`.
  async attachmentsFor(v: Pick<Viewer, 'userId'>, value: unknown, descriptions?: unknown): Promise<APIAttachment[]> {
    const ids = Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string'))] : []
    const alt = descriptions && typeof descriptions === 'object' ? (descriptions as Record<string, unknown>) : {}
    const attachments: APIAttachment[] = []
    await this.hub.attachments.parts.taken(ids)
    for (const id of ids) {
      const row = await this.hub.store.getAttachment(id)
      if (!row || (await this.hub.uploaderOf(row)) !== v.userId) throw new FileGone(400, 'Unknown attachment')
      if (!(await this.hub.attachments.whole(row))) throw new FileGone(409, 'A file of this message is not whole on the hub. Send it again.')
      const url = this.hub.attachments.url(row.id, row.filename)
      attachments.push({
        id: row.id,
        filename: row.filename,
        size: row.size,
        content_type: row.contentType,
        url,
        proxy_url: url,
        ...(row.width != null && row.height != null && { width: row.width, height: row.height }),
        ...(row.durationSecs != null && { duration_secs: row.durationSecs }),
        ...(row.waveform && { waveform: row.waveform }),
        ...(typeof alt[row.id] === 'string' && (alt[row.id] as string).trim() && { description: (alt[row.id] as string).trim() }),
      })
    }
    return attachments
  }

  // Hiding a preview is a local flag change. A text edit would also advance
  // the edit timestamp and could submit an unrelated, interrupted draft.
  private async suppressEmbeds(req: http.IncomingMessage, v: Viewer, channelId: string, id: string, stamp: string | null) {
    const access = this.hub.access
    const view = await access.view(v.userId)
    const channel = await this.channel(v, channelId, P.READ_MESSAGE_HISTORY)
    const stale = () => new HttpError(409, 'The message changed meanwhile. Try again.')
    const local = async () => {
      if ((await this.hub.mirror.origins([id])).has(id)) throw new HttpError(403, 'This message is read-only')
    }
    // Do not accept the parent-channel alias allowed for reading thread starters.
    const original = await this.prisma.message.findUnique({ where: { id }, select: { channelId: true, authorId: true, content: true, embeds: true } })
    if (!original || original.channelId !== channelId) throw new HttpError(404, 'Unknown message')
    if (original.authorId !== v.userId) throw new HttpError(403, 'You can only hide previews on your own messages')
    await local()
    const author = await this.prisma.user.findUniqueOrThrow({ where: { id: v.userId } })
    const { saved, changed } = await this.prisma.$transaction(async tx => {
      const row = await tx.message.findUnique({ where: { id } })
      if (!row || row.channelId !== channelId || row.authorId !== v.userId || !access.isCurrent(view)) throw stale()
      if (row.content !== original.content || row.embeds !== original.embeds) throw stale()
      if ((row.editedTimestamp ? isoTimestamp(row.editedTimestamp) : null) !== stamp) throw stale()
      const embeds: unknown = JSON.parse(row.embeds)
      if (!Array.isArray(embeds) || !embeds.length) throw new HttpError(409, 'No preview to hide')
      const changed = !(row.flags & MessageFlags.SuppressEmbeds)
      const saved = changed ? await tx.message.update({ where: { id }, data: { flags: row.flags | MessageFlags.SuppressEmbeds } }) : row
      // The origin and access checks live outside the message database. A
      // refusal here rolls the flag update back, including on a lost grant.
      await local()
      const device = await this.hub.auth.requireDevice(req)
      if (device.id !== v.device.id || this.hub.userOf(device) !== v.userId || !access.isCurrent(view)) throw stale()
      return { saved, changed }
    })
    const update = changed ? await this.hub.events.messageChanged(id) : messageToAPI(saved, author, channel.guildId ?? undefined)
    if (!update) throw new HttpError(404, 'Unknown message')
    Reflect.deleteProperty(update, 'inbox')
    return this.hub.inbox.withInbox(v.userId, update)
  }

  async editMessage(v: Viewer, channelId: string, messageId: string, body: Body) {
    const access = this.hub.access
    const view = await access.view(v.userId)
    const message = await this.messageIn(v, channelId, messageId, P.READ_MESSAGE_HISTORY)
    if (message.authorId !== v.userId) throw new HttpError(403, 'You can only edit your own messages')
    const stamp = body['edited_timestamp']
    const stale = () => new HttpError(409, 'Message or access changed. Review the latest version before saving.')
    if (stamp !== undefined && stamp !== (message.editedTimestamp ? isoTimestamp(message.editedTimestamp) : null)) throw stale()
    if (typeof body['content'] !== 'string') throw new HttpError(400, 'content is required')
    const content = messageText(body['content'])
    // As when it was sent: a message may be its files alone, never nothing.
    if (!content.trim() && !JSON.parse(message.attachments).length) throw new HttpError(400, 'Empty message')
    const channel = await this.prisma.channel.findUniqueOrThrow({ where: { id: message.channelId } })
    const thread = THREAD_TYPES.has(channel.type)
    if (!(await access.can(v.userId, channel.id, thread ? P.SEND_MESSAGES_IN_THREADS : P.SEND_MESSAGES))) throw new HttpError(403, 'You cannot edit messages here')
    if (thread) await this.notLocked(v, channel)
    return this.hub.twin.simulateUserMessageEdit({
      channelId: message.channelId, messageId, content,
      mentionEveryone: await this.mentionsEveryone(v, channel, content),
      mentionRoles: await this.mentionedRoles(v, channel, content),
      // Said aloud (talk-post.ts) is about the words he said: other words typed over them are not.
      forget: ['talk'],
      // The message or grant can change while the mention checks run. A
      // legacy client without a stamp still has to match our initial read.
      checkEdit: current => {
        if (!access.isCurrent(view)) throw stale()
        if (!current || current.channelId !== message.channelId) throw new HttpError(404, 'Unknown message')
        if (current.authorId !== v.userId || current.content !== message.content || current.editedTimestamp?.getTime() !== message.editedTimestamp?.getTime()) throw stale()
      },
    })
  }

  // Discord's mention_everyone: @everyone or @here outside code, in a server, from someone who may mention everyone.
  private async mentionsEveryone(v: Viewer, channel: { id: string; guildId: string | null }, content: string) {
    return Boolean(channel.guildId) && /(?<![\w@])@(everyone|here)\b/.test(mentionText(content)) && (await this.hub.access.can(v.userId, channel.id, P.MENTION_EVERYONE))
  }

  // Discord's mention_roles: this server's roles mentioned outside code that the author may mention, a
  // mentionable role by anyone and any role with Mention Everyone. The @everyone role is not one of them.
  private async mentionedRoles(v: Viewer, channel: { id: string; guildId: string | null }, content: string) {
    if (!channel.guildId) return []
    const ids = [...new Set([...mentionText(content).matchAll(/<@&(\d{5,20})>/g)].map((m) => m[1]!))].filter((id) => id !== channel.guildId)
    if (ids.length === 0) return []
    const roles = await this.prisma.role.findMany({ where: { guildId: channel.guildId, id: { in: ids } }, select: { id: true, mentionable: true } })
    const any = roles.some((r) => !r.mentionable) && (await this.hub.access.can(v.userId, channel.id, P.MENTION_EVERYONE))
    const allowed = new Set(roles.filter((r) => r.mentionable || any).map((r) => r.id))
    return ids.filter((id) => allowed.has(id))
  }

  // Your own messages, or anyone's with Manage Messages.
  async deleteMessage(v: Viewer, channelId: string, messageId: string, conditional?: { req: http.IncomingMessage; expected: string }) {
    const access = this.hub.access
    const view = await access.view(v.userId)
    const message = await this.messageIn(v, channelId, messageId, conditional ? P.READ_MESSAGE_HISTORY : 0n)
    if (conditional && message.channelId !== channelId) throw new HttpError(404, 'Unknown message')
    const permissions = view.channels.get(channelId) ?? 0n
    requireMessageDelete(v.userId, message.authorId, permissions)
    const stale = () => new HttpError(409, 'Message or access changed. Check the message before deleting.')
    await this.hub.twin.simulateUserMessageDelete({
      channelId: message.channelId, messageId,
      checkDelete: current => {
        if (!current || current.channelId !== message.channelId) throw new HttpError(404, 'Unknown message')
        if (!access.isCurrent(view)) throw stale()
        requireMessageDelete(v.userId, current.authorId, permissions)
        if (conditional && deleteRevision(current) !== conditional.expected) throw stale()
      },
      beforeCommit: async () => {
        if (conditional) {
          const device = await this.hub.auth.requireDevice(conditional.req)
          if (device.id !== v.device.id || this.hub.userOf(device) !== v.userId) throw stale()
        }
        if (!access.isCurrent(view)) throw stale()
      },
    })
    await this.hub.store.deletedHere([messageId], message.channelId)
  }

  private async deleteSelectedMessages(v: Viewer, channelId: string, ids: string[]) {
    await this.channel(v, channelId)
    const access = this.hub.access
    const view = await access.view(v.userId)
    const permissions = view.channels.get(channelId) ?? 0n
    const stale = () => new HttpError(409, 'The messages changed meanwhile. Look at what is selected and try again.')
    const guildId = await this.prisma.$transaction(async (tx) => {
      const channel = await tx.channel.findUnique({ where: { id: channelId }, select: { guildId: true, lastMessageId: true, messageCount: true } })
      const where = { channelId, id: { in: ids } }
      const selected = await tx.message.findMany({ where, select: { authorId: true } })
      // A missing ID and an ID from another chat are indistinguishable. This also excludes
      // a thread's parent-channel starter, even when the app displays it alongside the replies.
      if (!channel || selected.length !== ids.length || !access.isCurrent(view)) throw stale()
      for (const row of selected) requireMessageDelete(v.userId, row.authorId, permissions)
      const deleted = await tx.message.deleteMany({ where })
      if (deleted.count !== ids.length) throw stale() // roll back even a partial storage-level delete
      const replaceLast = channel.lastMessageId !== null && ids.includes(channel.lastMessageId)
      const last = replaceLast ? await tx.message.findFirst({ where: { channelId }, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }], select: { id: true } }) : null
      await tx.channel.update({ where: { id: channelId }, data: {
        messageCount: Math.max(0, channel.messageCount - deleted.count), ...(replaceLast && { lastMessageId: last?.id ?? null }),
      } })
      if (!access.isCurrent(view)) throw stale()
      return channel.guildId
    })
    await this.hub.store.deletedHere(ids, channelId)
    await this.hub.twin.tellLocalMessageDeletes(channelId, guildId, ids)
    return { deleted_ids: ids }
  }

  // Discord's POST /channels/:id/messages/:id/threads: the message starts a thread named by the person.
  async startThread(v: Viewer, channelId: string, messageId: string, body: Body) {
    const channel = await this.channel(v, channelId, P.READ_MESSAGE_HISTORY)
    if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) throw new HttpError(400, 'Threads start from messages in text channels')
    if (!(await this.hub.access.can(v.userId, channelId, P.CREATE_PUBLIC_THREADS))) throw new HttpError(403, 'You cannot create threads here')
    const message = await this.prisma.message.findUnique({ where: { id: messageId } })
    if (!message || message.channelId !== channelId) throw new HttpError(404, 'Unknown message')
    const name = typeof body['name'] === 'string' ? cutTo(body['name'].trim(), 100) : ''
    if (!name) throw new HttpError(400, 'A thread needs a name')
    if (!THREAD_STARTERS.includes(message.type) || message.flags & MessageFlags.Loading) throw new HttpError(400, 'A thread cannot start from this message')
    const existing = await this.prisma.channel.findFirst({ where: { OR: [{ id: messageId }, { starterMessageId: messageId }] } })
    // A message has one thread: asked for again (a lost answer, somebody else first), it is that one.
    if (existing) return channelToAPI(existing)
    const thread = await this.hub.twin.simulateUserThreadFromMessage({ channelId, messageId, userId: v.userId, name, type: channel.type === ChannelType.GuildAnnouncement ? ChannelType.AnnouncementThread : ChannelType.PublicThread })
    this.hub.access.invalidate()
    return thread
  }

  // A locked thread takes messages from moderators only, as on Discord (and the app's canSend): anyone
  // else is refused here too, whatever the app shows. Buttons still answer, as Discord's interactions do in a
  // locked thread. Bots post through the twin's own routes, not these.
  private async notLocked(v: Viewer, channel: { id: string; locked?: boolean | null }) {
    if (channel.locked && !(await this.hub.access.can(v.userId, channel.id, P.MANAGE_THREADS))) throw new ThreadLocked()
  }

  // The thread's starter, or anyone with Manage Threads. Locking and unlocking is for Manage Threads only, as on Discord.
  async patchThread(v: Viewer, channelId: string, body: Body) {
    const channel = await this.channel(v, channelId)
    if (!THREAD_TYPES.has(channel.type)) throw new HttpError(400, 'Only threads can be renamed or archived here')
    const moderator = await this.hub.access.can(v.userId, channelId, P.MANAGE_THREADS)
    if (channel.ownerId !== v.userId && !moderator) throw new HttpError(403, 'You cannot manage this thread')
    if (typeof body['locked'] === 'boolean' && !moderator) throw new HttpError(403, 'Only moderators can lock or unlock a thread')
    if (typeof body['name'] === 'string' && body['name'].trim()) {
      // The app says the names it knew when the change had to wait: one given meanwhile is not written over.
      const seen = Array.isArray(body['if_name']) ? body['if_name'] : null
      if (seen && !seen.includes(channel.name) && channel.name !== cutTo(body['name'].trim(), 100)) throw new HttpError(409, `It was renamed to “${channel.name}” meanwhile.`)
      await this.hub.twin.simulateThreadRename({ channelId, userId: v.userId, name: cutTo(body['name'].trim(), 100) })
    }
    if (typeof body['archived'] === 'boolean') await this.hub.twin.simulateThreadArchive({ channelId, archived: body['archived'], undo: !body['archived'] && body['undo'] === true })
    if (typeof body['locked'] === 'boolean') await this.hub.twin.simulateThreadLock({ channelId, locked: body['locked'] })
    if (body['role_line'] === null || typeof body['role_line'] === 'string') await this.hub.threadNames.setRole(channelId, body['role_line'] as string | null)
    const updated = await this.prisma.channel.findUniqueOrThrow({ where: { id: channelId } })
    const [row] = await this.hub.boards.withoutCarriers([{ ...channelToAPI(updated), ...this.hub.threadNames.fields(channelId, Boolean(updated.archived)) }])
    return row!
  }

  async uploadStream(req: http.IncomingMessage, device: DeviceRow) {
    const { filename, type } = namedFile(req)
    return uploaded(await this.hub.attachments.saveStream(req, { id: generateSnowflake(), filename, contentType: type, uploadedBy: `device:${device.id}` }))
  }

  // Multipart: voice notes (converted here) and older apps. A plain file comes as the raw body.
  async upload(req: http.IncomingMessage, device: DeviceRow) {
    const contentType = req.headers['content-type'] ?? ''
    if (!contentType.startsWith('multipart/form-data')) throw new HttpError(400, 'Expected multipart/form-data')
    const raw = await readBody(req, Number.MAX_SAFE_INTEGER)
    const form = await new Response(new Uint8Array(raw), { headers: { 'content-type': contentType } }).formData().catch(() => {
      throw new HttpError(400, 'Bad multipart body')
    })
    const file = form.get('file')
    if (!file || typeof file === 'string') throw new HttpError(400, 'file is required')
    let data: Buffer = Buffer.from(await file.arrayBuffer())
    let type = file.type || 'application/octet-stream'
    let filename = file.name || 'file'
    const voice = spokenOf(form.get('voice'), form.get('durationSecs'), form.get('waveform'))
    if (voice) {
      const converted = await toOggOpus(data, type)
      if (converted) {
        data = converted.data
        type = converted.contentType
        filename = 'voice-message.ogg'
      }
    }
    const saved = await this.hub.attachments.save({
      id: generateSnowflake(),
      filename,
      contentType: type,
      data,
      uploadedBy: `device:${device.id}`,
      ...voice,
    })
    return { id: saved.id, filename: saved.filename, size: saved.size, content_type: saved.contentType, url: saved.url, width: saved.width, height: saved.height }
  }

  // Discord gives a bot 3 seconds to acknowledge. Returns the ack (a modal
  // to open, a message update, a deferral) or {acknowledged: false}.
  // `by`: whose click, command or form this was. A bot that answers with a modal has opened it
  // for that person in that channel, and only then may they submit it.
  // The seconds are counted on the monotonic clock, as every short wait of the hub is: the wall
  // clock can be set forward at any moment (a time sync), and that must not take them from the bot.
  // That clock also stands still while the host is suspended, so a short wait that was running
  // when the host went to sleep runs on by the sleep after it wakes. Accepted: these waits last
  // seconds and end by themselves, and the hub's host is one that stays on.
  private async waitForAck(interactionId: string, trace: { channel: string; kind: string; command?: string }, by?: string): Promise<InteractionAnswer> {
    const started = performance.now()
    traceInteraction('dispatched', interactionId, trace)
    const deadline = started + INTERACTION_WAIT_MS
    while (performance.now() < deadline) {
      const answer = await this.answered(interactionId, trace.channel, by)
      if (answer) {
        traceInteraction('acknowledged', interactionId, { ...trace, responseType: answer.type, elapsedMs: Math.round(performance.now() - started) })
        return answer
      }
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    traceInteraction('no-ack', interactionId, { ...trace, elapsedMs: Math.round(performance.now() - started) })
    return { interactionId, acknowledged: false, type: null, data: null }
  }

  // The bot's acknowledgement of an interaction, or null while it has none.
  private async answered(interactionId: string, channel: string, by?: string): Promise<InteractionAnswer | null> {
    const row = await this.prisma.interactionResponse.findUnique({ where: { interactionId } })
    if (!row?.acknowledged) return null
    const data = row.data ? (JSON.parse(row.data) as unknown) : null
    const modal = row.type === 9 ? (data as { custom_id?: unknown } | null)?.custom_id : undefined
    if (by && typeof modal === 'string') await this.hub.store.modalOpened(by, channel, modal)
    return { interactionId, acknowledged: true, type: row.type, data }
  }

  // A Workspace page's action, clicked to the item's machine; the answer says whether its agent took it.
  async workspaceAction(v: Viewer, threadId: string, item: string, body: Body, mail = false) {
    const channel = await this.channel(v, threadId, P.READ_MESSAGE_HISTORY)
    if (!this.hub.agentChats.has(channel) || !(await this.hub.access.can(v.userId, threadId, this.hub.agentChats.right(threadId)))) throw new HttpError(403, 'You cannot send messages here')
    const click = await this.hub.workspace.action(threadId, item, v.userId, body, mail)
    let started: { id: string }
    try {
      started = await this.hub.twin.simulateButtonClick({ channelId: threadId, userId: v.userId, messageId: click.messageId, customId: click.customId })
    } catch (error) {
      click.forget()
      await click.back?.()
      throw error
    }
    try {
      const ack = await this.waitForAck(started.id, { channel: threadId, kind: 'workspace' }, v.userId)
      if (!ack.acknowledged && (await this.hub.twin.expireInteraction(started.id))) {
        // Not taken in time: it cannot be acted on later.
        click.forget()
        await click.back?.()
        return { custom_id: click.customId, result: 'unanswered' }
      }
      const sent = await click.taken()
      return { custom_id: click.customId, result: 'done', ...(sent && { sent }) }
    } catch (error) {
      click.forget()
      await this.hub.twin.expireInteraction(started.id).catch(() => {})
      await click.back?.()
      throw error
    }
  }

  /** Stops the run in a thread for the owner, as /abort of his would (full-access.ts). */
  async stopRun(threadId: string) {
    const answer = await this.command(this.hub.byHand, { channelId: threadId, name: 'abort', options: [] })
    if (!answer.acknowledged) throw new HttpError(504, `The run in ${threadId} did not stop`)
  }

  /** Takes a waiting message out of a thread's list for the owner. False: it waits no more, so it may have begun. */
  async unqueue(threadId: string, item: string): Promise<boolean> {
    for (let tries = 1; ; tries++) {
      try {
        const { result } = await this.queueAction(this.hub.byHand, threadId, { action: 'remove', item })
        if (result === 'unanswered') throw new HttpError(504, `The list of ${threadId} was not answered for`)
        return result === 'done'
      } catch (error) {
        if (!(error instanceof QueueRefused)) throw error
        if (error.reason === 'gone') return false
        // The list is told again after each one taken from it, also while the next is asked for.
        if (tries === 5) throw error
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
  }

  async queueAction(v: Viewer, threadId: string, body: Body, revision?: string) {
    const channel = await this.channel(v, threadId, P.READ_MESSAGE_HISTORY)
    if (!this.hub.agentChats.has(channel) || !(await this.hub.access.can(v.userId, threadId, this.hub.agentChats.right(threadId)))) throw new HttpError(403, 'You cannot send messages here')
    const click = await this.hub.queues.click(threadId, body, revision)
    if (click.result !== undefined) return { custom_id: click.customId, result: click.result }
    let started: { id: string }
    try {
      click.arm()
      started = await this.hub.twin.simulateButtonClick({ channelId: threadId, userId: v.userId, messageId: click.messageId, customId: click.customId, beforeDispatch: click.beforeDispatch })
    } catch (error) {
      click.done()
      throw error
    } finally {
      click.disarm()
    }
    try {
      const ack = await this.waitForAck(started.id, { channel: threadId, kind: 'queue' }, v.userId)
      // Not acknowledged in time: expired, so the bot cannot act on it later.
      const expired = !ack.acknowledged && await this.hub.twin.expireInteraction(started.id)
      // Its answer, also when it came just as the wait ended.
      const result = expired ? 'unanswered' : queueAnswer(ack.acknowledged ? ack.data : JSON.parse((await this.prisma.interactionResponse.findUnique({ where: { interactionId: started.id } }))?.data ?? 'null'))
      if (click.beforeDispatch) await this.hub.queues.answerEdit(started.id, result)
      return { custom_id: click.customId, result }
    } catch (error) {
      await this.hub.twin.expireInteraction(started.id).catch(() => {})
      throw error
    } finally {
      click.done()
    }
  }

  // With the app's attempt id a press or a form reaches the bot once, as a command does below: asked for
  // again it is given the same interaction, also when the bot has since taken the buttons off the message.
  async interaction(v: Viewer, body: Body) {
    const channelId = str(body['channelId'], 'channelId')
    if (this.hub.dms.get(channelId)) throw new HttpError(400, 'Agents do not take direct messages')
    const customId = str(body['customId'], 'customId')
    // Before rights are checked, and before the attempt is taken: a hub that stops while it waits has not begun it.
    await this.hub.botBack(channelId)
    const { guildId } = await this.channel(v, channelId)
    const attempt = attemptOf(body['attempt'])
    const trace = { channel: channelId, kind: String(body['type']) }
    const place = `${v.userId}:${channelId}:${typeof body['messageId'] === 'string' ? body['messageId'] : customId}`
    const start = async () => {
      const before = this.untaken.get(place)
      if (before) await this.hub.twin.expireInteraction(before)
      return this.startInteraction(v, guildId, channelId, customId, body)
    }
    const told = (answer: InteractionAnswer) => {
      this.untaken.delete(place)
      if (!answer.acknowledged) this.untaken.set(place, answer.interactionId)
      if (this.untaken.size > 500) this.untaken.delete(this.untaken.keys().next().value!)
      return answer
    }
    if (attempt === null) return told(await this.waitForAck((await start()).id, trace, v.userId))
    const asked = sha256(JSON.stringify([channelId, customId, body['type'], body['messageId'], body['values'], body['components']]))
    return told(await this.hub.attempts.interaction(v.userId, attempt, asked, 'action', start, this.answerOf(v, trace)))
  }

  // The last press of each person on a message that its bot did not take in time. He was told so: once he answers anew, what he
  // pressed before no longer counts, however late the bot comes to it.
  private readonly untaken = new Map<string, string>()

  private async startInteraction(v: Viewer, guildId: string | null, channelId: string, customId: string, body: Body): Promise<{ id: string; delivered: number }> {
    const messageId = typeof body['messageId'] === 'string' ? body['messageId'] : undefined
    const privateSource = messageId && this.hub.twin.privateReplies?.forUser(v.userId, channelId, messageId)
    const source = privateSource || !messageId ? null : await this.messageIn(v, channelId, messageId)
    const components = privateSource ? privateSource.components ?? [] : source ? JSON.parse(source.components) as unknown[] : []
    // Like Discord: a button or menu can only be used if it is on that message, and not disabled
    // there (Discord's client never sends a press on a disabled control; a page that has not caught
    // up with the message would).
    if (body['type'] === 'button' || body['type'] === 'select') {
      const control = findComponent(components, customId)
      if (!control) throw new NoSuchComponent(400, 'No such component on this message')
      if (control['disabled'] === true) throw new NoSuchComponent(400, 'This component is disabled')
      // A press that had to wait says what he saw: a bot may since have given that id another meaning.
      if (body['seen'] !== undefined && !isDeepStrictEqual(control, body['seen'])) throw new NoSuchComponent(409, 'Your answer was not sent. The message changed first.')
    }
    const base = { channelId, userId: v.userId, customId }
    let started: { id: string; delivered: number }
    switch (body['type']) {
      case 'button': {
        // The bot's answer takes the buttons off the message: which colour he pressed is kept with it, for every device (web/src/chosen.ts).
        // Only a colour: where it cannot be written, the press goes to the bot all the same.
        const style = findComponent(components, customId)?.['style']
        if (source && typeof style === 'number') await this.prisma.$executeRaw`UPDATE "Message" SET "extra" = json_set(COALESCE("extra", '{}'), '$.clicked_style', ${style}) WHERE "id" = ${source.id}`.catch(() => {})
        started = await this.hub.twin.simulateButtonClick({ ...base, messageId: str(messageId, 'messageId') })
        break
      }
      case 'select': {
        let values = Array.isArray(body['values']) ? body['values'].filter((value): value is string => typeof value === 'string').slice(0, 25) : []
        const componentType = findComponent(components, customId)?.['type']
        const entity = componentType === 5 || componentType === 6 || componentType === 7 || componentType === 8 ? componentType : undefined
        // A user, role or channel menu can only pick what the person may name in this server.
        if (entity) {
          const allowed = await this.pickable(v, guildId, entity, values)
          values = values.filter((id) => allowed.has(id))
        }
        started = await this.hub.twin.simulateSelectMenu({ ...base, messageId: str(messageId, 'messageId'), values, ...(entity && { componentType: entity }) })
        break
      }
      case 'modal': {
        // Only a modal the bot opened for this person here: a form nobody was shown is not delivered.
        if (!(await this.hub.store.modalIsOpen(v.userId, channelId, customId))) throw new HttpError(400, 'This form is no longer open')
        // The answers come as `components`, at most 40 of them (modalComponents).
        const components = await this.modalComponents(v, guildId, body['components'])
        started = await this.hub.twin.simulateModalSubmit({ ...base, messageId, components })
        break
      }
      default:
        throw new HttpError(400, 'type must be button, select or modal')
    }
    return started
  }

  // What a person may hand a bot by id in a server: its members (people and bots), its roles,
  // and its channels they can see. Nothing of another server is resolved for a bot, whoever asks.
  // `kind` is the component type: 5 users, 6 roles, 7 users and roles, 8 channels.
  private async pickable(v: Viewer, guildId: string | null, kind: 5 | 6 | 7 | 8, ids: string[]): Promise<Set<string>> {
    const allowed = new Set<string>()
    const wanted = [...new Set(ids.filter((id) => /^\d{1,20}$/.test(id)))]
    if (!guildId || !wanted.length) return allowed
    if (kind === 8) {
      const visible = await this.hub.access.visibleChannels(v.userId)
      for (const c of await this.prisma.channel.findMany({ where: { id: { in: wanted }, guildId }, select: { id: true } })) if (visible.has(c.id)) allowed.add(c.id)
      return allowed
    }
    if (kind !== 6) for (const m of await this.prisma.guildMember.findMany({ where: { guildId, userId: { in: wanted } }, select: { userId: true } })) allowed.add(m.userId)
    if (kind !== 5) for (const r of await this.prisma.role.findMany({ where: { guildId, id: { in: wanted } }, select: { id: true } })) allowed.add(r.id)
    return allowed
  }

  // A modal's answers in its order, as the client sends them: [{type, customId, id?, parentId?, row?, value | values | attachmentIds}].
  private async modalComponents(v: Viewer, guildId: string | null, raw: unknown) {
    const strings = (value: unknown) => (Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string').slice(0, 25).map((id) => id.slice(0, 100)) : [])
    const int = (value: unknown) => (Number.isInteger(value) ? (value as number) : undefined)
    const out: DigitalDiscordModalComponent[] = []
    for (const item of Array.isArray(raw) ? raw.slice(0, 40) : []) {
      if (!item || typeof item !== 'object') continue
      const type = item.type
      if (type === 10) {
        out.push({ type, id: int(item.id) })
        continue
      }
      if (typeof item.customId !== 'string') continue
      const base = { customId: item.customId.slice(0, 100), id: int(item.id), parentId: int(item.parentId), row: item.row === true }
      if (type === 4) out.push({ ...base, type, value: typeof item.value === 'string' ? item.value : '' })
      else if (type === 19) out.push({ ...base, type, attachments: await this.attachmentsFor(v, item.attachmentIds) })
      else if (type === 3 || type === 22) out.push({ ...base, type, values: strings(item.values) })
      // A user, role or channel menu can only pick what the person may name in this server.
      else if (type === 5 || type === 6 || type === 7 || type === 8) {
        const allowed = await this.pickable(v, guildId, type, strings(item.values))
        out.push({ ...base, type, values: strings(item.values).filter((id) => allowed.has(id)) })
      } else if (type === 21) out.push({ ...base, type, value: typeof item.value === 'string' ? item.value.slice(0, 100) : null })
      else if (type === 23) out.push({ ...base, type, value: item.value === true })
    }
    return out
  }

  // Discord hides a command from members without its default_member_permissions; so does the hub.
  private async checkCommand(v: Viewer, channelId: string, name: string) {
    // Agents do not take DMs: no command or interaction there reaches a bot.
    if (this.hub.dms.get(channelId)) throw new HttpError(400, 'Agents do not take direct messages')
    const channel = await this.channel(v, channelId, P.USE_APPLICATION_COMMANDS)
    const commands = await this.hub.twin.getRegisteredCommands({ guildId: channel.guildId })
    const command = commands.find((c) => c.name === name)
    const required = command?.default_member_permissions
    if (required === undefined || required === null) return channel.guildId!
    // "0" means administrators only.
    const allowed = BigInt(required) === 0n ? await this.hub.access.canGuild(v.userId, channel.guildId!, P.ADMINISTRATOR) : await this.hub.access.can(v.userId, channelId, BigInt(required))
    if (!allowed) throw new HttpError(403, 'You do not have permission to use this command')
    return channel.guildId!
  }

  // With the app's attempt id a command runs once for this person: the same attempt again (a lost
  // answer, a reload, a restart of the hub) is given the interaction it started, the same attempt
  // twice at once is one run, and another command under it is refused (attempts.ts). Rights are checked
  // on every request, so someone who lost the channel or the command is refused as for any command.
  async command(v: Viewer, body: Body): Promise<InteractionAnswer> {
    const channelId = str(body['channelId'], 'channelId')
    const name = str(body['name'], 'name')
    const attempt = attemptOf(body['attempt'])
    await this.hub.botBack(channelId)
    const guildId = await this.checkCommand(v, channelId, name)
    const asked = commandOptions(body['options'])
    const options = await this.visibleOptions(v, guildId, asked)
    // Attachment options carry the id of a file this device uploaded.
    const fileIds = (list: CommandOption[]): string[] => list.flatMap((o) => [...(o.type === 11 && typeof o.value === 'string' ? [o.value] : []), ...fileIds(o.options ?? [])])
    const attachments = await this.attachmentsFor(v, fileIds(options))
    const trace = { channel: channelId, kind: 'command', command: /^[\w-]{1,32}$/.test(name) ? name : '(command)' }
    const start = () => this.hub.twin.simulateSlashCommand({ channelId, userId: v.userId, name, options, attachments })
    if (attempt === null) return this.waitForAck((await start()).id, trace, v.userId)
    const fingerprint = await this.commandFingerprint(channelId, name, asked, attachments)
    return this.hub.attempts.interaction(v.userId, attempt, fingerprint, 'command', start, this.answerOf(v, trace))
  }

  // The bot's answer to an interaction of an attempt: waited for when it was just handed over, else as it is now.
  private answerOf(v: Viewer, trace: { channel: string; kind: string; command?: string }) {
    return async (id: string, before: boolean) => before
      ? (await this.answered(id, trace.channel, v.userId)) ?? { interactionId: id, acknowledged: false, type: null, data: null }
      : this.waitForAck(id, trace, v.userId)
  }

  // What a command asks, to tell the same attempt from another: a file by its name, type and bytes,
  // as the app uploads its kept copy again (a new id) when it runs a reviewed attempt.
  private async commandFingerprint(channelId: string, name: string, options: CommandOption[], attachments: APIAttachment[]) {
    const files = new Map<string, string>()
    for (const a of attachments) files.set(a.id, `${a.filename}:${a.content_type ?? ''}:${await this.hub.attachments.digest(a)}`)
    const same = (list: CommandOption[]): CommandOption[] => list.map((o) => ({
      ...o,
      ...(o.type === 11 && typeof o.value === 'string' && { value: files.get(o.value) ?? o.value }),
      ...(o.options && { options: same(o.options) }),
    }))
    return sha256(JSON.stringify([channelId, name, same(options)]))
  }

  // A channel option can only name a channel of this server that the person can see, as a
  // channel menu; a user, role or mentionable option only a member or role of the channel's guild.
  private async visibleOptions(v: Viewer, guildId: string, options: CommandOption[]) {
    const keep = async (list: CommandOption[]): Promise<CommandOption[]> => {
      const out: CommandOption[] = []
      for (const o of list) {
        if (o.type === 6 || o.type === 8 || o.type === 9) {
          const id = String(o.value)
          const member = o.type !== 8 && (await this.prisma.guildMember.findUnique({ where: { guildId_userId: { guildId, userId: id } } }))
          if (!member && (o.type === 6 || !(await this.prisma.role.findFirst({ where: { id, guildId } })))) throw new HttpError(400, 'Unknown user or role')
        }
        if (o.type === 7 && (typeof o.value !== 'string' || !(await this.pickable(v, guildId, 8, [o.value])).has(o.value))) continue
        out.push(o.options ? { ...o, options: await keep(o.options) } : o)
      }
      return out
    }
    return keep(options)
  }

  async autocomplete(v: Viewer, body: Body) {
    const channelId = str(body['channelId'], 'channelId')
    const name = str(body['name'], 'name')
    const guildId = await this.checkCommand(v, channelId, name)
    const options = commandOptions(body['options'])
    let unanswered = false as boolean
    const choices = await this.hub.twin
      .simulateAutocomplete({ channelId, userId: v.userId, name: str(body['name'], 'name'), options: await this.visibleOptions(v, guildId, options), focused: str(body['focused'], 'focused'), timeout: INTERACTION_WAIT_MS })
      .catch(() => { unanswered = true; return [] })
    // A bot can answer after access to its thread or command was withdrawn.
    if (choices.length && (await this.checkCommand(v, channelId, name)) !== guildId) return { choices: [] }
    await this.hub.modelCatalogues.record(v.userId, channelId, name, str(body['focused'], 'focused'), options, choices as never).catch(() => {})
    return { choices, ...(unanswered && { unanswered }) }
  }
}

function findComponent(components: unknown[], customId: string): Record<string, unknown> | undefined {
  for (const c of components) {
    if (!c || typeof c !== 'object') continue
    const o = c as Record<string, unknown>
    if (o['custom_id'] === customId) return o
    for (const child of [o['components'], o['accessory'] ? [o['accessory']] : undefined, o['component'] ? [o['component']] : undefined]) {
      const found = Array.isArray(child) ? findComponent(child, customId) : undefined
      if (found) return found
    }
  }
  return undefined
}

type CommandOption = { name: string; type: number; value?: string | number | boolean; options?: CommandOption[] }
// Discord's limits: 25 options at a level, and three levels (subcommand group, subcommand, its options).
function commandOptions(value: unknown, level = 1): CommandOption[] {
  if (!Array.isArray(value)) return []
  if (value.length > 25 || level > 3) throw new HttpError(400, 'Too many command options')
  return value.flatMap((option) => {
    if (!option || typeof option !== 'object' || typeof option.name !== 'string' || typeof option.type !== 'number') return []
    const v = option.value
    return [{ name: option.name, type: option.type, ...((typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') && { value: v }), ...(Array.isArray(option.options) && { options: commandOptions(option.options, level + 1) }) }]
  })
}

// Sending in a locked thread without Manage Threads (Discord answers 50083 there); the app reads the reason.
class ThreadLocked extends HttpError {
  readonly reason = 'thread_locked'
  constructor() {
    super(403, 'This thread has been locked. Only moderators can send messages.')
  }
}
