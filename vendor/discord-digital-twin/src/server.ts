// Combined HTTP (Spiceflow) + WebSocket (ws) server on a single port.
// The Spiceflow app handles REST API routes at /api/v10/*.
// The ws WebSocketServer handles Gateway connections at /gateway.
// All routes are defined inline since each is small.

import crypto from 'node:crypto'
import http from 'node:http'
import { AsyncLocalStorage } from 'node:async_hooks'
import { Spiceflow } from 'spiceflow'
import {
  ApplicationFlags,
  ApplicationWebhookEventStatus,
  ApplicationCommandType,
  ChannelType,
  GatewayDispatchEvents,
  InteractionResponseType,
  MessageFlags,
  MessageType,
} from 'discord-api-types/v10'
import type {
  APIAttachment,
  APIUser,
  APIApplication,
  APIApplicationCommand,
  APIChannel,
  APIGuild,
  APIGuildMember,
  APIMessage,
  APIRole,
  APIThreadList,
  RESTGetAPIGatewayBotResult,
  RESTPutAPIApplicationCommandsJSONBody,
  RESTPutAPIApplicationCommandsResult,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
  RESTPostAPIApplicationCommandsJSONBody,
  RESTPostAPIChannelMessageJSONBody,
  RESTPatchAPIChannelMessageJSONBody,
  RESTPatchAPIChannelJSONBody,
  RESTPatchAPIGuildChannelPositionsJSONBody,
  RESTPostAPIChannelThreadsJSONBody,
  RESTPostAPIGuildForumThreadsJSONBody,
  RESTPostAPIChannelMessagesThreadsJSONBody,
  RESTPostAPIGuildChannelJSONBody,
  RESTPatchAPIGuildRoleJSONBody,
  RESTPostAPIGuildRoleJSONBody,
  APIInteractionResponseCallbackData,
  RESTPostAPIInteractionCallbackJSONBody,
} from 'discord-api-types/v10'
import { DiscordGateway } from './gateway.js'
import { deleteChannel } from './gone-channels.js'
import { settled } from './log-sync.js'
import { writeRefused } from './may-write.js'
import type { DigitalDiscord } from './index.js'
import type { GatewayAuthorize, GatewayOfflineClients, GatewayState, UpgradeFallback } from './gateway.js'
import type { DiscordVoiceServer } from './voice.js'
import type { ApplicationCommand as ApplicationCommandRow, PrismaClient } from './generated/client.js'
import type { MessageNews } from './message-news.js'
import { sendKey, SentBefore, type SendOnce } from './send-once.js'
import {
  userToAPI,
  messageToAPI,
  attachmentsToAPI,
  friendWrote,
  NOT_A_FRIENDS,
  type StoredInteraction,
  channelToAPI,
  threadMemberToAPI,
  guildToAPI,
  roleToAPI,
  memberToAPI,
} from './serializers.js'
import { generateSnowflake, snowflakeDate, timeOf } from './snowflake.js'
import { setRolePositions } from './role-order.js'
import { FORUM_TYPES, parseTags, readAppliedTags, readAvailableTags, type ForumTag } from './forum-tags.js'
import { PrivateReplies, type PrivateEvent } from './private-replies.js'

function commandFromRow(row: ApplicationCommandRow): APIApplicationCommand {
  return {
    id: row.id,
    application_id: row.applicationId,
    guild_id: row.guildId ?? undefined,
    name: row.name,
    description: row.description,
    type: row.type as ApplicationCommandType,
    options: JSON.parse(row.options),
    default_member_permissions: row.defaultMemberPermissions ?? null,
    dm_permission: row.dmPermission,
    nsfw: row.nsfw,
    version: row.version,
  }
}

const writes = (request: { method?: string }) => request.method !== 'GET' && request.method !== 'HEAD'

const commandRow = (applicationId: string, guildId: string | null, body: RESTPostAPIApplicationCommandsJSONBody, id = generateSnowflake()) => ({
  id,
  applicationId,
  guildId,
  name: body.name,
  description: 'description' in body ? (body.description ?? '') : '',
  type: body.type ?? ApplicationCommandType.ChatInput,
  options: JSON.stringify('options' in body ? (body.options ?? []) : []),
  defaultMemberPermissions: body.default_member_permissions ?? null,
  dmPermission: body.dm_permission ?? true,
  nsfw: body.nsfw ?? false,
  version: generateSnowflake(),
})

async function createGuildCommand(
  prisma: PrismaClient,
  { applicationId, guildId, body }: { applicationId: string; guildId: string; body: RESTPostAPIApplicationCommandsJSONBody },
): Promise<APIApplicationCommand> {
  return commandFromRow(await prisma.applicationCommand.create({ data: commandRow(applicationId, guildId, body) }))
}

// A bot sends its whole list at each start. A command it had before keeps its id, as at Discord: whoever holds that
// id still means it. The old list goes and the new one comes at once, so nobody reads half of one.
async function overwriteCommands(prisma: PrismaClient, applicationId: string, guildId: string | null, list: RESTPutAPIApplicationCommandsJSONBody): Promise<APIApplicationCommand[]> {
  const where = { applicationId, guildId }
  const had = await prisma.applicationCommand.findMany({ where, select: { id: true, name: true, type: true } })
  const rows = list.map((body) => {
    const at = had.findIndex((c) => c.name === body.name && c.type === (body.type ?? ApplicationCommandType.ChatInput))
    return commandRow(applicationId, guildId, body, at < 0 ? undefined : had.splice(at, 1)[0]!.id)
  })
  await prisma.$transaction([
    prisma.applicationCommand.deleteMany({ where }),
    ...rows.map((data) => prisma.applicationCommand.create({ data })),
  ])
  return rows.map(commandFromRow)
}

async function findGuildCommand(
  prisma: PrismaClient,
  { applicationId, guildId, commandId }: { applicationId: string; guildId: string; commandId: string },
): Promise<ApplicationCommandRow> {
  const row = await prisma.applicationCommand.findFirst({ where: { id: commandId, applicationId, guildId } })
  if (row) return row
  throw new Response(JSON.stringify({ code: 10063, message: 'Unknown application command', errors: {} }), {
    status: 404,
    headers: { 'Content-Type': 'application/json' },
  })
}

// discord.js (via undici) URL-encodes @original to %40original.
// Decode so route handlers can check for the canonical form.
function resolveWebhookMessageId(raw: string): string {
  const decoded = decodeURIComponent(raw)
  return decoded
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  return String(error)
}

function getErrorStack(error: unknown): string | undefined {
  if (error instanceof Error) {
    return error.stack
  }
  return undefined
}

// Generous fake rate limit headers so discord.js never self-throttles
const RATE_LIMIT_HEADERS: Record<string, string> = {
  'X-RateLimit-Limit': '50',
  'X-RateLimit-Remaining': '49',
  'X-RateLimit-Reset-After': '60.0',
  'X-RateLimit-Bucket': 'fake-bucket',
}

const THREAD_CHANNEL_TYPES: ChannelType[] = [
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
  ChannelType.AnnouncementThread,
]

function isThreadChannelType(channelType: number): boolean {
  return THREAD_CHANNEL_TYPES.includes(channelType as ChannelType)
}

type GuildChannelCreateBody = RESTPostAPIGuildChannelJSONBody & {
  topic?: string
  position?: number
  rate_limit_per_user?: number
}

// Stores an uploaded file and returns the URL messages should carry. Default: a data: URI.
// It may also give the image's size, which Discord sends as width and height.
// `to` names the registered client and the channel of a channel post or edit, so a store can
// refuse a file by where it goes before doing any work on its bytes.
export type AttachmentStore = (file: { id: string; filename: string; contentType: string; data: Buffer; to?: Pick<ChannelMessageWrite, 'clientKey' | 'authorId' | 'channelId'> }) => Promise<string | { url: string; size?: number; width?: number | null; height?: number | null }>

export type ChannelMessageWrite = {
  clientKey: string; authorId: string; channelId: string; messageId: string; edit: boolean
  // A new message's embeds, as JSON.
  embeds?: string
  uploaded: APIAttachment[]; previous: APIAttachment[]; attachments: APIAttachment[]
}

// Serves HTTP paths outside /api (a hub's own routes) and WebSocket upgrades outside /gateway.
export interface HttpExtension {
  privateReply?: PrivateEvent
  // A local application may consume uploads on authenticated channel posts. The client
  // key is the registered lookup key; no credential or client-supplied author is passed.
  channelMessage?: (input: ChannelMessageWrite, write: () => Promise<APIMessage>) => Promise<APIMessage>
  // A registered client started this thread: told before anybody hears of it, when it has no message of that client yet.
  threadStarted?: (input: { clientKey: string; threadId: string }) => Promise<void>
  // Who speaks in a new message of a bot, when the author alone does not say it (several programs share one bot): kept with
  // the message and given as `author.writer`. Never taken from the request's body.
  messageWriter?: (input: { clientKey: string; authorId: string; channelId: string; content: string; embeds: string }) => Promise<object | null>
  channelMessageDelete?: (input: Pick<ChannelMessageWrite, 'clientKey' | 'authorId' | 'channelId' | 'messageId'>, remove: () => Promise<Response>) => Promise<Response>
  // A local application's own bot routes under /api, asked after the client's credentials and
  // route scope pass and before the twin's routes. null hands the request on to the twin. The
  // body is read only when asked for, up to `limit` bytes (413 past it).
  apiRoute?: (input: { clientKey: string; authorId: string; method: string; pathname: string; body: (limit: number) => Promise<Buffer> }) => Promise<Response | null>
  // The gateway clients (by client key) a click on this message is delivered to. null: every
  // client in the guild, as before. An interaction's token is a credential for the clicked
  // message, so a local application can keep it to the client that owns that message.
  interactionAudience?: (input: { channelId: string; messageId: string; customId?: string }) => Promise<ReadonlySet<string> | null>
  // A channel or thread is about to be deleted, with all that is in it. The local application may refuse by throwing.
  beforeChannelDelete?: (channelId: string) => Promise<void>
  // A bot deleted it through the API (not a copy of a deletion on Discord).
  channelDeletedHere?: (channelId: string, guildId: string) => Promise<void>
  handle(req: http.IncomingMessage, res: http.ServerResponse): void
  /** Addresses under /api/ that are none of Discord's, and the extension's too. */
  alsoOwns?: ReadonlySet<string>
  upgrade?: UpgradeFallback
  // Checked before anything else, for every request and upgrade (/api and
  // /gateway included): false answers 421 or drops the socket. For example a
  // Host allowlist against DNS rebinding.
  accept?: (req: http.IncomingMessage) => boolean
  // The gateway URL to give a client that reached us under this Host (in
  // /gateway/bot and READY's resume_gateway_url), when it differs by listener.
  gatewayUrl?: (host: string | undefined) => string | undefined
  // What a bot that came by this host has to read otherwise than it is kept: addresses it cannot reach. Null: nothing.
  reworded?: (host: string | undefined) => ((json: string) => string) | null
}

// A message body as it arrived: its JSON, and its files not stored yet.
type MessageDraft = { body: RESTPostAPIChannelMessageJSONBody; form: FormData | null }
async function readMessageDraft(request: Request): Promise<MessageDraft> {
  if (!request.headers.get('content-type')?.startsWith('multipart/form-data')) return { body: await request.json() as RESTPostAPIChannelMessageJSONBody, form: null }
  const form = await request.formData()
  const payload = form.get('payload_json')
  return { body: typeof payload === 'string' ? JSON.parse(payload) as RESTPostAPIChannelMessageJSONBody : {}, form }
}

async function readMessageBody(request: Request, storeAttachment?: AttachmentStore, to?: Pick<ChannelMessageWrite, 'clientKey' | 'authorId' | 'channelId'> | null): Promise<RESTPostAPIChannelMessageJSONBody & { uploadedAttachments: APIAttachment[] }> {
  return storeMessageFiles(await readMessageDraft(request), storeAttachment, to)
}

// A file of a message is a field named files[n]; anything else in the form is not kept.
const isMessageFile = (key: string, value: File | string): value is File => /^files\[\d+\]$/.test(key) && typeof value !== 'string'

async function storeMessageFiles({ body, form }: MessageDraft, storeAttachment?: AttachmentStore, to?: Pick<ChannelMessageWrite, 'clientKey' | 'authorId' | 'channelId'> | null): Promise<RESTPostAPIChannelMessageJSONBody & { uploadedAttachments: APIAttachment[] }> {
  if (!form) return { ...body, uploadedAttachments: [] }
  const uploadedAttachments: APIAttachment[] = []
  for (const [key, file] of form.entries()) {
    if (!isMessageFile(key, file)) continue
    const id = generateSnowflake()
    const data = Buffer.from(await file.arrayBuffer())
    const contentType = file.type || 'application/octet-stream'
    const stored = storeAttachment ? await storeAttachment({ id, filename: file.name, contentType, data, ...(to && { to }) }) : `data:${contentType};base64,${data.toString('base64')}`
    // What the sender says of files[n] stands in the message, under the same n. Discord keeps 1024 characters of a description.
    const said = body.attachments?.find((a) => String(a.id) === key.slice(6, -1))?.description
    const description = typeof said === 'string' ? said.slice(0, 1024) : ''
    const { url: uri, width, height, size } = typeof stored === 'string' ? { url: stored, width: null, height: null, size: file.size } : stored
    uploadedAttachments.push({ id, filename: file.name, size: size ?? file.size, content_type: file.type, url: uri, proxy_url: uri, ...(width != null && height != null && { width, height }), ...(description && { description }) })
  }
  // Like Discord, components get the uploaded URL in place of each attachment://<filename>.
  // Discord also returns `attachments: []` for Components V2 messages; the twin keeps them for text().
  const components = body.components && resolveAttachmentUrls(body.components, uploadedAttachments)
  return { ...body, ...(components && { components }), uploadedAttachments }
}

function resolveAttachmentUrls<T>(value: T, attachments: readonly APIAttachment[]): T {
  if (typeof value === 'string' && value.startsWith('attachment://')) {
    const attachment = attachments.find((candidate) => `attachment://${candidate.filename}` === value)
    return (attachment?.url ?? value) as T
  }
  if (Array.isArray(value)) return value.map((item) => resolveAttachmentUrls(item, attachments)) as T
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveAttachmentUrls(item, attachments)])) as T
  return value
}

// How long a server keeps a connection with nothing on it, for its caller's next request. Node's
// own 5 s is shorter than the pause between two requests of a client in use, and shorter than a
// client keeps a connection itself (undici, which discord.js and fetch use, keeps one a little
// less long than the server's Keep-Alive header says), so those requests each opened a new
// connection. 65 s also carries a client that reports once a minute. A stop does not wait for
// these connections: quiesceServer closes the ones with nothing in flight.
export const KEEP_ALIVE_MS = 65_000

// The requests a server is answering right now, so a stop can wait for exactly those. A server's
// own 'close' cannot say it: it also waits for every upgraded socket, which a stop closes later.
// `uploads`: the requests whose body is still arriving. `uploadsDone`: resolves when none is and
// each that was has its answer, or after ms, with how many are then still in flight.
export type RequestsInFlight = { readonly active: number; readonly uploads: number; idle(ms: number): Promise<void>; uploadsDone(ms: number, stallMs?: number): Promise<number> }
// Whether all of a request's body is here (at once for a request without one). HTTP/1.1 says it
// when the message is parsed. An HTTP/2 request says `complete` only once someone has read it to
// its end, which a handler that just waits or sends a file never does: there the stream says
// whether its sender has finished (END_STREAM).
function bodyArrived(req: http.IncomingMessage): boolean {
  if (req.complete) return true
  const stream = (req as { stream?: { endAfterHeaders?: boolean; state?: { remoteClose?: number } } }).stream
  return !!stream && (stream.endAfterHeaders === true || stream.state?.remoteClose === 1)
}

// The requests whose sender is known: a signed-in device, a bot with its token, the admin. Only
// their bodies are uploads a restart waits for; a body from anyone else (a sign-in route reads
// its body before it knows who sends it) holds nothing. Said by what checked the sender, with the
// bytes the request has brought since: counted where they are handed to the request (push), so
// nothing is read from it, and an HTTP/2 upload is measured by itself, not by the other requests
// of its connection.
const senders = new WeakMap<http.IncomingMessage, { bytes: number }>()
export function knownSender(req: http.IncomingMessage) {
  if (senders.has(req)) return
  const brought = { bytes: 0 }
  senders.set(req, brought)
  const push = req.push
  req.push = function (this: http.IncomingMessage, chunk: unknown, encoding?: BufferEncoding) {
    if (typeof chunk === 'string' || chunk instanceof Uint8Array) brought.bytes += chunk.length
    return push.call(this, chunk, encoding)
  }
}

// An upload that sends nothing for this long is not waited for: its sender has gone.
export const UPLOAD_STALL_MS = 10_000

const outcomeOf = (data: unknown) => {
  const outcome = data && typeof data === 'object' ? (data as { outcome?: unknown }).outcome : undefined
  return typeof outcome === 'string' && /^[a-z]{1,20}$/.test(outcome) ? JSON.stringify({ outcome }) : null
}

// Node ends any request 5 minutes after it began, also a file that still arrives over a slow line. Here it ends one that
// is not whole by then only when nothing new of it came for a minute, or when nobody knows who sends it.
export const REQUEST_MS = 300_000
const REQUEST_LOOK_MS = 60_000
// Gives what to call once the request is answered or its connection gone.
function endWhenDead(req: http.IncomingMessage, afterMs: number, lookMs: number) {
  if (bodyArrived(req)) return () => undefined
  let bytes = -1, answered = false
  const look = () => {
    if (bodyArrived(req)) return
    if (answered) return void req.socket.destroy()
    const now = senders.get(req)?.bytes ?? -1
    if (now === bytes) return void req.destroy()
    bytes = now
    arm(lookMs)
  }
  let timer: NodeJS.Timeout
  const arm = (ms: number) => { timer = setTimeout(look, ms); timer.unref() }
  arm(afterMs)
  // Answered before its body was here (a refusal), an HTTP/1.1 connection still takes the rest in, however slowly it comes.
  return () => {
    if (bodyArrived(req) || 'stream' in req || req.socket.destroyed) clearTimeout(timer)
    else answered = true
  }
}

export function trackRequests(server: { on(event: 'request', listener: (req: http.IncomingMessage, res: http.ServerResponse) => void): unknown }, { requestMs = REQUEST_MS, lookMs = REQUEST_LOOK_MS } = {}): RequestsInFlight {
  let active = 0
  if ('requestTimeout' in server) server.requestTimeout = 0
  const waiting: Array<() => void> = []
  // Every request being answered. Whether its body has all arrived is asked of the request, never
  // read from it, so its handler misses nothing.
  const open = new Set<http.IncomingMessage>()
  const arriving = () => [...open].filter((req) => senders.has(req) && !bodyArrived(req))
  server.on('request', (req: http.IncomingMessage, res: http.ServerResponse) => {
    active++
    open.add(req)
    const closed = endWhenDead(req, requestMs, lookMs)
    // 'close': the answer was sent, or its connection went away.
    res.once('close', () => {
      closed()
      open.delete(req)
      if (--active === 0) for (const done of waiting.splice(0)) done()
    })
  })
  return {
    get active() {
      return active
    },
    get uploads() {
      return arriving().length
    },
    async uploadsDone(ms, stallMs = UPLOAD_STALL_MS) {
      // Both times are counted on the monotonic clock: the wall clock can be set forward at any
      // moment (a time sync), which would end the wait early and call a live upload silent.
      const deadline = performance.now() + ms
      // What this call waits for: each request of a known sender seen with its body arriving,
      // until it is answered. Its progress is the bytes it brought itself.
      const held = new Map<http.IncomingMessage, { bytes: number; at: number }>()
      for (;;) {
        const now = performance.now()
        for (const req of arriving()) if (!held.has(req)) held.set(req, { bytes: -1, at: now })
        for (const [req, seen] of held) {
          if (!open.has(req)) held.delete(req)
          else if (!bodyArrived(req)) {
            const bytes = senders.get(req)?.bytes ?? 0
            if (bytes !== seen.bytes) held.set(req, { bytes, at: now })
          }
        }
        const going = [...held].filter(([req, seen]) => bodyArrived(req) || now - seen.at < stallMs)
        if (!going.length || now >= deadline) return held.size
        await new Promise((resolve) => setTimeout(resolve, Math.min(50, deadline - now)))
      }
    },
    // Resolves when nothing is being answered, or after ms.
    idle(ms) {
      if (active === 0 || ms <= 0) return Promise.resolve()
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms)
        waiting.push(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    },
  }
}

export interface ServerComponents {
  privateReplies: PrivateReplies
  httpServer: http.Server
  requests: RequestsInFlight
  // Who triggered each recent interaction (and the command name), for interaction_metadata on its responses.
  interactions: Map<string, StoredInteraction>
  gateway: DiscordGateway
  app: { handleForNode: Spiceflow['handleForNode'] }
  typingEvents: TypingEventRecord[]
  port: number
}

// timestamp: when it came, as a wall time (what a caller compares its own Date.now() with).
// tick: the same moment on the monotonic clock, for waits (a wall clock set forward is not quiet).
export type TypingEventRecord = {
  channelId: string
  timestamp: number
  tick: number
}

// REST route scope of gateway-proxy, ported 1:1 from
// gateway-proxy/src/rest_proxy.rs resolve_route_scope(). Keep them in sync.
export type RouteScope =
  | { kind: 'guild'; guildId: string }
  | { kind: 'channel'; channelId: string }
  | { kind: 'allowed-without-guild' }
  | { kind: 'allowed-without-auth' }
  | { kind: 'denied' }

const SNOWFLAKE = /^\d+$/

export function resolveRouteScope(pathname: string): RouteScope {
  const segments = pathname.split('/').filter((segment) => segment.length > 0)
  const base = segments[0] === 'api' && segments[1] === 'v10' ? 2 : segments[0] === 'v10' ? 1 : -1
  if (base === -1 || segments.length <= base) return { kind: 'denied' }
  const route = segments.slice(base)
  const [first = '', second = '', third = '', fourth = ''] = route
  // Exact routes only: /users/@me/* reaches every guild of the shared bot.
  if (route.length === 2 && first === 'gateway' && second === 'bot') return { kind: 'allowed-without-guild' }
  if (route.length === 2 && first === 'users' && (second === '@me' || second.toLowerCase() === '%40me')) {
    return { kind: 'allowed-without-guild' }
  }
  // Like Discord, interaction and webhook routes carry their own secret (the
  // interaction token) instead of the bot token; every handler checks it.
  if ((first === 'interactions' || first === 'webhooks') && route.length >= 3) {
    return SNOWFLAKE.test(second) && third.length >= 32 ? { kind: 'allowed-without-auth' } : { kind: 'denied' }
  }
  if (first === 'guilds' && route.length >= 2) return SNOWFLAKE.test(second) ? { kind: 'guild', guildId: second } : { kind: 'denied' }
  if (first === 'channels' && route.length >= 2) return SNOWFLAKE.test(second) ? { kind: 'channel', channelId: second } : { kind: 'denied' }
  if (first === 'applications' && third === 'guilds' && route.length >= 4) {
    return SNOWFLAKE.test(fourth) ? { kind: 'guild', guildId: fourth } : { kind: 'denied' }
  }
  return { kind: 'denied' }
}

// A removed message leaves its channel's count in the same transaction, as a local removal does.
// The row's own channel: a thread's starter is kept in its parent. False when it was already gone.
export async function removeCountedMessage(prisma: PrismaClient, id: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.message.findUnique({ where: { id }, select: { channelId: true } })
    if (!row || (await tx.message.deleteMany({ where: { id } })).count !== 1) return false
    const channel = await tx.channel.findUnique({ where: { id: row.channelId }, select: { messageCount: true } })
    if (channel) await tx.channel.update({ where: { id: row.channelId }, data: { messageCount: Math.max(0, channel.messageCount - 1) } })
    return true
  })
}

// Discord puts the thread started from a message on that message (`thread`,
// and the Has Thread flag). Older twin databases have threads with their own
// ids, so the lookup goes by starter message.
export async function withThreads<T extends { id: string; flags?: number }>(prisma: PrismaClient, messages: T[]): Promise<Array<T & { thread?: APIChannel }>> {
  if (messages.length === 0) return messages
  const threads = await prisma.channel.findMany({ where: { starterMessageId: { in: messages.map((m) => m.id) } } })
  if (threads.length === 0) return messages
  const byStarter = new Map(threads.map((t) => [t.starterMessageId!, t]))
  return messages.map((message) => {
    const thread = byStarter.get(message.id)
    return thread ? { ...message, flags: (message.flags ?? 0) | MessageFlags.HasThread, thread: channelToAPI(thread) } : message
  })
}

// Interaction tokens are random and live 15 minutes, as on Discord.
export const INTERACTION_TOKEN_TTL_MS = 15 * 60_000

const unknownInteraction = () => new Response(JSON.stringify({ code: 10062, message: 'Unknown Interaction', errors: {} }), { status: 404, headers: { 'Content-Type': 'application/json' } })
const invalidForm = (field: string, message: string) => new Response(JSON.stringify({ code: 50035, message: 'Invalid Form Body', errors: { [field]: { _errors: [{ code: 'BASE_TYPE_INVALID', message }] } } }), { status: 400, headers: { 'Content-Type': 'application/json' } })

// A forum's tags, and a post's tag ids checked against its forum's tags.
async function forumTagsOf(prisma: PrismaClient, forumId: string | null) {
  const forum = forumId ? await prisma.channel.findUnique({ where: { id: forumId } }) : null
  return forum && FORUM_TYPES.has(forum.type) ? parseTags<ForumTag[]>(forum.availableTags, []) : null
}

async function appliedTags(prisma: PrismaClient, forumId: string | null, value: unknown) {
  const available = await forumTagsOf(prisma, forumId)
  if (!available) throw invalidForm('applied_tags', 'Only posts in a forum have tags')
  const ids = readAppliedTags(value, available)
  if (typeof ids === 'string') throw invalidForm('applied_tags', ids)
  return JSON.stringify(ids)
}

const unknownMessage = () => new Response(JSON.stringify({ code: 10008, message: 'Unknown Message', errors: {} }), { status: 404, headers: { 'Content-Type': 'application/json' } })

// The answer to a change: the message as it was told, unless it is gone by now.
function told(message: APIMessage | null): APIMessage {
  if (!message) throw unknownMessage()
  return message
}

function channelFlags(flags: number) {
  if (flags & MessageFlags.Ephemeral) throw new Response('Ephemeral replies must be sent as a private interaction response', { status: 400 })
  return flags
}

function sameSecret(a: string, b: string) {
  const x = crypto.createHash('sha256').update(a).digest()
  const y = crypto.createHash('sha256').update(b).digest()
  return crypto.timingSafeEqual(x, y)
}

// A deferral keeps its flags with the stored response: an ephemeral one is only ever answered in private.
function deferredPrivately(interaction: { type: number; data: string | null }) {
  return interaction.type === InteractionResponseType.DeferredChannelMessageWithSource && Boolean(((JSON.parse(interaction.data ?? '{}') as { flags?: number }).flags ?? 0) & MessageFlags.Ephemeral)
}

// The interaction behind a webhook route: the token must exist, belong to
// this application and still be live.
async function interactionByToken(prisma: PrismaClient, applicationId: string, token: string) {
  const interaction = await prisma.interactionResponse.findUnique({ where: { interactionToken: token } })
  if (!interaction || interaction.applicationId !== applicationId || Date.now() - interaction.createdAt.getTime() > INTERACTION_TOKEN_TTL_MS) throw unknownInteraction()
  return interaction
}

// A webhook route may only touch its interaction's own messages: the original
// response, or follow-ups it posted (same application, same channel, after it).
async function interactionMessage(prisma: PrismaClient, interaction: { interactionId: string; applicationId: string; channelId: string; messageId: string | null }, messageId: string) {
  const message = await prisma.message.findUnique({ where: { id: messageId } })
  if (!message) throw unknownMessage()
  const original = message.id === interaction.messageId
  const followUp = message.webhookId === interaction.applicationId && message.channelId === interaction.channelId && BigInt(message.id) > BigInt(interaction.interactionId)
  if (!original && !followUp) throw unknownMessage()
  return message
}

// Shared by the bot REST routes and simulated users.
export async function pinMessage({ prisma, gateway, news, channelId, messageId, userId, pinned, quiet = false }: { prisma: PrismaClient; gateway: DiscordGateway; news: MessageNews; channelId: string; messageId: string; userId: string; pinned: boolean; quiet?: boolean }): Promise<void> {
  const channel = await prisma.channel.findUnique({ where: { id: channelId } })
  if (!channel) throw new Response(JSON.stringify({ code: 10003, message: 'Unknown Channel', errors: {} }), { status: 404, headers: { 'Content-Type': 'application/json' } })
  const message = await prisma.message.findUnique({ where: { id: messageId } })
  if (!message || message.channelId !== channelId) throw new Response(JSON.stringify({ code: 10008, message: 'Unknown Message', errors: {} }), { status: 404, headers: { 'Content-Type': 'application/json' } })
  if (message.pinned === pinned) return
  const guildId = channel.guildId ?? undefined
  // quiet: a pin copied from elsewhere (an import) brings its own "pinned a message" line.
  const systemId = pinned && !quiet ? generateSnowflake() : null
  // The pin, its line and the count commit together: pinned without its line, asking again would find it done and never say it.
  await prisma.$transaction(async (tx) => {
    await tx.message.update({ where: { id: messageId }, data: { pinned } })
    if (!systemId) return
    await tx.message.create({
      data: { id: systemId, timestamp: timeOf(systemId), channelId: message.channelId, authorId: userId, type: MessageType.ChannelPinnedMessage, content: '', messageReference: JSON.stringify({ message_id: messageId, channel_id: message.channelId, guild_id: guildId }) },
    })
    await tx.channel.update({ where: { id: message.channelId }, data: { lastMessageId: systemId, messageCount: { increment: 1 }, totalMessageSent: { increment: 1 } } })
  })
  await news.changed(gateway, messageId)
  gateway.broadcast(GatewayDispatchEvents.ChannelPinsUpdate, { guild_id: guildId, channel_id: message.channelId, last_pin_timestamp: pinned ? new Date().toISOString() : null })
  if (systemId) await news.created(gateway, systemId)
}

// Shared by the bot REST routes and simulated users. Told only when it changed something, as Discord does: a call made
// again because its answer was lost was counted again on every screen, and took another person's reaction with it.
export async function changeReaction({ prisma, gateway, channelId, guildId, messageId, userId, emoji, on }: { prisma: PrismaClient; gateway: DiscordGateway; channelId: string; guildId: string | null | undefined; messageId: string; userId: string; emoji: string; on: boolean }): Promise<void> {
  const changed = on
    ? await prisma.reaction.create({ data: { messageId, userId, emoji } }).then(() => true, (e) => { if (e?.code === 'P2002') return false; throw e })
    : (await prisma.reaction.deleteMany({ where: { messageId, userId, emoji } })).count > 0
  if (!changed) return
  gateway.broadcast(on ? GatewayDispatchEvents.MessageReactionAdd : GatewayDispatchEvents.MessageReactionRemove, {
    user_id: userId, channel_id: channelId, message_id: messageId, guild_id: guildId ?? undefined, emoji: { id: null, name: emoji },
  })
}

// The message types a thread can start from.
export const THREAD_STARTERS: number[] = [MessageType.Default, MessageType.Reply, MessageType.ChatInputCommand]

// A thread started from a message (POST /channels/:id/messages/:id/threads), for bots and simulated users.
export async function startThreadFromMessage({ prisma, gateway, news, channel, messageId, userId, name, type = ChannelType.PublicThread, autoArchiveDuration, rateLimitPerUser, started }: { prisma: PrismaClient; gateway: DiscordGateway; news: MessageNews; channel: { id: string; guildId: string | null }; messageId: string; userId: string; name: string; type?: ChannelType; autoArchiveDuration?: number; rateLimitPerUser?: number; started?: (threadId: string) => Promise<void> }): Promise<APIChannel> {
  const message = await prisma.message.findUnique({ where: { id: messageId } })
  if (!message || message.channelId !== channel.id) throw new Response(JSON.stringify({ code: 10008, message: 'Unknown Message', errors: {} }), { status: 404, headers: { 'Content-Type': 'application/json' } })
  // Like Discord: not from a system message, nor from one still "thinking".
  if (!THREAD_STARTERS.includes(message.type) || message.flags & MessageFlags.Loading) {
    throw new Response(JSON.stringify({ code: 50021, message: 'Cannot execute action on a system message', errors: {} }), { status: 400, headers: { 'Content-Type': 'application/json' } })
  }
  // Real Discord returns 400 with code 160004 if a thread already exists for this message,
  // so tests catch two code paths creating threads on the same starter message. A thread
  // with the message's id counts too (older databases did not note the starter message).
  if (await prisma.channel.findFirst({ where: { OR: [{ id: messageId }, { starterMessageId: messageId }] } })) {
    throw new Response(JSON.stringify({ code: 160004, message: 'A thread has already been created for this message', errors: {} }), { status: 400, headers: { 'Content-Type': 'application/json' } })
  }
  // Like Discord: a thread started from a message has the message's id.
  const threadId = messageId
  await prisma.$transaction([prisma.channel.create({
    data: {
      id: threadId,
      guildId: channel.guildId,
      type,
      name,
      parentId: channel.id,
      ownerId: userId,
      autoArchiveDuration: autoArchiveDuration ?? 1440,
      archiveTimestamp: new Date(),
      rateLimitPerUser: rateLimitPerUser ?? 0,
      starterMessageId: messageId,
      memberCount: 1,
    },
  }), prisma.threadMember.create({ data: { channelId: threadId, userId } })])
  await started?.(threadId)
  const thread = await prisma.channel.findUniqueOrThrow({ where: { id: threadId } })
  // Include newly_created so discord.js ThreadCreate action emits the event
  // even when the REST response is processed before the gateway WS event
  const withCreated = { ...channelToAPI(thread), newly_created: true }
  gateway.broadcast(GatewayDispatchEvents.ThreadCreate, withCreated)
  // The starter message now carries the thread, as Discord sends it.
  await news.tell(messageId, async (now, guildId) => {
    const [starter] = await withThreads(prisma, [now])
    gateway.broadcast(GatewayDispatchEvents.MessageUpdate, { ...starter, guild_id: guildId })
  })
  return withCreated as APIChannel
}

// A user joins or leaves a thread: THREAD_MEMBERS_UPDATE as Discord sends it, with the members the thread
// now has. False when they already were (or were not) a member.
export async function setThreadMember({ prisma, gateway, channelId, userId, joined }: { prisma: PrismaClient; gateway: DiscordGateway; channelId: string; userId: string; joined: boolean }): Promise<boolean> {
  const key = { channelId_userId: { channelId, userId } }
  if (Boolean(await prisma.threadMember.findUnique({ where: key })) === joined) return false
  const { member, thread } = await prisma.$transaction(async (tx) => {
    const member = joined ? await tx.threadMember.upsert({ where: key, create: { channelId, userId }, update: {} }) : (await tx.threadMember.deleteMany({ where: { channelId, userId } }), null)
    return { member, thread: await tx.channel.update({ where: { id: channelId }, data: { memberCount: await tx.threadMember.count({ where: { channelId } }) } }) }
  })
  gateway.broadcast(GatewayDispatchEvents.ThreadMembersUpdate, {
    id: channelId,
    guild_id: thread.guildId,
    member_count: thread.memberCount,
    ...(member ? { added_members: [threadMemberToAPI(member)] } : { removed_member_ids: [userId] }),
  })
  return true
}

// What a forward (message_reference type 1) carries of the message it forwards: for a forward,
// the message that one carries.
export function messageSnapshot(source: { type: number; content: string; embeds: string; attachments: string; components: string; timestamp: Date; editedTimestamp: Date | null; flags: number; extra: string | null }) {
  const carried = (JSON.parse(source.extra ?? '{}') as { message_snapshots?: unknown[] }).message_snapshots?.[0]
  return carried ?? { message: { type: source.type, content: source.content, embeds: JSON.parse(source.embeds), attachments: attachmentsToAPI(source), components: JSON.parse(source.components), timestamp: source.timestamp.toISOString(), edited_timestamp: source.editedTimestamp?.toISOString() ?? null, flags: source.flags, mentions: [], mention_roles: [] } }
}

export function createServer({
  prisma,
  once,
  botUserId,
  authorize,
  gatewayProxy,
  loadGatewayState,
  gatewayUrlOverride,
  offlineClients,
  voice,
  extension,
  storeAttachment,
  tokenKey,
  directAudience,
  fixedRole,
  rolePermissions,
  unheard,
  clientUser,
  gatewayIdentifyTimeoutMs,
  channelPositions,
}: {
  prisma: PrismaClient
  // A guild's bulk channel move: in the guild's turn and one transaction, shared with the hub's
  // own reorders (DigitalDiscord.setChannelPositions).
  channelPositions: DigitalDiscord['setChannelPositions']
  // Where a message is written and announced (send-once.ts).
  once: SendOnce
  botUserId: string
  authorize: GatewayAuthorize
  // Enforce gateway-proxy REST rules: client tokens only reach routes of
  // their authorized guilds, fail closed otherwise.
  gatewayProxy: boolean
  loadGatewayState: () => Promise<GatewayState>
  gatewayUrlOverride?: string
  // gatewayProxy mode: registered clients, for the offline event buffer.
  offlineClients?: GatewayOfflineClients
  voice?: DiscordVoiceServer
  extension?: HttpExtension
  storeAttachment?: AttachmentStore
  tokenKey?: (token: string) => string
  directAudience?: (channelId: string) => ReadonlySet<string> | null
  fixedRole?: (name: string) => boolean
  rolePermissions?: (wanted: unknown, had: string | null) => boolean
  unheard?: (userId: string) => boolean
  // gatewayProxy mode: a client token that acts as its own bot user (null: the shared bot).
  clientUser?: (token: string) => string | null
  // How long a gateway connection may take to identify. Default: the gateway's own.
  gatewayIdentifyTimeoutMs?: number
}): ServerComponents {
  const { news } = once
  // The bot user a REST request acts as: the shared bot, or the client's own user.
  const acting = new AsyncLocalStorage<string>()
  const actor = () => acting.getStore() ?? botUserId
  // The registered client behind a REST request and the user it acts as, in gateway-proxy mode.
  const writer = (request: Request) => {
    const token = request.headers.get('authorization')?.replace(/^Bot\s+/i, '')
    return gatewayProxy && tokenKey && token ? { clientKey: tokenKey(token), authorId: actor() } : null
  }
  const channelWrite = (request: Request, input: Omit<ChannelMessageWrite, 'clientKey' | 'authorId'>, write: () => Promise<APIMessage>) => {
    const by = writer(request)
    return by && extension?.channelMessage ? extension.channelMessage({ ...input, ...by }, write) : write()
  }
  const started = async (request: Request, threadId: string) => { const by = writer(request); if (by) await extension?.threadStarted?.({ clientKey: by.clientKey, threadId }) }
  const uploadTo = (request: Request, channelId: string) => { const by = writer(request); return by && { ...by, channelId } }
  const state = { port: 0 }
  const typingEvents: TypingEventRecord[] = []

  // Route handlers close over `gateway`. It's assigned after httpServer
  // creation but before any request arrives (server hasn't started listening).
  let gateway!: DiscordGateway
  // Hub only (Discord sends people no such event): a guild's commands changed, so a client that
  // loaded the list earlier can take the new one.
  const commandsChanged = (params: { application_id: string; guild_id: string }) =>
    gateway.notifyObservers('GUILD_APPLICATION_COMMANDS_UPDATE', { guild_id: params.guild_id, application_id: params.application_id })

  // A message by id, only if it is in this channel (Discord answers Unknown
  // Message otherwise): a route's channel decides what it may reach.
  const interactions = new Map<string, StoredInteraction>()
  const privateReplies = new PrivateReplies(extension?.privateReply)
  const privateReply = async (interaction: { interactionId: string; channelId: string; applicationId: string }, body: Parameters<PrivateReplies['create']>[4]) => {
    const meta = interactions.get(interaction.interactionId)
    if (!meta) throw unknownInteraction()
    const author = await prisma.user.findUniqueOrThrow({ where: { id: actor() } })
    return privateReplies.create(meta, userToAPI(author), interaction.channelId, interaction.applicationId, body)
  }
  // An edit of an interaction's message. The first edit of a deferred reply ends its
  // "is thinking…" state, which Discord does not mark as an edit.
  const editInteractionMessage = async (messageId: string, body: RESTPatchAPIChannelMessageJSONBody) => {
    const existing = await prisma.message.findUnique({ where: { id: messageId } })
    if (!existing) throw unknownMessage()
    const loading = Boolean(existing.flags & MessageFlags.Loading)
    await prisma.message.update({
      where: { id: messageId },
      data: {
        content: body.content ?? existing.content,
        ...(loading ? {} : { editedTimestamp: new Date() }),
        ...(body.embeds ? { embeds: JSON.stringify(body.embeds) } : {}),
        ...(body.components ? { components: JSON.stringify(body.components) } : {}),
        ...(body.flags != null || loading ? { flags: channelFlags(body.flags ?? existing.flags) & ~MessageFlags.Loading } : {}),
      },
    })
    return told(await news.changed(gateway, messageId))
  }
  const interactionMeta = (id: string) => {
    const stored = interactions.get(id)
    return stored ? JSON.stringify(stored) : null
  }
  // A new channel message of an interaction: its response, or a follow-up.
  const createInteractionMessage = async (interaction: { interactionId: string; channelId: string; applicationId: string }, body: { content?: string | null; tts?: boolean | null; flags?: number | null; embeds?: unknown[] | null; components?: unknown[] | null }) => {
    // The message and its count commit together.
    const messageId = generateSnowflake()
    await prisma.$transaction(async (tx) => {
      await tx.message.create({
        data: {
          id: messageId,
          timestamp: timeOf(messageId),
          channelId: interaction.channelId,
          authorId: actor(),
          content: body.content ?? '',
          tts: body.tts ?? false,
          flags: body.flags ?? 0,
          embeds: JSON.stringify(body.embeds ?? []),
          components: JSON.stringify(body.components ?? []),
          webhookId: interaction.applicationId,
          applicationId: interaction.applicationId,
          interactionMetadata: interactionMeta(interaction.interactionId),
          type: MessageType.Default,
        },
      })
      await tx.channel.update({
        where: { id: interaction.channelId },
        data: { lastMessageId: messageId, messageCount: { increment: 1 }, totalMessageSent: { increment: 1 } },
      })
    })
    return told(await news.created(gateway, messageId))
  }

  // What Discord adds to a sent message beyond its text: the poll it opens, and
  // for a forward (message_reference type 1) a snapshot of the forwarded message.
  // A forward copies only from the same guild as the channel it is sent to,
  // never from a direct message: a client must not read, by id, a message in a
  // channel it cannot see.
  async function messageExtras(body: RESTPostAPIChannelMessageJSONBody, channelId: string, request: Request): Promise<string | null> {
    const extra: Record<string, unknown> = {}
    const by = writer(request)
    const speaks = by && (await extension?.messageWriter?.({ ...by, channelId, content: body.content ?? '', embeds: JSON.stringify(body.embeds ?? []) }))
    if (speaks) extra['writer'] = speaks
    if (body.poll) {
      const hours = body.poll.duration ?? 24
      extra['poll'] = {
        question: body.poll.question,
        answers: body.poll.answers.map((answer, index) => ({ answer_id: index + 1, poll_media: answer.poll_media })),
        expiry: new Date(Date.now() + hours * 3600_000).toISOString(),
        allow_multiselect: body.poll.allow_multiselect ?? false,
        layout_type: body.poll.layout_type ?? 1,
        results: { is_finalized: false, answer_counts: [] },
      }
    }
    const reference = body.message_reference as { type?: number; message_id?: string } | undefined
    if (reference?.type === 1 && reference.message_id) {
      const source = await prisma.message.findUnique({ where: { id: String(reference.message_id) } })
      const [from, to] = source ? await Promise.all([prisma.channel.findUnique({ where: { id: source.channelId } }), prisma.channel.findUnique({ where: { id: channelId } })]) : [null, null]
      if (source && !friendWrote(source) && from?.guildId && from.guildId === to?.guildId) extra['message_snapshots'] = [messageSnapshot(source)]
    }
    return Object.keys(extra).length ? JSON.stringify(extra) : null
  }

  async function findMessageIn(channelId: string, messageId: string) {
    const message = await prisma.message.findUnique({ where: { id: messageId } })
    return message && message.channelId === channelId && !friendWrote(message) ? message : null
  }

  async function listPins(channelId: string): Promise<APIMessage[]> {
    const channel = await prisma.channel.findUnique({ where: { id: channelId } })
    const rows = await prisma.message.findMany({ where: { channelId, pinned: true, ...NOT_A_FRIENDS }, orderBy: { id: 'desc' } })
    const out: APIMessage[] = []
    for (const row of rows) out.push(messageToAPI(row, await prisma.user.findUniqueOrThrow({ where: { id: row.authorId } }), channel?.guildId ?? undefined))
    return out
  }

  // The bot pins or unpins: CHANNEL_PINS_UPDATE, plus Discord's
  // "pinned a message" system line on pin.
  async function setPinned(channelId: string, messageId: string, pinned: boolean): Promise<Response> {
    await pinMessage({ prisma, gateway, news, channelId, messageId, userId: actor(), pinned })
    return new Response(null, { status: 204 })
  }

  const app = new Spiceflow({ basePath: '/api/v10' })
    .onError(({ error }) => {
      if (error instanceof Response) {
        return error
      }
      const refused = writeRefused()
      if (refused) return Response.json({ code: 0, message: refused }, { status: 503 })
      const message = getErrorMessage(error) || 'Internal Server Error'
      const details = getErrorStack(error) ?? message
      return Response.json(
        {
          code: 0,
          message,
          error: 'internal_server_error',
          details,
          error_description: details,
          errors: {
            _errors: [
              {
                code: 'STACK_TRACE',
                message: details,
              },
            ],
          },
        },
        { status: 500 },
      )
    })
    // An answer to a write says it is kept, so it goes out once it is on the disk (log-sync.ts).
    .use(async ({ request }, next) => {
      const response = await next()
      if (writes(request)) await settled()
      return response
    })

    // --- Gateway ---

    .route({
      method: 'GET',
      path: '/gateway/bot',
      handler({ request }): RESTGetAPIGatewayBotResult {
        return {
          url: extension?.gatewayUrl?.(request.headers.get('host') ?? undefined) ?? gatewayUrlOverride ?? `ws://127.0.0.1:${state.port}/gateway`,
          shards: 1,
          session_start_limit: {
            total: 1000,
            remaining: 999,
            reset_after: 14400000,
            max_concurrency: 1,
          },
        }
      },
    })

    // --- Users ---

    .route({
      method: 'GET',
      path: '/users/@me',
      async handler(): Promise<APIUser> {
        const user = await prisma.user.findUniqueOrThrow({
          where: { id: actor() },
        })
        return userToAPI(user)
      },
    })
    .route({
      method: 'GET',
      path: '/users/:user_id',
      async handler({ params }): Promise<APIUser> {
        const user = await prisma.user.findUnique({
          where: { id: params.user_id },
        })
        if (!user) {
          throw new Response(
            JSON.stringify({
              code: 10013,
              message: 'Unknown User',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return userToAPI(user)
      },
    })

    // --- Applications ---

    .route({
      method: 'GET',
      path: '/applications/@me',
      handler(): APIApplication {
        return {
          id: botUserId,
          name: 'TestBot',
          icon: null,
          description: '',
          summary: '',
          bot_public: true,
          bot_require_code_grant: false,
          verify_key: 'fake-verify-key',
          team: null,
          flags:
            ApplicationFlags.GatewayPresence |
            ApplicationFlags.GatewayGuildMembers |
            ApplicationFlags.GatewayMessageContent,
          event_webhooks_status: ApplicationWebhookEventStatus.Disabled,
        }
      },
    })
    .route({
      method: 'PUT',
      path: '/applications/:application_id/commands',
      async handler({
        params,
        request,
      }): Promise<RESTPutAPIApplicationCommandsResult> {
        // JSON.parse of unknown request body -- `as` is the only option
        const commands =
          (await request.json()) as RESTPutAPIApplicationCommandsJSONBody

        return overwriteCommands(prisma, params.application_id, null, commands)
      },
    })
    .route({
      method: 'PUT',
      path: '/applications/:application_id/guilds/:guild_id/commands',
      async handler({
        params,
        request,
      }): Promise<RESTPutAPIApplicationCommandsResult> {
        const commands =
          (await request.json()) as RESTPutAPIApplicationCommandsJSONBody

        const results = await overwriteCommands(prisma, params.application_id, params.guild_id, commands)
        commandsChanged(params)
        return results
      },
    })
    .route({
      method: 'GET',
      path: '/applications/:application_id/guilds/:guild_id/commands',
      async handler({ params }): Promise<APIApplicationCommand[]> {
        const rows = await prisma.applicationCommand.findMany({
          where: { applicationId: params.application_id, guildId: params.guild_id },
        })
        return rows.map(commandFromRow)
      },
    })
    .route({
      method: 'POST',
      path: '/applications/:application_id/guilds/:guild_id/commands',
      async handler({ params, request }): Promise<APIApplicationCommand> {
        const body = (await request.json()) as RESTPostAPIApplicationCommandsJSONBody
        const created = await createGuildCommand(prisma, { applicationId: params.application_id, guildId: params.guild_id, body })
        commandsChanged(params)
        return created
      },
    })
    .route({
      method: 'GET',
      path: '/applications/:application_id/guilds/:guild_id/commands/:command_id',
      async handler({ params }): Promise<APIApplicationCommand> {
        const row = await findGuildCommand(prisma, { applicationId: params.application_id, guildId: params.guild_id, commandId: params.command_id })
        return commandFromRow(row)
      },
    })
    .route({
      method: 'PATCH',
      path: '/applications/:application_id/guilds/:guild_id/commands/:command_id',
      async handler({ params, request }): Promise<APIApplicationCommand> {
        const row = await findGuildCommand(prisma, { applicationId: params.application_id, guildId: params.guild_id, commandId: params.command_id })
        const body = (await request.json()) as Partial<RESTPostAPIChatInputApplicationCommandsJSONBody>
        const updated = await prisma.applicationCommand.update({
          where: { id: row.id },
          data: {
            ...(body.name !== undefined && { name: body.name }),
            ...(body.description !== undefined && { description: body.description }),
            ...(body.options !== undefined && { options: JSON.stringify(body.options) }),
            ...(body.default_member_permissions !== undefined && { defaultMemberPermissions: body.default_member_permissions }),
            ...(body.dm_permission != null && { dmPermission: body.dm_permission }),
            ...(body.nsfw !== undefined && { nsfw: body.nsfw }),
            version: generateSnowflake(),
          },
        })
        commandsChanged(params)
        return commandFromRow(updated)
      },
    })
    .route({
      method: 'DELETE',
      path: '/applications/:application_id/guilds/:guild_id/commands/:command_id',
      async handler({ params }) {
        const row = await findGuildCommand(prisma, { applicationId: params.application_id, guildId: params.guild_id, commandId: params.command_id })
        await prisma.applicationCommand.delete({ where: { id: row.id } })
        commandsChanged(params)
        return new Response(null, { status: 204 })
      },
    })

    // --- Messages ---

    .route({
      method: 'POST',
      path: '/channels/:channel_id/messages',
      async handler({ params, request }): Promise<APIMessage> {
        // The channel is looked up before the body is read: no file is stored for an unknown one.
        const channel = await prisma.channel.findUnique({
          where: { id: params.channel_id },
        })
        if (!channel) {
          throw new Response(
            JSON.stringify({
              code: 10003,
              message: 'Unknown Channel',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const draft = await readMessageDraft(request)
        // With a nonce and enforce_nonce (Discord's) the send happens once: made before, it comes
        // back as the message it made then, and nothing is stored, written or broadcast again.
        const key = sendKey(draft.body, channel.id, actor())
        const madeBefore = async (messageId: string): Promise<APIMessage> => {
          const row = await prisma.message.findUnique({ where: { id: messageId } })
          // Sent, and deleted since: it is not sent again.
          if (!row) throw new Response(JSON.stringify({ code: 10008, message: 'This message was sent and has been deleted since', errors: {} }), { status: 410, headers: { 'Content-Type': 'application/json' } })
          // Written, and the broadcast failed then: it is given now.
          const given = await once.announceLate(gateway, row.id)
          if (given) return given
          const author = await prisma.user.findUniqueOrThrow({ where: { id: row.authorId } })
          const member = channel.guildId ? await prisma.guildMember.findUnique({ where: { guildId_userId: { guildId: channel.guildId, userId: row.authorId } }, include: { user: true } }) : null
          return messageToAPI(row, author, channel.guildId ?? undefined, member ?? undefined)
        }
        return once.joined(key, async () => {
          const earlier = key && (await once.sentBefore(key))
          if (earlier) return madeBefore(earlier)
          const body = await storeMessageFiles(draft, storeAttachment, uploadTo(request, channel.id))
          const messageId = generateSnowflake()
          return channelWrite(request, { channelId: channel.id, messageId, edit: false, embeds: JSON.stringify(body.embeds ?? []), uploaded: body.uploadedAttachments, previous: [], attachments: body.uploadedAttachments }, async () => {
            const row = await once.commit(
              {
                id: messageId,
                channelId: params.channel_id,
                authorId: actor(),
                content: body.content ?? '',
                tts: body.tts ?? false,
                nonce: body.nonce != null ? String(body.nonce) : null,
                flags: channelFlags(body.flags ?? 0),
                embeds: JSON.stringify(body.embeds ?? []),
                components: JSON.stringify(body.components ?? []),
                attachments: JSON.stringify(body.uploadedAttachments),
                messageReference: body.message_reference
                  ? JSON.stringify(body.message_reference)
                  : null,
                extra: await messageExtras(body, params.channel_id, request),
              },
              key,
            )
            return once.announce(gateway, row)
          }).catch((error) => {
            if (error instanceof SentBefore) return madeBefore(error.messageId)
            throw error
          })
        })
      },
    })
    .route({
      method: 'GET',
      path: '/channels/:channel_id/messages/:message_id',
      async handler({ params }): Promise<APIMessage> {
        const channel = await prisma.channel.findUnique({
          where: { id: params.channel_id },
        })
        if (!channel) {
          throw new Response(
            JSON.stringify({
              code: 10003,
              message: 'Unknown Channel',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        let dbMessage = await findMessageIn(params.channel_id, params.message_id)
        // discord.js fetchStarterMessage() fetches message with id = thread.id
        // from the parent channel. On real Discord, thread ID = starter message
        // ID for message-based threads. The digital twin uses separate IDs, so
        // fall back to the thread's starterMessageId when the message_id is
        // actually a thread that belongs to this channel.
        if (!dbMessage) {
          const thread = await prisma.channel.findUnique({
            where: { id: params.message_id },
          })
          if (thread?.starterMessageId && thread.parentId === params.channel_id) {
            dbMessage = await prisma.message.findUnique({
              where: { id: thread.starterMessageId, ...NOT_A_FRIENDS },
            })
          }
        }
        if (!dbMessage) {
          throw new Response(
            JSON.stringify({
              code: 10008,
              message: 'Unknown Message',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const author = await prisma.user.findUniqueOrThrow({
          where: { id: dbMessage.authorId },
        })
        const guildId = channel.guildId ?? undefined
        const member = guildId
          ? await prisma.guildMember.findUnique({
              where: {
                guildId_userId: { guildId, userId: dbMessage.authorId },
              },
              include: { user: true },
            })
          : null
        return (await withThreads(prisma, [messageToAPI(dbMessage, author, guildId, member ?? undefined)]))[0]!
      },
    })
    .route({
      method: 'PATCH',
      path: '/channels/:channel_id/messages/:message_id',
      async handler({ params, request }): Promise<APIMessage> {
        const channel = await prisma.channel.findUnique({
          where: { id: params.channel_id },
        })
        if (!channel) {
          throw new Response(
            JSON.stringify({
              code: 10003,
              message: 'Unknown Channel',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const existing = await findMessageIn(params.channel_id, params.message_id)
        if (!existing) {
          throw new Response(
            JSON.stringify({
              code: 10008,
              message: 'Unknown Message',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (existing.authorId !== actor()) throw Response.json({ message: 'Cannot edit a message authored by another user', code: 50005 }, { status: 403 })
        const body = await readMessageBody(request, storeAttachment, uploadTo(request, channel.id))
        const previous: APIAttachment[] = JSON.parse(existing.attachments)
        // Only retain attachments already on THIS message, using their stored metadata.
        const change = Array.isArray(body.attachments) || body.uploadedAttachments.length > 0
        const kept = change ? previous.filter(a => body.attachments?.some(ref => String(ref.id) === a.id)) : previous
        const attachments = [...kept, ...body.uploadedAttachments]
        return channelWrite(request, { channelId: channel.id, messageId: existing.id, edit: true, uploaded: body.uploadedAttachments, previous, attachments }, async () => {
        await prisma.message.update({
          where: { id: params.message_id },
          data: {
            content: body.content ?? existing.content,
            editedTimestamp: new Date(),
            ...(change && { attachments: JSON.stringify(attachments) }),
            ...(body.embeds ? { embeds: JSON.stringify(body.embeds) } : {}),
            ...(body.components
              ? { components: JSON.stringify(body.components) }
              : {}),
            ...(body.flags != null ? { flags: channelFlags(body.flags) } : {}),
          },
        })
        return told(await news.changed(gateway, params.message_id))
        })
      },
    })
    .route({
      method: 'DELETE',
      path: '/channels/:channel_id/messages/:message_id',
      async handler({ params, request }): Promise<Response> {
        const channel = await prisma.channel.findUnique({
          where: { id: params.channel_id },
        })
        if (!channel) {
          throw new Response(
            JSON.stringify({
              code: 10003,
              message: 'Unknown Channel',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const existing = await findMessageIn(params.channel_id, params.message_id)
        if (!existing) {
          throw new Response(
            JSON.stringify({
              code: 10008,
              message: 'Unknown Message',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const remove = async () => {
          if (!(await removeCountedMessage(prisma, params.message_id))) throw unknownMessage()
          await news.deleted(gateway, params.message_id, params.channel_id, channel.guildId)
          return new Response(null, { status: 204 })
        }
        const token = request.headers.get('authorization')?.replace(/^Bot\s+/i, '')
        return gatewayProxy && tokenKey && token && extension?.channelMessageDelete
          ? extension.channelMessageDelete({ clientKey: tokenKey(token), authorId: actor(), channelId: channel.id, messageId: existing.id }, remove) : remove()
      },
    })
    .route({
      method: 'GET',
      path: '/channels/:channel_id/messages',
      async handler({ params, request }): Promise<Response> {
        const channel = await prisma.channel.findUnique({
          where: { id: params.channel_id },
        })
        if (!channel) {
          throw new Response(
            JSON.stringify({
              code: 10003,
              message: 'Unknown Channel',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const url = new URL(request.url, 'http://localhost')
        const before = url.searchParams.get('before') || null
        const after = url.searchParams.get('after') || null
        const parsedLimit = parseInt(url.searchParams.get('limit') ?? '50', 10)
        const limit = Math.min(
          Number.isNaN(parsedLimit) ? 50 : parsedLimit,
          100,
        )

        // Only the page itself is read: all of a long chat was, for the last five messages too, and kept
        // everyone else waiting for more than a second. It is cut at the cursor's time, then its id (ids
        // are never compared as text alone, see snowflake.ts). Discord returns the newest first, and the
        // oldest first when `after` is given.
        const at = async (id: string) => (await prisma.message.findFirst({ where: { id, channelId: channel.id }, select: { timestamp: true } }))?.timestamp ?? snowflakeDate(id)
        const [until, since] = [before && (await at(before)), after && (await at(after))]
        const order = after ? 'asc' : 'desc'
        const messages = await prisma.message.findMany({
          where: {
            channelId: channel.id,
            AND: [
              NOT_A_FRIENDS,
              ...(before && until ? [{ timestamp: { lte: until }, NOT: { timestamp: until, id: { gte: before } } }] : []),
              ...(after && since ? [{ timestamp: { gte: since }, NOT: { timestamp: since, id: { lte: after } } }] : []),
            ],
          },
          orderBy: [{ timestamp: order }, { id: order }],
          take: Math.max(limit, 0),
        })

        const guildId = channel.guildId ?? undefined
        const people = [...new Set(messages.map((m) => m.authorId))]
        const authors = new Map(await Promise.all(people.map(async (id) => [id, await prisma.user.findUniqueOrThrow({ where: { id } })] as const)))
        const members = new Map(guildId && people.length ? (await prisma.guildMember.findMany({ where: { guildId, userId: { in: people } }, include: { user: true } })).map((m) => [m.userId, m] as const) : [])
        const result: APIMessage[] = messages.map((msg) => messageToAPI(msg, authors.get(msg.authorId)!, guildId, members.get(msg.authorId)))
        return new Response(JSON.stringify(await withThreads(prisma, result)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    })
    .route({
      method: 'POST',
      path: '/channels/:channel_id/typing',
      async handler({ params }): Promise<Response> {
        typingEvents.push({
          channelId: params.channel_id,
          timestamp: Date.now(),
          tick: performance.now(),
        })
        const channel = await prisma.channel.findUnique({ where: { id: params.channel_id } })
        gateway.notifyObservers(GatewayDispatchEvents.TypingStart, {
          channel_id: params.channel_id,
          guild_id: channel?.guildId ?? undefined,
          user_id: actor(),
          timestamp: Math.floor(Date.now() / 1000),
        })
        if (typingEvents.length > 5_000) {
          typingEvents.splice(0, typingEvents.length - 5_000)
        }
        return new Response(null, { status: 204 })
      },
    })

    // --- Pins (both the 2025 /messages/pins routes and the older /pins ones) ---

    .route({
      method: 'GET',
      path: '/channels/:channel_id/messages/pins',
      async handler({ params }): Promise<Response> {
        const pins = await listPins(params.channel_id)
        return Response.json({ items: pins.map((message) => ({ pinned_at: message.edited_timestamp ?? message.timestamp, message })), has_more: false })
      },
    })
    .route({
      method: 'GET',
      path: '/channels/:channel_id/pins',
      async handler({ params }): Promise<APIMessage[]> {
        return listPins(params.channel_id)
      },
    })
    .route({ method: 'PUT', path: '/channels/:channel_id/messages/pins/:message_id', handler: ({ params }) => setPinned(params.channel_id, params.message_id, true) })
    .route({ method: 'DELETE', path: '/channels/:channel_id/messages/pins/:message_id', handler: ({ params }) => setPinned(params.channel_id, params.message_id, false) })
    .route({ method: 'PUT', path: '/channels/:channel_id/pins/:message_id', handler: ({ params }) => setPinned(params.channel_id, params.message_id, true) })
    .route({ method: 'DELETE', path: '/channels/:channel_id/pins/:message_id', handler: ({ params }) => setPinned(params.channel_id, params.message_id, false) })

    // --- Reactions ---

    .route({
      method: 'PUT',
      path: '/channels/:channel_id/messages/:message_id/reactions/:emoji/@me',
      async handler({ params }): Promise<Response> {
        const emoji = decodeURIComponent(params.emoji)
        const channel = await prisma.channel.findUnique({
          where: { id: params.channel_id },
        })
        if (!channel) {
          throw new Response(
            JSON.stringify({
              code: 10003,
              message: 'Unknown Channel',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const message = await findMessageIn(params.channel_id, params.message_id)
        if (!message) {
          throw new Response(
            JSON.stringify({
              code: 10008,
              message: 'Unknown Message',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        await changeReaction({ prisma, gateway, channelId: params.channel_id, guildId: channel.guildId, messageId: params.message_id, userId: actor(), emoji, on: true })
        return new Response(null, { status: 204 })
      },
    })
    .route({
      method: 'DELETE',
      path: '/channels/:channel_id/messages/:message_id/reactions/:emoji/@me',
      async handler({ params }): Promise<Response> {
        const emoji = decodeURIComponent(params.emoji)
        if (!(await findMessageIn(params.channel_id, params.message_id))) throw unknownMessage()
        const channel = await prisma.channel.findUnique({
          where: { id: params.channel_id },
        })
        await changeReaction({ prisma, gateway, channelId: params.channel_id, guildId: channel?.guildId, messageId: params.message_id, userId: actor(), emoji, on: false })
        return new Response(null, { status: 204 })
      },
    })

    // --- Channels ---

    .route({
      method: 'GET',
      path: '/channels/:channel_id',
      async handler({ params }): Promise<APIChannel> {
        const channel = await prisma.channel.findUnique({
          where: { id: params.channel_id },
        })
        if (!channel) {
          throw new Response(
            JSON.stringify({
              code: 10003,
              message: 'Unknown Channel',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return channelToAPI(channel)
      },
    })
    .route({
      method: 'PATCH',
      path: '/channels/:channel_id',
      async handler({ params, request }): Promise<APIChannel> {
        // JSON.parse of unknown request body -- `as` is the only option
        const body = (await request.json()) as RESTPatchAPIChannelJSONBody
        const channel = await prisma.channel.findUnique({
          where: { id: params.channel_id },
        })
        if (!channel) {
          throw new Response(
            JSON.stringify({
              code: 10003,
              message: 'Unknown Channel',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const isThread = isThreadChannelType(channel.type)
        let availableTags: string | undefined
        if (body.available_tags !== undefined) {
          if (!FORUM_TYPES.has(channel.type)) throw invalidForm('available_tags', 'Only a forum has tags')
          const tags = readAvailableTags(body.available_tags, parseTags<ForumTag[]>(channel.availableTags, []))
          if (typeof tags === 'string') throw invalidForm('available_tags', tags)
          availableTags = JSON.stringify(tags)
        }
        const applied = body.applied_tags !== undefined && isThread ? await appliedTags(prisma, channel.parentId, body.applied_tags) : undefined
        // A guild channel moves to another category (or to none), as on Discord: the category
        // must be one of the same guild. A thread's parent and a category's cannot change.
        let parentId: string | null | undefined
        if (body.parent_id !== undefined) {
          if (isThread || channel.type === ChannelType.GuildCategory || !channel.guildId) throw invalidForm('parent_id', 'This channel cannot be moved to a category')
          if (body.parent_id === null) parentId = null
          else {
            const category = await prisma.channel.findUnique({ where: { id: String(body.parent_id) }, select: { type: true, guildId: true } })
            if (!category || category.type !== ChannelType.GuildCategory || category.guildId !== channel.guildId) throw invalidForm('parent_id', 'Category does not exist')
            parentId = String(body.parent_id)
          }
        }
        await prisma.channel.update({
          where: { id: params.channel_id },
          data: {
            ...(parentId !== undefined && { parentId }),
            ...(body.position != null && !isThread ? { position: body.position } : {}),
            ...(availableTags !== undefined && { availableTags }),
            ...(applied !== undefined && { appliedTags: applied }),
            ...(body.name != null ? { name: body.name } : {}),
            ...(body.topic !== undefined ? { topic: body.topic ?? null } : {}),
            ...(body.archived != null
              ? {
                  archived: body.archived,
                  archiveTimestamp: new Date(),
                }
              : {}),
            ...(body.locked != null ? { locked: body.locked } : {}),
            ...(body.auto_archive_duration != null
              ? { autoArchiveDuration: body.auto_archive_duration }
              : {}),
            ...(body.rate_limit_per_user != null
              ? { rateLimitPerUser: body.rate_limit_per_user }
              : {}),
          },
        })
        const updated = await prisma.channel.findUniqueOrThrow({
          where: { id: params.channel_id },
        })
        const apiChannel = channelToAPI(updated)
        const event = isThread
          ? GatewayDispatchEvents.ThreadUpdate
          : GatewayDispatchEvents.ChannelUpdate
        gateway.broadcast(event, apiChannel)
        return apiChannel
      },
    })
    .route({
      method: 'DELETE',
      path: '/channels/:channel_id',
      async handler({ params }): Promise<APIChannel> {
        const channel = await prisma.channel.findUnique({
          where: { id: params.channel_id },
        })
        if (!channel) {
          throw new Response(
            JSON.stringify({
              code: 10003,
              message: 'Unknown Channel',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const apiChannel = channelToAPI(channel)
        await extension?.beforeChannelDelete?.(params.channel_id).catch((error: { status?: number; message?: string }) => {
          if (!error.status) throw error
          throw new Response(JSON.stringify({ code: 50024, message: error.message, errors: {} }), { status: error.status, headers: { 'Content-Type': 'application/json' } })
        })
        await deleteChannel(prisma, gateway, channel, async () => { if (channel.guildId) await extension?.channelDeletedHere?.(channel.id, channel.guildId) })
        return apiChannel
      },
    })

    // --- Threads ---

    .route({
      method: 'POST',
      path: '/channels/:channel_id/threads',
      async handler({ params, request }): Promise<APIChannel> {
        // The channel is looked up before the body is read: no file is stored for an unknown one.
        const channel = await prisma.channel.findUnique({
          where: { id: params.channel_id },
        })
        if (!channel) {
          throw new Response(
            JSON.stringify({
              code: 10003,
              message: 'Unknown Channel',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        // A post comes as a form when its first message has files, like a message with files.
        const draft = await readMessageDraft(request)
        const body = draft.body as unknown as RESTPostAPIChannelThreadsJSONBody
        const files = [...(draft.form ?? [])].some(([key, value]) => isMessageFile(key, value))
        // A forum post: tags from the forum's, and its opening message has the thread's id.
        const forum = FORUM_TYPES.has(channel.type)
        const post = forum ? (body as RESTPostAPIGuildForumThreadsJSONBody) : null
        if (post && !post.message?.content?.trim() && !post.message?.embeds?.length && !post.message?.components?.length && !files) throw invalidForm('message', 'A forum post needs a first message')
        const applied = forum ? await appliedTags(prisma, channel.id, post!.applied_tags ?? []) : null
        const threadId = generateSnowflake()
        const opening = post && (await storeMessageFiles({ body: post.message ?? {}, form: draft.form }, storeAttachment, uploadTo(request, threadId)))
        const threadType = forum ? ChannelType.PublicThread : (body.type ?? ChannelType.PublicThread)
        // With its maker as a member and its opening message, or not there at all.
        await prisma.$transaction(async (tx) => {
          await tx.channel.create({
            data: {
              id: threadId,
              guildId: channel.guildId,
              type: threadType,
              name: body.name,
              parentId: params.channel_id,
              ownerId: actor(),
              autoArchiveDuration: body.auto_archive_duration ?? 1440,
              archiveTimestamp: new Date(),
              rateLimitPerUser: body.rate_limit_per_user ?? 0,
              memberCount: 1,
              ...(applied !== null && { appliedTags: applied, starterMessageId: threadId }),
              ...(opening && { lastMessageId: threadId, messageCount: 1, totalMessageSent: 1 }),
            },
          })
          await tx.threadMember.create({ data: { channelId: threadId, userId: actor() } })
          if (opening) await tx.message.create({
            data: {
              id: threadId,
              timestamp: timeOf(threadId),
              channelId: threadId,
              authorId: actor(),
              content: opening.content ?? '',
              embeds: JSON.stringify(opening.embeds ?? []),
              components: JSON.stringify(opening.components ?? []),
              attachments: JSON.stringify(opening.uploadedAttachments),
              flags: channelFlags(opening.flags ?? 0),
            },
          })
        })
        await started(request, threadId)
        const thread = await prisma.channel.findUniqueOrThrow({
          where: { id: threadId },
        })
        const apiChannel = channelToAPI(thread)
        // Include newly_created so discord.js ThreadCreate action emits the event
        // even when the REST response is processed before the gateway WS event
        const withCreated = { ...apiChannel, newly_created: true }
        gateway.broadcast(GatewayDispatchEvents.ThreadCreate, withCreated)
        if (opening) {
          const message = told(await news.created(gateway, threadId))
          return { ...withCreated, message } as unknown as APIChannel
        }
        return withCreated as APIChannel
      },
    })
    .route({
      method: 'POST',
      path: '/channels/:channel_id/messages/:message_id/threads',
      async handler({ params, request }): Promise<APIChannel> {
        // JSON.parse of unknown request body -- `as` is the only option
        const body =
          (await request.json()) as RESTPostAPIChannelMessagesThreadsJSONBody
        const channel = await prisma.channel.findUnique({
          where: { id: params.channel_id },
        })
        if (!channel) {
          throw new Response(
            JSON.stringify({
              code: 10003,
              message: 'Unknown Channel',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return startThreadFromMessage({ prisma, gateway, news, channel, messageId: params.message_id, userId: actor(), name: body.name, autoArchiveDuration: body.auto_archive_duration, rateLimitPerUser: body.rate_limit_per_user, started: (threadId) => started(request, threadId) })
      },
    })
    .route({
      method: 'PUT',
      path: '/channels/:channel_id/thread-members/:user_id',
      async handler({ params }): Promise<Response> {
        const channel = await prisma.channel.findUnique({
          where: { id: params.channel_id },
        })
        if (!channel) {
          throw new Response(
            JSON.stringify({
              code: 10003,
              message: 'Unknown Channel',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        await setThreadMember({ prisma, gateway, channelId: params.channel_id, userId: params.user_id, joined: true })
        return new Response(null, { status: 204 })
      },
    })
    .route({
      method: 'GET',
      path: '/channels/:channel_id/thread-members',
      async handler({ params }): Promise<Response> {
        const channel = await prisma.channel.findUnique({
          where: { id: params.channel_id },
        })
        if (!channel) {
          throw new Response(
            JSON.stringify({
              code: 10003,
              message: 'Unknown Channel',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const members = await prisma.threadMember.findMany({
          where: { channelId: params.channel_id },
        })
        return new Response(JSON.stringify(members.map(threadMemberToAPI)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    })

    // --- Guilds ---

    .route({
      method: 'GET',
      path: '/guilds/:guild_id',
      async handler({ params }): Promise<APIGuild> {
        const guild = await prisma.guild.findUnique({
          where: { id: params.guild_id },
          include: { roles: true },
        })
        if (!guild) {
          throw new Response(
            JSON.stringify({
              code: 10004,
              message: 'Unknown Guild',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return guildToAPI(guild)
      },
    })
    .route({
      method: 'GET',
      path: '/guilds/:guild_id/channels',
      async handler({ params }): Promise<APIChannel[]> {
        const guild = await prisma.guild.findUnique({
          where: { id: params.guild_id },
        })
        if (!guild) {
          throw new Response(
            JSON.stringify({
              code: 10004,
              message: 'Unknown Guild',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const channels = await prisma.channel.findMany({
          where: {
            guildId: params.guild_id,
            type: { notIn: THREAD_CHANNEL_TYPES },
          },
          // Discord breaks position ties by ID.
          orderBy: [{ position: 'asc' }, { id: 'asc' }],
        })
        return channels.map(channelToAPI)
      },
    })
    .route({
      // Modify Guild Channel Positions: one CHANNEL_UPDATE per changed channel.
      method: 'PATCH',
      path: '/guilds/:guild_id/channels',
      async handler({ params, request }): Promise<Response> {
        const body = (await request.json()) as RESTPatchAPIGuildChannelPositionsJSONBody
        const moves = body.map(entry => ({ channelId: entry.id, position: entry.position ?? undefined, parentId: entry.parent_id }))
        // Every entry is checked against the rows read inside the transaction: nothing is written
        // unless all of them, and the categories they go to, are channels of this guild.
        await channelPositions(params.guild_id, moves, async () => rows => {
          if (moves.every(({ channelId, parentId }) => rows.has(channelId) && (parentId == null || rows.has(parentId)))) return
          throw new Response(
            JSON.stringify({ code: 10003, message: 'Unknown Channel', errors: {} }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        })
        return new Response(null, { status: 204 })
      },
    })
    .route({
      method: 'POST',
      path: '/guilds/:guild_id/channels',
      async handler({ params, request }): Promise<APIChannel> {
        const body = (await request.json()) as GuildChannelCreateBody
        const guild = await prisma.guild.findUnique({
          where: { id: params.guild_id },
        })
        if (!guild) {
          throw new Response(
            JSON.stringify({
              code: 10004,
              message: 'Unknown Guild',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const parentId = body.parent_id != null ? String(body.parent_id) : null
        const category = parentId ? await prisma.channel.findUnique({ where: { id: parentId }, select: { guildId: true } }) : null
        if (parentId && category?.guildId !== params.guild_id) throw invalidForm('parent_id', 'Category does not exist')
        const channelId = generateSnowflake()
        const type = body.type ?? ChannelType.GuildText
        const tags = FORUM_TYPES.has(type) ? readAvailableTags((body as { available_tags?: unknown }).available_tags ?? [], []) : []
        if (typeof tags === 'string') throw invalidForm('available_tags', tags)
        await prisma.channel.create({
          data: {
            id: channelId,
            guildId: params.guild_id,
            type,
            ...(FORUM_TYPES.has(type) && { availableTags: JSON.stringify(tags) }),
            name: body.name,
            topic: body.topic ?? null,
            parentId,
            position: body.position ?? 0,
            rateLimitPerUser: body.rate_limit_per_user ?? 0,
          },
        })
        const channel = await prisma.channel.findUniqueOrThrow({
          where: { id: channelId },
        })
        const apiChannel = channelToAPI(channel)
        gateway.broadcast(GatewayDispatchEvents.ChannelCreate, apiChannel)
        return apiChannel
      },
    })
    .route({
      method: 'GET',
      path: '/guilds/:guild_id/roles',
      async handler({ params }): Promise<APIRole[]> {
        const guild = await prisma.guild.findUnique({
          where: { id: params.guild_id },
        })
        if (!guild) {
          throw new Response(
            JSON.stringify({
              code: 10004,
              message: 'Unknown Guild',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const roles = await prisma.role.findMany({
          where: { guildId: params.guild_id },
          orderBy: { position: 'asc' },
        })
        return roles.map(roleToAPI)
      },
    })
    .route({
      method: 'POST',
      path: '/guilds/:guild_id/roles',
      async handler({ params, request }): Promise<APIRole> {
        const body = (await request.json()) as RESTPostAPIGuildRoleJSONBody
        const guild = await prisma.guild.findUnique({
          where: { id: params.guild_id },
        })
        if (!guild) {
          throw new Response(
            JSON.stringify({
              code: 10004,
              message: 'Unknown Guild',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (rolePermissions && !rolePermissions(body.permissions, null)) {
          throw new Response(
            JSON.stringify({ code: 50013, message: 'Missing Permissions', errors: {} }),
            { status: 403, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const roleCount = await prisma.role.count({
          where: { guildId: params.guild_id },
        })
        const roleId = generateSnowflake()
        await prisma.role.create({
          data: {
            id: roleId,
            guildId: params.guild_id,
            name: body.name ?? 'new role',
            color: body.color ?? 0,
            hoist: body.hoist ?? false,
            position: roleCount,
            permissions:
              body.permissions != null ? String(body.permissions) : '0',
            mentionable: body.mentionable ?? false,
          },
        })
        const role = await prisma.role.findUniqueOrThrow({ where: { id: roleId } })
        const apiRole = roleToAPI(role)
        gateway.broadcast(GatewayDispatchEvents.GuildRoleCreate, {
          guild_id: params.guild_id,
          role: apiRole,
        })
        return apiRole
      },
    })
    // Modify Guild Role Positions: the listed roles move together, then a GUILD_ROLE_UPDATE each.
    .route({
      method: 'PATCH',
      path: '/guilds/:guild_id/roles',
      async handler({ params, request }): Promise<APIRole[]> {
        const body = (await request.json()) as Array<{ id: string; position?: number | null }>
        const moves = body.filter((m): m is { id: string; position: number } => typeof m.position === 'number')
        if (new Set(moves.map((m) => m.id)).size !== moves.length) {
          throw new Response(
            JSON.stringify({ code: 50035, message: 'Invalid Form Body', errors: {} }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const known = await prisma.role.count({ where: { guildId: params.guild_id, id: { in: moves.map((m) => m.id) } } })
        if (known !== new Set(moves.map((m) => m.id)).size) {
          throw new Response(
            JSON.stringify({ code: 10011, message: 'Unknown Role', errors: {} }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const moved = await setRolePositions(prisma, params.guild_id, moves)
        for (const role of moved) gateway.broadcast(GatewayDispatchEvents.GuildRoleUpdate, { guild_id: params.guild_id, role: roleToAPI(role) })
        const roles = await prisma.role.findMany({ where: { guildId: params.guild_id }, orderBy: [{ position: 'asc' }, { id: 'asc' }] })
        return roles.map(roleToAPI)
      },
    })
    .route({
      method: 'PATCH',
      path: '/guilds/:guild_id/roles/:role_id',
      async handler({ params, request }): Promise<APIRole> {
        const body = (await request.json()) as RESTPatchAPIGuildRoleJSONBody
        const role = await prisma.role.findFirst({
          where: {
            id: params.role_id,
            guildId: params.guild_id,
          },
        })
        if (!role) {
          throw new Response(
            JSON.stringify({
              code: 10011,
              message: 'Unknown Role',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (fixedRole?.(role.name) || fixedRole?.(body.name ?? '') || (body.permissions !== undefined && rolePermissions && !rolePermissions(body.permissions, role.permissions))) {
          throw new Response(
            JSON.stringify({ code: 50013, message: 'Missing Permissions', errors: {} }),
            { status: 403, headers: { 'Content-Type': 'application/json' } },
          )
        }
        await prisma.role.update({
          where: { id: params.role_id },
          data: {
            ...(body.name !== undefined ? { name: body.name ?? 'new role' } : {}),
            ...(body.color !== undefined ? { color: body.color ?? 0 } : {}),
            ...(body.hoist !== undefined ? { hoist: body.hoist ?? false } : {}),
            ...(body.permissions !== undefined
              ? { permissions: body.permissions != null ? String(body.permissions) : '0' }
              : {}),
            ...(body.mentionable !== undefined
              ? { mentionable: body.mentionable ?? false }
              : {}),
          },
        })
        const updatedRole = await prisma.role.findUniqueOrThrow({
          where: { id: params.role_id },
        })
        const apiRole = roleToAPI(updatedRole)
        gateway.broadcast(GatewayDispatchEvents.GuildRoleUpdate, {
          guild_id: params.guild_id,
          role: apiRole,
        })
        return apiRole
      },
    })
    .route({
      method: 'GET',
      path: '/guilds/:guild_id/members/search',
      async handler({ params, request }): Promise<APIGuildMember[]> {
        const guild = await prisma.guild.findUnique({
          where: { id: params.guild_id },
        })
        if (!guild) {
          throw new Response(
            JSON.stringify({
              code: 10004,
              message: 'Unknown Guild',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const url = new URL(request.url, 'http://localhost')
        const query = url.searchParams.get('query') ?? ''
        const parsedLimit = parseInt(url.searchParams.get('limit') ?? '1', 10)
        const limit = Math.min(
          Number.isNaN(parsedLimit) ? 1 : parsedLimit,
          1000,
        )
        const members = await prisma.guildMember.findMany({
          where: {
            guildId: params.guild_id,
            OR: [
              { user: { username: { contains: query } } },
              { nick: { contains: query } },
            ],
          },
          include: { user: true },
          take: limit,
        })
        return members.map(memberToAPI)
      },
    })
    .route({
      method: 'GET',
      path: '/guilds/:guild_id/members',
      async handler({ params, request }): Promise<APIGuildMember[]> {
        const guild = await prisma.guild.findUnique({
          where: { id: params.guild_id },
        })
        if (!guild) {
          throw new Response(
            JSON.stringify({
              code: 10004,
              message: 'Unknown Guild',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const url = new URL(request.url, 'http://localhost')
        const after = url.searchParams.get('after')
        const parsedLimit = parseInt(url.searchParams.get('limit') ?? '1', 10)
        const limit = Math.min(
          Number.isNaN(parsedLimit) ? 1 : parsedLimit,
          1000,
        )
        const members = await prisma.guildMember.findMany({
          where: {
            guildId: params.guild_id,
            ...(after ? { userId: { gt: after } } : {}),
          },
          include: { user: true },
          orderBy: { userId: 'asc' },
          take: limit,
        })
        return members.map(memberToAPI)
      },
    })
    .route({
      method: 'GET',
      path: '/guilds/:guild_id/members/:user_id',
      async handler({ params }): Promise<APIGuildMember> {
        const member = await prisma.guildMember.findUnique({
          where: {
            guildId_userId: {
              guildId: params.guild_id,
              userId: params.user_id,
            },
          },
          include: { user: true },
        })
        if (!member) {
          throw new Response(
            JSON.stringify({
              code: 10007,
              message: 'Unknown Member',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return memberToAPI(member)
      },
    })
    .route({
      method: 'GET',
      path: '/guilds/:guild_id/threads/active',
      async handler({ params }): Promise<APIThreadList> {
        const guild = await prisma.guild.findUnique({
          where: { id: params.guild_id },
        })
        if (!guild) {
          throw new Response(
            JSON.stringify({
              code: 10004,
              message: 'Unknown Guild',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const threads = await prisma.channel.findMany({
          where: {
            guildId: params.guild_id,
            type: { in: THREAD_CHANNEL_TYPES },
            archived: false,
          },
          orderBy: { createdAt: 'desc' },
        })
        const threadIds = threads.map((thread) => {
          return thread.id
        })
        const threadMembers =
          threadIds.length === 0
            ? []
            : await prisma.threadMember.findMany({
                where: { channelId: { in: threadIds } },
              })
        return {
          threads: threads.map(channelToAPI),
          members: threadMembers.map(threadMemberToAPI),
        }
      },
    })

    // Archived threads of one channel, newest first, all on one page.
    .route({
      method: 'GET',
      path: '/channels/:channel_id/threads/archived/:kind',
      async handler({ params }) {
        if (params.kind !== 'public' && params.kind !== 'private') throw new Response(JSON.stringify({ code: 0, message: '404: Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })
        const threads = await prisma.channel.findMany({
          where: { parentId: params.channel_id, archived: true, type: params.kind === 'private' ? 12 : { in: [10, 11] } },
          orderBy: { createdAt: 'desc' },
        })
        const members = threads.length ? await prisma.threadMember.findMany({ where: { channelId: { in: threads.map((t) => t.id) } } }) : []
        return { threads: threads.map(channelToAPI), members: members.map(threadMemberToAPI), has_more: false }
      },
    })

    // --- Interactions ---

    .route({
      method: 'POST',
      path: '/interactions/:interaction_id/:interaction_token/callback',
      async handler({ params, request }): Promise<Response> {
        // JSON.parse of unknown request body -- `as` is the only option
        const body =
          (await request.json()) as RESTPostAPIInteractionCallbackJSONBody

        const existing = await prisma.interactionResponse.findUnique({
          where: { interactionId: params.interaction_id },
        })
        if (!existing || !sameSecret(existing.interactionToken, params.interaction_token) || Date.now() - existing.createdAt.getTime() > INTERACTION_TOKEN_TTL_MS) {
          throw unknownInteraction()
        }
        if (existing.acknowledged) {
          throw new Response(
            JSON.stringify({
              code: 40060,
              message: 'Interaction has already been acknowledged',
              errors: {},
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          )
        }

        const callbackType = body.type
        let messageId: string | null = existing.messageId
        const data = (
          'data' in body ? body.data : null
        ) as APIInteractionResponseCallbackData | null

        // Type 4 (CHANNEL_MESSAGE_WITH_SOURCE) creates a message immediately. Type 5
        // creates Discord's "is thinking…" message (LOADING), which the first edit or
        // follow-up turns into the reply.
        const privateSource = privateReplies.forWebhook(existing, existing.messageId, interactions.get(existing.interactionId)?.user.id)
        const deferred = callbackType === InteractionResponseType.DeferredChannelMessageWithSource
        const privateResponse = (callbackType === InteractionResponseType.ChannelMessageWithSource || deferred) && Boolean((data?.flags ?? 0) & MessageFlags.Ephemeral)
        if (privateResponse) {
          messageId = (await privateReply(existing, deferred ? { flags: MessageFlags.Loading } : data ?? {})).id
        } else if (privateSource && callbackType === InteractionResponseType.UpdateMessage) {
          privateReplies.edit(privateSource, data ?? {})
        } else if (callbackType === InteractionResponseType.ChannelMessageWithSource || deferred) {
          messageId = (await createInteractionMessage(existing, deferred ? { flags: MessageFlags.Loading } : data ?? {})).id
        } else if (callbackType === InteractionResponseType.UpdateMessage) {
          if (!messageId) {
            throw new Response(
              JSON.stringify({
                code: 40060,
                message: 'Interaction is not attached to a message',
                errors: {},
              }),
              { status: 400, headers: { 'Content-Type': 'application/json' } },
            )
          }
          const origMessage = await prisma.message.findUnique({ where: { id: messageId } })
          if (!origMessage) throw unknownMessage()
          await editInteractionMessage(origMessage.id, data ?? {})
        }

        // Mark interaction as acknowledged and store the response, unless it was acknowledged
        // or expired (expireInteraction) meanwhile: then it is unknown, as on Discord.
        const stored = await prisma.interactionResponse.updateMany({
          where: { interactionId: params.interaction_id, acknowledged: false, createdAt: existing.createdAt },
          data: {
            acknowledged: true,
            type: callbackType,
            messageId,
            // Of a private answer nothing is kept but whether the press or form still counted (`outcome`, a hub's bots alone).
            data: (privateResponse && !deferred) || (privateSource && callbackType === InteractionResponseType.UpdateMessage) ? outcomeOf(data) : data ? JSON.stringify(data) : null,
          },
        })
        if (!stored.count) throw unknownInteraction()

        return new Response(null, { status: 204 })
      },
    })

    // --- Webhook endpoints for interaction follow-ups and edits ---
    // discord.js (via undici) URL-encodes @original to %40original, so we
    // use :message_id params and resolve @original inside each handler.

    .route({
      method: 'POST',
      path: '/webhooks/:webhook_id/:webhook_token',
      async handler({ params, request }): Promise<APIMessage> {
        // JSON.parse of unknown request body -- `as` is the only option
        const body = (await request.json()) as RESTPostAPIChannelMessageJSONBody

        // Look up the interaction to find which channel to post in
        const interaction = await interactionByToken(prisma, params.webhook_id, params.webhook_token)

        // The first follow-up after a deferral replaces the "is thinking…" message.
        const thinking = interaction.type === InteractionResponseType.DeferredChannelMessageWithSource && interaction.messageId
        const privateOriginal = thinking ? privateReplies.forWebhook(interaction, thinking, interactions.get(interaction.interactionId)?.user.id) : undefined
        if (privateOriginal && (privateOriginal.flags ?? 0) & MessageFlags.Loading) return privateReplies.edit(privateOriginal, body)
        // A private thinking reply that is gone (dismissed, or lost with the process) is never answered in public.
        if (deferredPrivately(interaction) && !privateOriginal) {
          if (!interactions.has(interaction.interactionId)) throw unknownMessage()
          return privateReply(interaction, body)
        }
        if (thinking && !privateOriginal && ((await prisma.message.findUnique({ where: { id: thinking } }))?.flags ?? 0) & MessageFlags.Loading) return editInteractionMessage(thinking, { ...body, flags: (body.flags ?? 0) & ~MessageFlags.Ephemeral })
        if ((body.flags ?? 0) & MessageFlags.Ephemeral) return privateReply(interaction, body)
        return createInteractionMessage(interaction, body)
      },
    })
    .route({
      method: 'GET',
      path: '/webhooks/:webhook_id/:webhook_token/messages/:message_id',
      async handler({ params }): Promise<APIMessage> {
        const interaction = await interactionByToken(prisma, params.webhook_id, params.webhook_token)
        const resolvedId = resolveWebhookMessageId(params.message_id)
        const privateMessage = privateReplies.forWebhook(interaction, resolvedId === '@original' ? interaction.messageId : resolvedId, interactions.get(interaction.interactionId)?.user.id)
        if (privateMessage) return privateMessage
        const messageId = await (async () => {
          if (resolvedId === '@original') {
            if (!interaction || !interaction.messageId) {
              throw new Response(
                JSON.stringify({
                  code: 10008,
                  message: 'Unknown Message',
                  errors: {},
                }),
                {
                  status: 404,
                  headers: { 'Content-Type': 'application/json' },
                },
              )
            }
            return interaction.messageId
          }
          return (await interactionMessage(prisma, interaction, resolvedId)).id
        })()

        const dbMessage = await prisma.message.findUnique({
          where: { id: messageId },
        })
        if (!dbMessage) {
          throw new Response(
            JSON.stringify({
              code: 10008,
              message: 'Unknown Message',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const author = await prisma.user.findUniqueOrThrow({
          where: { id: dbMessage.authorId },
        })
        const channel = await prisma.channel.findUnique({
          where: { id: dbMessage.channelId },
        })
        const guildId = channel?.guildId ?? undefined
        const member = guildId
          ? await prisma.guildMember.findUnique({
              where: {
                guildId_userId: { guildId, userId: dbMessage.authorId },
              },
              include: { user: true },
            })
          : null
        return (await withThreads(prisma, [messageToAPI(dbMessage, author, guildId, member ?? undefined)]))[0]!
      },
    })
    .route({
      method: 'PATCH',
      path: '/webhooks/:webhook_id/:webhook_token/messages/:message_id',
      async handler({ params, request }): Promise<APIMessage> {
        const body =
          (await request.json()) as RESTPatchAPIChannelMessageJSONBody
        const interaction = await interactionByToken(prisma, params.webhook_id, params.webhook_token)
        const resolvedId = resolveWebhookMessageId(params.message_id)

        const privateMessage = privateReplies.forWebhook(interaction, resolvedId === '@original' ? interaction.messageId : resolvedId, interactions.get(interaction.interactionId)?.user.id)
        if (privateMessage) return privateReplies.edit(privateMessage, body)
        if (resolvedId === '@original' && !interaction.messageId) throw unknownMessage()
        const target = await interactionMessage(prisma, interaction, resolvedId === '@original' ? interaction.messageId! : resolvedId)
        return editInteractionMessage(target.id, body)
      },
    })
    .route({
      method: 'DELETE',
      path: '/webhooks/:webhook_id/:webhook_token/messages/:message_id',
      async handler({ params }): Promise<Response> {
        const interaction = await interactionByToken(prisma, params.webhook_id, params.webhook_token)
        const resolvedId = resolveWebhookMessageId(params.message_id)
        const privateMessage = privateReplies.forWebhook(interaction, resolvedId === '@original' ? interaction.messageId : resolvedId, interactions.get(interaction.interactionId)?.user.id)
        if (privateMessage) { privateReplies.remove(privateMessage.id); return new Response(null, { status: 204 }) }
        const messageId = await (async () => {
          if (resolvedId === '@original') {
            if (!interaction || !interaction.messageId) {
              throw new Response(
                JSON.stringify({
                  code: 10008,
                  message: 'Unknown Message',
                  errors: {},
                }),
                {
                  status: 404,
                  headers: { 'Content-Type': 'application/json' },
                },
              )
            }
            return interaction.messageId
          }
          return (await interactionMessage(prisma, interaction, resolvedId)).id
        })()

        const dbMessage = await prisma.message.findUnique({
          where: { id: messageId },
        })
        if (!dbMessage) {
          throw new Response(
            JSON.stringify({
              code: 10008,
              message: 'Unknown Message',
              errors: {},
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )
        }
        const channel = await prisma.channel.findUnique({
          where: { id: dbMessage.channelId },
        })
        if (!(await removeCountedMessage(prisma, messageId))) throw unknownMessage()
        await news.deleted(gateway, messageId, dbMessage.channelId, channel?.guildId)
        return new Response(null, { status: 204 })
      },
    })

  // Same status codes as rest_proxy.rs: 401 bad token, 403 outside the
  // authorized guilds, 404 + 10003 for an unknown channel.
  // Like Discord: /channels/A/messages/M (and pins, reactions, threads from
  // a message) only reach M when M is in channel A. Otherwise a client
  // authorised for A could reach any message by id. A thread id in place of
  // its starter message (older twin databases) is left to the handler.
  async function messageOutsideChannel(req: http.IncomingMessage): Promise<boolean> {
    const segments = new URL(req.url ?? '/', 'http://localhost').pathname.split('/').filter(Boolean)
    const at = segments.indexOf('channels')
    if (at < 0) return false
    const channelId = segments[at + 1]
    const rest = segments.slice(at + 2)
    const raw = rest[0] === 'messages' && rest[1] === 'pins' ? rest[2] : rest[0] === 'messages' || rest[0] === 'pins' ? rest[1] : undefined
    if (!channelId || raw === undefined) return false
    // Judged on the id the router will see (decoded); anything else is refused.
    let messageId: string
    try {
      messageId = decodeURIComponent(raw)
    } catch {
      return true
    }
    // No route needs an encoded id: an encoded one is an attempt to slip past this check.
    if (raw !== messageId) return true
    if (!SNOWFLAKE.test(messageId)) return false
    const message = await prisma.message.findUnique({ where: { id: messageId }, select: { channelId: true } })
    return Boolean(message && message.channelId !== channelId)
  }

  async function proxyRejection(req: http.IncomingMessage): Promise<Response | null> {
    if (!gatewayProxy) return null
    const scope = resolveRouteScope(new URL(req.url ?? '/', 'http://localhost').pathname)
    if (scope.kind === 'allowed-without-auth') return null
    const token = (req.headers.authorization ?? '').replace(/^Bot\s+/i, '')
    const guilds = authorize(token)
    if (guilds === false) return Response.json({ error: 'Invalid client credentials' }, { status: 401 })
    if (await messageOutsideChannel(req)) return Response.json({ message: 'Unknown Message', code: 10008 }, { status: 404 })
    if (guilds === null) return null
    // Read-only, like rest_proxy.rs is_client_authorized_for_route.
    if (scope.kind === 'allowed-without-guild') {
      // A client with its own user may change that user (PATCH /users/@me); the shared bot is every client's.
      const self = req.method === 'PATCH' && /^\/(?:api\/)?v10\/users\/(?:@|%40)me$/i.test(new URL(req.url ?? '/', 'http://localhost').pathname) && clientUser?.(token)
      return req.method === 'GET' || self ? null : Response.json({ error: 'REST route is outside the authorized guild scope' }, { status: 403 })
    }
    if (scope.kind === 'denied') return Response.json({ error: 'REST route is outside the authorized guild scope' }, { status: 403 })
    if (scope.kind === 'guild') {
      return guilds.has(scope.guildId) ? null : Response.json({ error: 'REST route is outside the authorized guild scope' }, { status: 403 })
    }
    const channel = await prisma.channel.findUnique({ where: { id: scope.channelId } })
    if (!channel) return Response.json({ message: 'Unknown Channel', code: 10003 }, { status: 404 })
    if (channel.guildId && guilds.has(channel.guildId)) return null
    // A direct message channel: only the clients it is with.
    if (!channel.guildId && directAudience?.(channel.id)?.has(tokenKey ? tokenKey(token) : token)) return null
    return Response.json({ error: 'REST route is outside the authorized guild scope' }, { status: 403 })
  }

  // A request body up to `limit` bytes; past it, a 413 Response is thrown.
  function readLimited(req: http.IncomingMessage, limit: number) {
    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = []
      let size = 0
      req.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size <= limit) chunks.push(chunk)
      })
      req.on('end', () => (size > limit ? reject(Response.json({ message: 'Request entity too large', code: 40005 }, { status: 413 })) : resolve(Buffer.concat(chunks))))
      req.on('error', reject)
    })
  }

  const httpServer = http.createServer({ keepAliveTimeout: KEEP_ALIVE_MS }, (req, res) => {
    // Nothing a client sends may throw out of here: a request that cannot be
    // parsed gets 400, a failure inside gets 500, and the socket never hangs.
    const fail = (status: number) => {
      if (!res.headersSent) res.writeHead(status, { 'content-type': 'text/plain' })
      res.end()
    }
    let pathname: string
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname
    } catch {
      return fail(400)
    }
    try {
      if (extension?.accept && !extension.accept(req)) {
        res.writeHead(421, { 'content-type': 'text/plain' }).end('Misdirected request')
        return
      }
      if (extension && (!pathname.startsWith('/api/') || extension.alsoOwns?.has(pathname))) {
        extension.handle(req, res)
        return
      }
    } catch {
      return fail(500)
    }
    proxyRejection(req)
      .then(async (rejection) => {
        if (!rejection) {
          const token = (req.headers.authorization ?? '').replace(/^Bot\s+/i, '')
          // A bot whose token was just checked: what it sends (a message's files) is an upload.
          if (gatewayProxy && token && authorize(token) !== false) knownSender(req)
          const own = gatewayProxy ? clientUser?.(token) : null
          if (gatewayProxy && token && extension?.apiRoute) {
            const answer = await extension.apiRoute({ clientKey: tokenKey ? tokenKey(token) : token, authorId: own ?? botUserId, method: req.method ?? 'GET', pathname, body: (limit) => readLimited(req, limit) })
            if (answer) {
              if (writes(req)) await settled()
              res.writeHead(answer.status, Object.fromEntries(answer.headers))
              res.end(Buffer.from(await answer.arrayBuffer()))
              return
            }
          }
          return own ? acting.run(own, () => handleRequest(req, res)) : handleRequest(req, res)
        }
        res.writeHead(rejection.status, { 'content-type': 'application/json' })
        res.end(await rejection.text())
      })
      .catch(() => fail(500))
  })

  function handleRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    const origWriteHead = res.writeHead.bind(res)
    // Node's writeHead has complex overloads. Intercept to inject rate
    // limit headers on every response.
    res.writeHead = function writeHeadWithRateLimits(
      statusCode: number,
      ...rest: Parameters<typeof res.writeHead> extends [number, ...infer R]
        ? R
        : never[]
    ) {
      for (const [key, value] of Object.entries(RATE_LIMIT_HEADERS)) {
        res.setHeader(key, value)
      }
      res.setHeader('X-RateLimit-Reset', String(Date.now() / 1000 + 60))
      return origWriteHead(statusCode, ...rest)
    } as typeof res.writeHead
    const reword = extension?.reworded?.(req.headers.host)
    if (reword) rewordsAnswer(res, reword)
    return app.handleForNode(req, res)
  }

  gateway = new DiscordGateway({
    httpServer,
    port: 0,
    loadState: loadGatewayState,
    authorize,
    offlineClients,
    botUserId,
    voice,
    upgradeFallback: extension?.upgrade,
    acceptUpgrade: extension?.accept,
    gatewayUrlFor: extension?.gatewayUrl,
    reworded: extension?.reworded,
    resumeUrl: gatewayUrlOverride,
    tokenKey,
    directAudience,
    unheard,
    clientUser,
    identifyTimeoutMs: gatewayIdentifyTimeoutMs,
  })

  return {
    interactions,
    privateReplies,
    httpServer,
    requests: trackRequests(httpServer),
    gateway,
    app,
    typingEvents,
    get port() {
      return state.port
    },
    set port(v) {
      state.port = v
    },
  }
}

const listenPlainly = (server: http.Server, port: number, host: string) => new Promise<void>((resolve, reject) => {
  server.once('error', reject)
  server.listen(port, host, () => {
    server.off('error', reject)
    resolve()
  })
})

// Loopback by default: whoever reaches this port can drive the bots.
// `listenAt`: how the server gets its port, where the host has one open for it already.
export async function startServer(components: ServerComponents, { port = 0, host = '127.0.0.1', listenAt = listenPlainly }: { port?: number; host?: string; listenAt?: (server: http.Server, port: number, host: string) => Promise<void> } = {}): Promise<number> {
  await listenAt(components.httpServer, port, host)
  const address = components.httpServer.address()
  if (!address || typeof address === 'string') throw new Error('Failed to get server address')
  components.port = address.port
  // @ts-expect-error -- updating private field after listen
  components.gateway.port = address.port
  return address.port
}

// The doors, before a stop: no new connections; requests in flight get drainMs to be answered
// (idle keep-alive connections go at once); then the gateway's sockets get a close frame, after
// whatever those requests made it send, and graceMs to answer it. stopServer() does the rest.
export async function quiesceServer(components: ServerComponents, { drainMs = 0, graceMs = 0 }: { drainMs?: number; graceMs?: number } = {}): Promise<void> {
  components.httpServer.close()
  components.httpServer.closeIdleConnections()
  await components.requests.idle(drainMs)
  await components.gateway.closeClients(graceMs)
}

export function stopServer(components: ServerComponents): Promise<void> {
  return new Promise((resolve) => {
    components.gateway.close()
    components.httpServer.close(() => {
      resolve()
    })
    // Keep-alive and in-flight requests (long polls, streams) would hold
    // close() open until they end on their own.
    components.httpServer.closeAllConnections()
  })
}

// An answer in JSON, kept back until it is whole and then said in other words. Everything else goes as it comes.
function rewordsAnswer(res: http.ServerResponse, reword: (json: string) => string) {
  const parts: Buffer[] = [], { writeHead, write, end } = res
  let head: number | null = null
  const json = () => /\bjson\b/.test(String(res.getHeader('content-type') ?? ''))
  res.writeHead = ((status: number, ...rest: unknown[]) => {
    const headers = rest.find((r) => typeof r === 'object' && r !== null) as Record<string, string> | undefined
    for (const [name, value] of Object.entries(headers ?? {})) res.setHeader(name, value)
    if (!json()) return writeHead.call(res, status)
    head = status
    return res
  }) as typeof res.writeHead
  const add = (part: unknown, encoding: unknown) => { if (part !== undefined && part !== null && typeof part !== 'function') parts.push(typeof part === 'string' ? Buffer.from(part, typeof encoding === 'string' ? encoding as BufferEncoding : 'utf8') : Buffer.from(part as Uint8Array)) }
  res.write = ((part: unknown, encoding: unknown, done: unknown) => {
    if (!json()) return write.call(res, part as never, encoding as never, done as never)
    add(part, encoding)
    const told = [encoding, done].find((f) => typeof f === 'function') as (() => void) | undefined
    if (told) queueMicrotask(told)
    return true
  }) as typeof res.write
  res.end = ((part: unknown, encoding: unknown, done: unknown) => {
    if (!json()) return end.call(res, part as never, encoding as never, done as never)
    add(part, encoding)
    const text = Buffer.from(reword(Buffer.concat(parts).toString('utf8')))
    if (text.length) res.setHeader('content-length', text.length)
    res.removeHeader('transfer-encoding')
    writeHead.call(res, head ?? res.statusCode)
    return end.call(res, text, [part, encoding, done].find((f) => typeof f === 'function') as never)
  }) as typeof res.end
}
