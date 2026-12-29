// The hub: one Node process on your machine. A persistent discord-digital-twin in
// gateway-proxy mode that every machine's unmodified Kimaki connects to, plus
// the client API, attachment store and PWA for the owner's devices. Loopback,
// plus an optional HTTPS listener on one private address (private-listener.ts).

import { RELAY_PATH, WorkspaceRelay } from './workspace-relay.ts'
import { rebuildOldWaveforms } from './voice-waveforms.ts'
import crypto from 'node:crypto'
import { DockStore } from './dock.ts'
import { rehearsal } from './rehearsal.ts'
import { DockListener, ensureDockTls } from './dock-listener.ts'
import fs from 'node:fs'
import path from 'node:path'
import type http from 'node:http'
import type { Duplex } from 'node:stream'
import { ChannelType } from 'discord-api-types/v10'
import { closeAside } from 'discord-digital-twin/src/aside'
import { notBefore } from 'discord-digital-twin/src/snowflake'
import { DigitalDiscord, generateSnowflake, knownSender } from 'discord-digital-twin/src'
import { AgentQueues } from './agent-queues.ts'
import { AgentSoon } from './agent-soon.ts'
import { SleepWatch } from './hub-computer.ts'
import { ComputerStates, type LooksOver } from './computer-state.ts'
import { Inbox } from './inbox.ts'
import { envelopeSource, Writers } from './writers.ts'
import { Merged } from './merged.ts'
import { AttachmentStore } from './attachments.ts'
import { BOARD_FILE, BOARD_UPLOAD, WorkspaceBoards } from './workspace-board.ts'
import { HttpError, HubAuth, NotAMember, TAGGED, OWN_NAME } from './auth.ts'
import { Attempts } from './attempts.ts'
import { ClientApi, type Viewer } from './client-api.ts'
import { reopenOnMessage } from './thread-touched.ts'
import { ThreadCounts } from './thread-counts.ts'
import { WaitingSends } from './waiting-sends.ts'
import { ClientEvents, type Audience } from './events.ts'
import { GoneComputers } from './computer-gone.ts'
import { RESUME, Sessions, withoutWords, type SessionSummary } from './sessions.ts'
import { deviceListener, loadConfig, readSecret, type HubConfig, type HubPaths } from './config.ts'
import { connectStands, promised, promisesKept, startConnect } from './connect-machine.ts'
import { generalOf } from './kimaki-general.ts'
import { machineGuilds, machineTrust } from './machine-trust.ts'
import { handleShared } from './shared-services.ts'
import { handleVoiceNames } from './voice-names.ts'
import { VoiceNotes } from './voice-notes.ts'
import { holdFolder, releaseFolder } from './folder-owner.ts'
import { closeOthers, holdDoors, listenAt } from './open-door.ts'
import { portOpening } from './switch-fence.ts'
import { BringBack } from './bring-back.ts'
import { Charge } from './charge.ts'
import { CAN, type Holding, Moves, SAVE, STEP_BACK, type SteppedBack } from './moved.ts'
import { readJson, sendError, sendJson, sendUnkept } from './http.ts'
import { botTokenKey, HubStore, type DeviceRow, type GuildRow } from './store.ts'
import { VIEW_PAGE, securityHeaders, serveStatic, viewHeaders } from './static.ts'
import { tool } from './platform.ts'
import { OwnWay } from './own-way.ts'
import { PrivateListener } from './private-listener.ts'
import { SearchIndex } from './search.ts'
import { hasCopy } from './mirror-files.ts'
import { listedFiles, spoilerFile, type FileMark } from './spoiler-files.ts'
import { Presence } from './presence.ts'
import type { AppleService } from './apple-push.ts'
import { IconNumbers } from './icon-number.ts'
import { NightCopies } from './night-copy.ts'
import { Notifications } from './notifications.ts'
import { Settings } from './settings.ts'
import { Access, botMayPermit, decidesAgents, P } from './access.ts'
import { Friends } from './connect.ts'
import { Guests } from './guests.ts'
import { Shares } from './shares.ts'
import { GuestViews, onlyReads } from './guest-view.ts'
import { KnownPerson, Members } from './members.ts'
import { MachineIconStore } from './machine-icons.ts'
import { removalRefused } from './home-server.ts'
import { CatchUp, moveGoesOn, moveStands } from './discord/move.ts'
import { ffmpegGoesOn, ffmpegStands, findsFfmpeg } from './ffmpeg.ts'
import { GoesOn } from './goes-on.ts'
import { talkGoesOn, talkStands } from './talk-choice.ts'
import { DiscordServers } from './discord-servers.ts'
import { ModelCatalogues } from './model-catalogue.ts'
import { Community, StillSignedIn } from './community.ts'
import { Updates, versionDate } from './updates.ts'
import { AddComputer } from './add-computer.ts'
import { keep } from './last-good.ts'
import { LocalAccessRoutes } from './local-access.ts'
import { AgentCertificates } from './agent-cert.ts'
import { AgentUpdate } from './agent-update.ts'
import { dayOf, live, startsWithComputer } from './gets.ts'
import { othersStay } from './memory-short.ts'
import { watchPort } from './opencode-port.ts'
import { UiBundles } from './ui-bundles.ts'
import { CopyAlarm } from './copy-alarm.ts'
import { DaysThere } from './days-there.ts'
import { GoneChats } from './gone-chats.ts'
import { Carried, pickUp, type Left } from './carried.ts'
import { Jobs } from './jobs.ts'
import { StepUp } from './step-up.ts'
import { MachineLive } from './machine-live.ts'
import { ChannelAgents } from './channel-agent.ts'
import { ChannelCoordinator } from './channel-coordinator.ts'
import { AgentChats } from './agent-chats.ts'
import { MachineProjects } from './machine-projects.ts'
import { Terminal, TERMINAL_CLIENT_PATH, TERMINAL_RELAY_PATH } from './terminal.ts'
import { LiveRuns } from './live-runs.ts'
import { watchFlushes, watchLoop } from './loop-held.ts'
import { MessageFiles } from './message-files.ts'
import { Mirror } from './mirror.ts'
import { Requests } from './requests.ts'
import { DirectMessages } from './dms.ts'
import { DmCalls } from './dm-calls.ts'
import { VoiceRooms } from './voice.ts'
import { Schedules } from './schedules.ts'
import { SecretAsks } from './secret-asks.ts'
import { Vault } from './vault.ts'
import { DiscordCopySwitch } from './discord-copy.ts'
import { APART_HEADERS, noAccessPage } from './first-page.ts'
import { Fixtures } from './fixtures.ts'
import { LinkPreviews, PREVIEW_UPLOAD } from './link-previews.ts'
import { Telemetry } from './telemetry.ts'
import { AppReleases, sendDownload } from './app-releases.ts'
import { FriendPages } from './friend-pages.ts'
import { FriendReleases } from './friend-releases.ts'
import { Routines } from './routines.ts'
import { FullAccess, drivesAgents } from './full-access.ts'
import { Passes } from './passes.ts'
import { Questions } from './questions.ts'
import { ThreadNames } from './thread-names.ts'
import { ThreadReading } from './thread-reading.ts'
import { ThreadBackgroundReader } from './thread-background.ts'
import { ThreadStepsReader } from './thread-steps.ts'
import { WorkspaceItems } from './workspace-items.ts'
import { PlanUsage } from './plan-usage.ts'
import { Today } from './today.ts'
import { Asks } from './asks.ts'
import { postSpoken, TALK_MACHINE } from './talk-post.ts'
import { extensions, type HubExtension, type HubExtensionFactory } from './extensions.ts'
import { usage } from './usage/server.ts'

function parseJson<T>(raw: string | null | undefined): T | null {
  try {
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

// File ids in a list of attachments.
function fileIds(list: unknown): string[] {
  return Array.isArray(list) ? list.flatMap((a: { id?: unknown } | null) => (typeof a?.id === 'string' ? [a.id] : [])) : []
}

// The files a message holds, from its attachments column. One the hub could not fetch is none: its id is the sender's word.
function attachmentIdsOf(raw: string | null | undefined): string[] {
  const list = parseJson<unknown>(raw)
  return Array.isArray(list) ? fileIds(list.filter((a) => a && hasCopy(a))) : []
}

// File ids in a forward's message_snapshots, as the API gives them or from the message's extra column.
function snapshotIds(snapshots: unknown): string[] {
  return Array.isArray(snapshots) ? snapshots.flatMap((s: { message?: { attachments?: unknown } } | null) => fileIds(s?.message?.attachments)) : []
}
function snapshotFiles(extra: string | null | undefined): string[] {
  return snapshotIds(parseJson<{ message_snapshots?: unknown }>(extra)?.message_snapshots)
}

// Whether a message covers this file: among its own, or among those of what it forwards.
function covers(m: { attachments: string; components: string; extra: string | null }, id: string) {
  const forwarded = parseJson<{ message_snapshots?: unknown }>(m.extra)?.message_snapshots
  const holders = [{ attachments: parseJson(m.attachments), components: parseJson(m.components) }, ...(Array.isArray(forwarded) ? forwarded.map((s: { message?: object } | null) => s?.message ?? {}) : [])] as Array<{ attachments?: FileMark[]; components?: unknown }>
  return holders.some((h) => Array.isArray(h.attachments) && listedFiles(h).some((a) => a?.id === id && spoilerFile(a)))
}

// Constant time, whatever the lengths.
function sameSecret(a: string, b: string) {
  return crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest())
}

// What tells which files a message gives its readers.
const FILES = { id: true, attachments: true, components: true, extra: true, messageReference: true, channel: { select: { guildId: true } } } as const

const DEBUG = Boolean(process.env['VOCORUM_DEBUG'])
// How long after the hub starts a bot may still be on its way back: discord.js may wait 6.5 s before it
// identifies again (gateway.ts, IDENTIFY_TIMEOUT_MS).
const BOTS_BACK_MS = 15_000
// From the end of a start to what it reads ahead: time for the devices that are back to be let in.
const LET_IN_MS = 60
// How often what cannot be made again is copied (last-good.ts), where it has changed.
const KEEP_MS = 3_600_000
// A stop: how long requests in flight have to be answered, and sockets to answer their close frame.
// A restart's last call (lastCall): how long uploads that are arriving get to finish, at most.
export const LAST_CALL_MS = 60_000
const DRAIN_MS = 2_000
const GRACE_MS = 500

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost'])

// What an unknown Tailscale account may call: the sign-in state and pairing.
const FIRST_PAIRING = new Set(['/client/auth/status', '/client/auth/register/options', '/client/auth/register/verify', '/client/auth/app/register'])

export function assertLoopback(host: string) {
  if (!LOOPBACK.has(host)) throw new Error(`The hub only binds loopback (got "${host}"). Expose it with tailscale serve.`)
}

export type HubOptions = {
  paths: HubPaths
  config: HubConfig
  /** What the last hub left (carried.ts), where its file was picked up before this hub was made. */
  left?: Left | null
  /** How long what the last hub knew stands for a bot that does not come back (tests). */
  holdMs?: number
  /** How long a silent computer is believed (thread-activity.ts; tests). */
  silence?: { quiet: number; gone: number }
  /** Whether other computers are on (computer-state.ts), and how soon it is asked (tests). */
  looksOver?: LooksOver
  looksOverMs?: number
  // Defaults to config.port. Tests pass 0.
  port?: number
  host?: string
  // Built PWA (vite build output). Default: hub/web/dist.
  webDir?: string
  // Built-in extensions (the usage counts and src/extensions.ts by default; tests pass their own).
  extensions?: HubExtensionFactory[]
  // Web Push: VAPID contact and which endpoints may be called (tests use a local one).
  push?: { subject?: string; allowEndpoint?: (url: URL) => boolean; thinkingTtlMs?: number; appleHosts?: Record<AppleService, string>; answerMs?: number }
  // How long a bot's gateway connection may take to identify. Default: the twin's (tests pass less).
  gatewayIdentifyTimeoutMs?: number
  // What ends the agents here once another computer has the hub (moved.ts). Tests: a stand-in.
  stepsBack?: (restart: boolean) => Promise<unknown>
  // What is started for the hub's own device in Tailscale (tests: a stand-in).
  ownWayProgram?: (root: string) => Promise<string[]>
}

// Carries something a proxy or tunnel adds: it came from elsewhere, whatever its address says.
const proxied = (req: http.IncomingMessage) => Object.keys(req.headers).some((name) => /^(tailscale-|x-forwarded-|x-real-ip$|forwarded$|via$|cf-|true-client-ip$)/.test(name))

export class Hub {
  readonly twin: DigitalDiscord
  readonly store: HubStore
  // The Dock mailbox (dock.ts), only with VOCORUM_DOCK=1 while Dock is being built and before the trial.
  dock: DockStore | null = null
  // Its own listener for the other hubs, loopback only (dock-listener.ts); VOCORUM_DOCK_PORT, or any free port.
  dockListener: DockListener | null = null
  private dockSweep: NodeJS.Timeout | null = null
  private dockRetry: NodeJS.Timeout | null = null
  readonly auth: HubAuth
  readonly attachments: AttachmentStore
  readonly boards: WorkspaceBoards
  readonly queues: AgentQueues
  readonly computerStates: ComputerStates
  readonly sleep: SleepWatch
  readonly inbox: Inbox
  readonly writers: Writers
  readonly merged: Merged
  readonly files: MessageFiles
  readonly events: ClientEvents
  readonly counts: ThreadCounts
  readonly privateListener: PrivateListener | null
  /** This hub as a device of its own in Tailscale: off until its owner asks for it. */
  readonly ownWay: OwnWay
  readonly search: SearchIndex
  readonly sessions: Sessions
  readonly presence: Presence
  readonly iconNumbers: IconNumbers
  readonly notifications: Notifications
  private unobserveForwards: (() => void) | undefined
  readonly settings: Settings
  readonly access: Access
  readonly guests: Guests
  readonly friends: Friends
  readonly shares: Shares
  readonly views: GuestViews
  readonly members: Members
  readonly requests: Requests
  readonly daysThere: DaysThere
  readonly dms: DirectMessages
  readonly dmCalls: DmCalls
  readonly voice: VoiceRooms
  readonly schedules: Schedules
  readonly waitingSends: WaitingSends
  readonly vault: Vault
  readonly secretAsks: SecretAsks
  readonly questions: Questions
  readonly discordCopy: DiscordCopySwitch
  readonly fixtures: Fixtures
  readonly linkPreviews: LinkPreviews
  readonly telemetry: Telemetry
  readonly apps: AppReleases
  readonly friendApps: FriendReleases
  readonly routines: Routines
  readonly fullAccess: FullAccess
  readonly addComputer: AddComputer
  readonly localAccess: LocalAccessRoutes
  extensions: HubExtension[]
  readonly machineIcons: MachineIconStore
  readonly discordServers: DiscordServers
  private readonly catchUp: CatchUp
  private readonly goesOn: GoesOn
  readonly modelCatalogues: ModelCatalogues
  readonly mirror: Mirror
  readonly community: Community
  readonly updates: Updates
  readonly agentUpdate: AgentUpdate
  private readonly agentCertificates: AgentCertificates
  readonly voiceNotes: VoiceNotes
  readonly nightCopies: NightCopies
  readonly bringBack: BringBack
  private portWatch: NodeJS.Timeout | null = null
  private readonly unwatch: Array<() => void> = []
  readonly uiBundles: UiBundles
  // null: the owner's own signer writes the screens of the apps.
  readonly friendPages: FriendPages | null
  readonly liveRuns: LiveRuns
  readonly jobs: Jobs
  readonly gone = new GoneComputers(this)
  readonly carried: Carried
  readonly copyAlarm = new CopyAlarm(this)
  readonly goneChats = new GoneChats(this)
  readonly stepUp: StepUp
  readonly terminal: Terminal
  readonly machineLive: MachineLive
  readonly threadSteps: ThreadStepsReader
  readonly soon: AgentSoon
  readonly threadBackground: ThreadBackgroundReader
  readonly machineProjects: MachineProjects
  readonly channelAgents: ChannelAgents
  readonly channelCoordinator = new ChannelCoordinator(this)
  readonly agentChats = new AgentChats(this)
  readonly threadNames: ThreadNames
  readonly threadReading: ThreadReading
  passes: Passes
  readonly workspace: WorkspaceItems
  readonly planUsage: PlanUsage
  readonly today: Today
  readonly asks: Asks
  readonly api: ClientApi
  readonly attempts = new Attempts(() => this.store)
  private readonly adminToken: string
  // Registered token key -> machine.
  private activeBotTokens = new Map<string, string>()
  /** The servers a computer is in, connected or away. The Talk bot is in every one and answers no message. */
  attended?: ReadonlySet<string>
  private listeningAt = 0
  private warming: NodeJS.Timeout | undefined
  private charge: Charge | SteppedBack | Holding | null = null
  private moves: Moves | null = null
  private unguard: (() => void) | null = null

  /**
   * The bot a press or a command in this chat is for, on its way back after the hub started, is waited for:
   * bots connect again a few seconds after the app does, and an interaction is not kept for a bot that is away.
   */
  async botBack(channelId: string) {
    const until = this.listeningAt + BOTS_BACK_MS
    if (Date.now() >= until) return
    const { machine } = await this.inbox.machineIn(channelId)
    const back = () => {
      const connected = this.twin.connectedGatewayTokens()
      return machine ? [...this.queues.tokensOf(machine.toLowerCase(), this.activeBotTokens)].some((token) => connected.has(token)) : connected.size > 0
    }
    while (!back() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50))
  }
  // Connected bot tokens (by key) and their machine.
  get botTokens(): ReadonlyMap<string, string> {
    return this.activeBotTokens
  }
  readonly siteRelay: WorkspaceRelay
  // Bot token -> its own bot user, for machines that have one.
  private botUsers = new Map<string, string>()
  // The connected gateway tokens of a bot with its own user, for what is meant for it alone.
  botTokensOf(userId: string): string[] {
    return [...this.botUsers].filter(([token, user]) => user === userId && this.activeBotTokens.has(token)).map(([token]) => token)
  }
  // The bots with their own user in this voice room now, by their gateway token.
  botTokensIn(channelId: string): Set<string> {
    return new Set(this.twin.voiceStates().filter((s) => s.channel_id === channelId).flatMap((s) => this.botTokensOf(s.user_id)))
  }
  // The hub's guilds (spaces), primary first. Refreshed on start and reload.
  guilds: GuildRow[] = []
  private pendingHomeId?: string
  private get trustConfig() {
    return { ...this.options.config, pendingHomeId: this.pendingHomeId }
  }

  constructor(readonly options: HubOptions) {
    const { paths, config } = options
    const host = options.host ?? '127.0.0.1'
    assertLoopback(host)
    this.store = new HubStore(`file:${paths.hubDb}`, () => this.trustConfig)
    this.boards = new WorkspaceBoards(this)
    this.queues = new AgentQueues(this)
    this.computerStates = new ComputerStates(this)
    this.sleep = new SleepWatch(this.options.paths)
    this.inbox = new Inbox(this)
    this.writers = new Writers(this)
    this.merged = new Merged(this)
    this.files = new MessageFiles(this)
    this.adminToken = readSecret(paths.adminToken)
    this.attachments = new AttachmentStore(paths.attachments, readSecret(paths.signingKey), this.store, () => this.attachmentBaseUrl)
    this.attachments.carried = async (id) => (await this.files.naming(id)).length > 0
    this.auth = new HubAuth(this.store, {
      tailscaleLogins: () => this.logins,
      allowedOrigins: () => this.allowedOrigins,
      localOpen: (req) => this.localOpen(req),
      guest: (userId) => this.guests.is(userId),
      comesIn: (guildId, codeHash, enrol) => this.members.comesIn(guildId, codeHash, enrol),
      view: (pass, device) => this.views.as(pass, device),
      rpName: 'Vocorum',
    })
    const webDir = options.webDir ?? path.resolve(import.meta.dirname, '../web/dist')
    this.twin = new DigitalDiscord({
      listenAt,
      dbUrl: `file:${paths.twinDb}`,
      port: options.port ?? config.port,
      host,
      gatewayProxy: true,
      // Voice channels: bots join through the twin's voice server; people through /client/voice.
      voice: { openssl: tool('openssl') },
      gatewayIdentifyTimeoutMs: options.gatewayIdentifyTimeoutMs,
      // Bot secrets are stored hashed; the twin looks clients up by this key.
      gatewayClientKey: botTokenKey,
      // A person's message to an agent waits for its bot's answer (inbox.ts).
      obligations: { owner: (message) => this.inbox.owner(message), machineOf: (key) => this.inbox.machineOf(key), given: (obligation) => this.inbox.given(obligation) },
      // What bots see as a member's permissions in interactions: the hub's own answer.
      memberPermissions: async (userId, channelId) => String(await this.access.channel(userId, channelId)),
      // Direct messages reach only the bot of the machine they were opened with.
      directAudience: (channelId) => this.dms.audience(channelId),
      fixedRole: decidesAgents,
      rolePermissions: botMayPermit,
      // A guest only reads: nothing of his reaches an agent, whichever way it was done (guests.ts).
      unheard: (userId) => this.guests.is(userId),
      // Never used by a bot: every machine gets its own clientId:secret. A
      // random value keeps the default fake token from being accepted.
      botToken: `${generateSnowflake()}.hub.${readSecret(paths.signingKey).slice(0, 8)}`,
      botUser: { id: config.botUserId, username: config.botUsername },
      guild: { id: config.guildId, name: config.guildName, ownerId: config.ownerUserId },
      channels: [{ name: 'general', type: ChannelType.GuildText }],
      users: [{ id: config.ownerUserId, username: config.ownerUsername }],
      ...(config.publicUrl && { gatewayUrlOverride: `${config.publicUrl.replace(/^http/, 'ws')}/gateway` }),
      storeAttachment: async (file) => {
        const saved = await this.attachments.save({ ...file, uploadedBy: 'bot' })
        return { url: saved.url, size: saved.size, width: saved.width, height: saved.height }
      },
      extension: {
        channelMessage: async (input, write) => {
          const machine = this.activeBotTokens.get(input.clientKey)
          await this.inbox.refuseSend(input, machine)
          // What another computer's agent sent there does not make the chat that computer's.
          if (!envelopeSource(input.embeds ?? '')) await this.sessions.posted(input.channelId, machine)
          return write()
        },
        threadStarted: async ({ clientKey, threadId }) => this.threadReading.started(threadId, this.activeBotTokens.get(clientKey)),
        messageWriter: async ({ clientKey, channelId, content, embeds }) => {
          const machine = this.activeBotTokens.get(clientKey)
          // A message never fails for the sake of a name.
          return machine ? this.writers.of({ machine, channelId, content, embeds }).catch((error) => { console.error('[writer]', error); return null }) : null
        },
        channelMessageDelete: async (input, remove) => {
          const answer = await remove()
          await this.store.deletedHere([input.messageId])
          return answer
        },
        beforeChannelDelete: (channelId) => this.workspace.mail.refuseWhileOnItsWay(channelId),
        channelDeletedHere: (channelId, guildId) => this.store.channelDeletedHere(channelId, guildId),
        // A queue action goes to the bot of the machine whose list it is (agent-queues.ts).
        interactionAudience: async ({ channelId, customId }) => {
          const queue = this.queues.clickAudience(channelId, customId)
          if (queue) return this.queues.tokensOf(queue, this.activeBotTokens)
          // A Workspace page's action: to the machine that published the item, or to nobody.
          const page = this.workspace.clickAudience(channelId, customId)
          if (page !== undefined) return page === null ? new Set<string>() : this.queues.tokensOf(page, this.activeBotTokens)
          // Resume after a failed run: to the machine whose thread it is, when the hub knows it.
          const runs = customId?.startsWith(RESUME) ? this.sessions.summaryOf(channelId)?.machine : null
          if (runs) return this.queues.tokensOf(runs.toLowerCase(), this.activeBotTokens)
          return null
        },
        apiRoute: async ({ clientKey, authorId, method, pathname, body }) => {
          // A machine bot with its own user sets its picture (discord.js client.user.setAvatar).
          if (method === 'PATCH' && /^\/api\/v10\/users\/(?:@|%40)me$/i.test(pathname)) {
            if (this.botUsers.get(clientKey) !== authorId) return Response.json({ message: 'Only a machine bot with its own user can change it', code: 50001 }, { status: 403 })
            try {
              return Response.json(await this.settings.setBotAvatar(authorId, JSON.parse((await body(8 * 1024 * 1024)).toString('utf8') || '{}')))
            } catch (error) {
              if (error instanceof HttpError) return Response.json({ message: error.message, code: 50035 }, { status: error.status })
              if (error instanceof SyntaxError) return Response.json({ message: 'Invalid JSON', code: 50109 }, { status: 400 })
              throw error
            }
          }
          return null
        },
        privateReply: (userId, message, removed) => {
          const { id, channel_id } = message
          this.events.send(removed ? 'PRIVATE_REPLY_DELETE' : 'PRIVATE_REPLY', removed ? { id, channel_id } : message, { userId, channelId: channel_id })
        },
        // Only our own names reach anything, so a page that rebinds its DNS name to this address gets nowhere.
        accept: (req) => this.allowedHost(req.headers.host),
        // A bot gets the gateway on the listener it reached us through: loopback stays plain, the private listener is TLS.
        gatewayUrl: (host) => this.gatewayUrlFor(host),
        reworded: (host) => this.rewordedFor(host),
        handle: (req, res) => void this.handle(req, res),
        alsoOwns: new Set(['/api/transcribe', '/api/onboarding/status']),
        upgrade: (req, socket, head) => this.upgrade(req, socket, head),
      },
    })
    this.events = new ClientEvents(this)
    this.counts = new ThreadCounts(this)
    this.daysThere = new DaysThere(this)
    this.sessions = new Sessions(this, (event, data) => {
      // Session state belongs to its thread; machine health and services to the hub's owner.
      const state = data as { id: string; removed?: boolean }
      const sent = event === 'SESSION_STATE' && !state.removed ? { ...(data as SessionSummary), server_time_ms: Date.now() } : data
      const audience: Audience =
        event === 'SESSION_STATE'
          ? state.removed
            ? { channelId: state.id }
            : { channelId: state.id, shape: async (userId) => ((await this.access.can(userId, state.id, P.READ_MESSAGE_HISTORY)) ? sent : withoutWords(sent as SessionSummary)) }
          : event === 'SESSION_LINKS'
            ? { shape: async (userId) => (this.access.isHubOwner(userId) ? data : this.sessions.links.counts(await this.access.view(userId))) }
            : { hubOwner: true }
      if (event === 'SERVICES') {
        // The list changes often (a unit starts, a timer moves on) and is large: a window that said
        // it takes the change alone gets SERVICES_CHANGED {changed, removed}; the rest get the list.
        // One that shows no services says so too (services-still), and hears only of news.
        const { services, changed, removed, replicas, news = changed } = data as { services: unknown[]; changed: unknown[]; removed: string[]; replicas?: unknown; news?: unknown[] | null }
        this.events.send('SERVICES_CHANGED', { changed, removed, replicas }, { hubOwner: true, takes: 'services-delta', lacks: 'services-still' })
        if (news) this.events.send('SERVICES_CHANGED', { changed: news, removed, replicas }, { hubOwner: true, takes: 'services-still' })
        this.events.send('SERVICES', { services, replicas }, { hubOwner: true, lacks: 'services-delta' })
      } else this.events.send(event, sent, audience)
      if (event === 'SESSION_STATE') void this.threadNames.sessionChanged(state.id).catch((error) => console.error('[thread-names]', error))
      this.notifications.hubEvent(event, data)
    })
    this.presence = new Presence(this)
    this.iconNumbers = new IconNumbers(this)
    this.notifications = new Notifications(this, paths.vapid, { ...options.push, appleDir: paths.applePush })
    this.settings = new Settings(this)
    this.access = new Access(this)
    this.guests = new Guests(this)
    this.friends = new Friends(this)
    this.shares = new Shares(this)
    this.views = new GuestViews(this)
    this.members = new Members(this)
    this.requests = new Requests(this)
    this.dms = new DirectMessages(this)
    this.dmCalls = new DmCalls(this)
    this.voice = new VoiceRooms(this)
    this.schedules = new Schedules(this)
    this.waitingSends = new WaitingSends(this)
    this.vault = new Vault(this)
    this.secretAsks = new SecretAsks(this)
    this.questions = new Questions(this)
    this.passes = new Passes(this)
    this.discordCopy = new DiscordCopySwitch(this)
    this.fixtures = new Fixtures(this)
    this.linkPreviews = new LinkPreviews(this)
    this.telemetry = new Telemetry(this)
    this.apps = new AppReleases(paths.apps)
    this.routines = new Routines(this)
    this.fullAccess = new FullAccess(this)
    this.addComputer = new AddComputer(this)
    this.localAccess = new LocalAccessRoutes(this)
    this.machineIcons = new MachineIconStore(this)
    this.discordServers = new DiscordServers(this)
    this.catchUp = new CatchUp(this.options.paths)
    findsFfmpeg(this.options.paths)
    this.goesOn = new GoesOn([
      { name: 'agent', look: () => connectStands(this.options.paths), go: () => startConnect(this.options.paths, path.resolve(import.meta.dirname, '..'), { again: true }) },
      { name: 'discord', look: () => moveStands(this.options.paths), go: () => moveGoesOn(this.options.paths) },
      { name: 'talk', look: () => talkStands(this.options.paths), go: () => talkGoesOn(this.options.paths, this.store) },
      // Only where it is not part of the one below.
      { name: 'voice notes', look: () => this.voiceNotes.stands(), go: () => this.voiceNotes.goesOn() },
      { name: 'ffmpeg', look: () => ffmpegStands(this.options.paths), go: () => ffmpegGoesOn(this.options.paths) },
    ])
    this.modelCatalogues = new ModelCatalogues(this)
    this.mirror = new Mirror(this)
    this.community = new Community(this)
    this.updates = new Updates(this)
    this.friendApps = new FriendReleases(this.apps, paths.apps, this.updates.publisher)
    this.agentUpdate = new AgentUpdate(this)
    this.agentCertificates = new AgentCertificates(this)
    this.voiceNotes = new VoiceNotes(this)
    this.nightCopies = new NightCopies(this)
    this.bringBack = new BringBack(this)
    this.liveRuns = new LiveRuns(this)
    this.jobs = new Jobs(this)
    this.carried = new Carried(this, options.holdMs)
    this.stepUp = new StepUp(this)
    this.terminal = new Terminal(this)
    this.machineLive = new MachineLive(this)
    this.threadSteps = new ThreadStepsReader(this)
    this.soon = new AgentSoon(this)
    this.threadBackground = new ThreadBackgroundReader(this)
    this.machineProjects = new MachineProjects(this)
    this.channelAgents = new ChannelAgents(this)
    this.threadNames = new ThreadNames(this)
    this.threadReading = new ThreadReading(this)
    this.workspace = new WorkspaceItems(this)
    this.siteRelay = new WorkspaceRelay(this)
    this.workspace.sites.relay = this.siteRelay
    this.planUsage = new PlanUsage(this)
    this.today = new Today(this)
    this.asks = new Asks(this)
    const ownBundles = process.env['VOCORUM_UI_BUNDLES'] || options.config.uiBundles || null
    this.friendPages = ownBundles ? null : new FriendPages(paths.appPages, this.updates.publisher)
    this.uiBundles = new UiBundles(this, ownBundles ?? paths.appPages, ownBundles ? undefined : () => this.updates.runs())
    this.api = new ClientApi(this, webDir)
    this.search = new SearchIndex(this)
    this.extensions = []
    for (const make of options.extensions ?? [usage(), ...extensions]) {
      try {
        this.extensions.push(make(this))
      } catch (error) {
        console.error('[extension] could not be made; skipped:', error)
      }
    }
    this.ownWay = new OwnWay(paths, config, options.ownWayProgram)
    this.ownWay.certified = (one) => void this.privateListener?.trust(one).catch((error) => console.error('[own way] its certificate:', error))
    this.ownWay.quiet = () => this.lastCall(undefined, true).then(({ left, calls }) => !left && !calls)
    this.ownWay.ending = (at) => void this.notifications.tellOwner({ title: 'Sign in to Tailscale again', body: `By ${dayOf(at)}, or your devices lose this hub.`, tag: 'tailscale', url: '/#/settings/health' }, () => this.ownWay.ends() === at).catch((error) => console.error('[own way] its end was not told:', error))
    this.privateListener = config.privateListener
      ? new PrivateListener(config.privateListener, paths.ca, {
          attach: (server) => this.twin.attachServer(server),
          own: this.ownWay,
          tailscaleLogins: () => this.logins,
          installers: async (code, peer) => ((await this.auth.pairingCodeValid(code, peer)) ? this.apps.installers() : null),
          downloads: () => this.apps.downloads(),
          addPage: (userAgent) => this.addComputer.page(userAgent),
          forGuest: async (code) => { const userId = (await this.store.findPairing(code))?.userId; return Boolean(userId && userId !== config.ownerUserId) },
          sendInstaller: (req, res, file) => {
            const found = this.apps.installerFile(file)
            if (found) sendDownload(req, res, found, file)
            return Boolean(found)
          },
        })
      : null
  }

  get port() {
    return this.twin.port
  }

  get localUrl() {
    return `http://127.0.0.1:${this.port}`
  }

  get attachmentBaseUrl() {
    return this.options.config.publicUrl ?? this.localUrl
  }

  // Attachment URLs inside messages are absolute (Kimaki fetches them). The
  // PWA gets them relative so they work from any origin the hub is served on.
  relativize(json: string): string {
    let out = json
    for (const base of this.ownAddresses()) out = out.split(`${base}/attachments/`).join('/attachments/')
    return out
  }

  /** What `relativize` takes off. */
  ownAddresses(): string[] {
    return [...new Set([this.localUrl, `http://127.0.0.1:${this.options.config.port}`, this.options.config.publicUrl])].filter((base) => base !== undefined && base !== '') as string[]
  }

  // Host headers the hub answers: loopback on its port, the public URL, and the private listener's names and address.
  allowedHost(host: string | undefined) {
    if (!host) return false
    const hosts = new Set([`127.0.0.1:${this.port}`, `localhost:${this.port}`, `[::1]:${this.port}`])
    if (this.options.config.publicUrl) {
      const url = new URL(this.options.config.publicUrl)
      hosts.add(url.host.toLowerCase())
      if (!url.port) hosts.add(`${url.hostname}:${url.protocol === 'https:' ? 443 : 80}`.toLowerCase())
    }
    const listener = this.privateListener
    if (listener) {
      for (const origin of listener.appOrigins) hosts.add(new URL(origin).host)
      const address = listener.config.address.includes(':') ? `[${listener.config.address}]` : listener.config.address
      for (const name of [...listener.config.names, address]) {
        hosts.add(`${name}:${listener.port}`.toLowerCase())
        // Browsers leave the default port out of Host.
        if (listener.port === 443) hosts.add(name.toLowerCase())
      }
    }
    return hosts.has(host.toLowerCase())
  }

  // The hub's own device in Tailscale has an address that no program on this computer reaches: a bot here gets files over loopback.
  private rewordedFor(host: string | undefined) {
    const { publicUrl, privateListener } = this.options.config
    if (!privateListener?.own || !publicUrl || ![`127.0.0.1:${this.port}`, `localhost:${this.port}`, `[::1]:${this.port}`].includes(host?.toLowerCase() ?? '')) return null
    return (json: string) => json.split(`${publicUrl}/attachments/`).join(`http://${host}/attachments/`)
  }

  gatewayUrlFor(host: string | undefined) {
    if (!host || !this.allowedHost(host)) return undefined
    const name = host.toLowerCase()
    if ([`127.0.0.1:${this.port}`, `localhost:${this.port}`, `[::1]:${this.port}`].includes(name)) return `ws://${host}/gateway`
    if (this.options.config.publicUrl && new URL(this.options.config.publicUrl).host === name) return undefined
    return `wss://${host}/gateway`
  }

  get allowedOrigins() {
    const origins = [`http://localhost:${this.port}`]
    if (this.options.config.publicUrl) origins.push(new URL(this.options.config.publicUrl).origin)
    if (this.privateListener) origins.push(...this.privateListener.appOrigins)
    return origins
  }

  get guildIds() {
    return new Set(this.guilds.map((g) => g.id))
  }

  async start() {
    // The folder is this hub's before anything in it is touched (folder-owner.ts): what asks whether
    // a hub runs here finds it while its port is still closed, and a second hub stops here.
    holdFolder(this.options.paths)
    const left = this.options.left === undefined ? pickUp(this.options.paths) : this.options.left
    fs.mkdirSync(this.options.paths.attachments, { recursive: true, mode: 0o700 })
    // With VOCORUM_DEBUG=1, how long each start step took (remote machines wait for the last one).
    const timed = async (name: string, step: () => unknown) => {
      const began = performance.now()
      await step()
      if (process.env['VOCORUM_DEBUG'] === '1') console.log(`[start] ${name} ${Math.round(performance.now() - began)} ms, rss ${Math.round(process.memoryUsage().rss / 1048576)} MB`)
    }
    if (DEBUG) this.unwatch.push(watchLoop(), watchFlushes())
    this.privateListener?.prepareAhead()
    await timed('store', async () => {
      await this.store.migrate()
      await this.store.migrateOwnerData(this.options.config.ownerUserId)
      await this.guests.load()
      await this.friends.load()
      await this.boards.init()
      await this.queues.init()
      await this.inbox.init()
      await this.threadNames.start()
      await this.workspace.init()
      await this.planUsage.init()
      await this.jobs.init()
    })
    // A hub started on a copy of the data (rehearsal.ts) must not send his mail.
    if (process.env['VOCORUM_DOCK'] === '1' && !rehearsal()) await timed('dock', () => this.openDock())
    const settled = this.updates.settle()
    // The port opens further down, once the hub knows its bots, devices and sign-ins: before that it
    // could only refuse them, and a refusal is final to an app's outbox (what was typed is dropped)
    // and to discord.js (4004: the agent's bot stays offline). A closed port is tried again by both.
    notBefore(versionDate(this.options.paths))
    await timed('twin', () => this.twin.prepare())
    // Receipts of sends were kept in the hub's own database before they were written with the
    // message: those made then, or by an older version this hub went back to for a while, count.
    await timed('receipts', () => this.twin.adoptReceipts(this.store.receiptsNotIn(this.options.paths.twinDb)))
    await timed('names of threads', () => this.threadNames.missed())
    await this.channelAgents.start()
    await this.agentChats.start()
    await this.queues.start()
    // The file index is made here; messages from before it are read in the background.
    await timed('file index', () => this.files.init())
    void this.files.fill()
    await timed('direct messages', () => this.dms.start())
    await timed('calls left open', () => this.dmCalls.start())
    await timed('boards as documents', () => this.boards.documents())
    // Before the port opens: no list is sent before the hub knows what to leave out of it.
    await timed('test fixtures', () => this.fixtures.start())
    await this.routines.start()
    const leaving = await this.store.guildsLeaving()
    await timed('guilds, bots, logins', async () => {
      for (const g of leaving) await this.guildGoes(g.id, g.chats, g.threads, g.messages)
      await this.syncGuilds()
      await this.syncBots()
      await this.members.missed()
      await this.refreshLogins()
      await this.fullAccess.start()
      await this.addComputer.start()
      this.store.deviceListeners.add(() => this.settings.elsewhere.devicesChanged())
    })
    this.events.start()
    // Counts stored before their writes and removals kept them exact are set from rows, once each.
    void this.counts.recount().then((fixed) => { if (fixed.length) console.log(`[thread counts] recounted ${fixed.length} thread(s)`) })
      .catch((error) => console.error('[thread counts] recount', error))
    await timed('voice', () => this.voice.start())
    // During an update's switch, said on the disk first (switch-fence.ts): until a hub opens its
    // port nothing can have been taken in, and a failed switch may then be undone. If it cannot be
    // said, the port stays closed and the start fails.
    const taken = Charge.of(this.options.paths)
    if (!taken) this.moves = new Moves(this.options.paths, this.options.config, this.options.stepsBack ?? ((restart) => this.stepBack(restart)))
    const charge = this.charge = taken ?? await this.moves!.look()
    this.unguard = charge?.guard() ?? null
    this.carried.take(left)
    // Whoever comes back from an update asks at once what runs now, and for its screens.
    await timed('update', () => settled)
    this.uiBundles.start()
    await timed('port', () => (portOpening(this.options.paths), this.twin.listen()))
    this.listeningAt = Date.now()
    // Without it the rest would write, and tell others. He can read meanwhile.
    // Its devices come to read, and hear where the hub is. The rest never starts.
    if (this.moves && charge) await timed('private listener', () => this.privateListener?.start())
    if (charge) await timed('permission to write', () => charge.permitted())
    void this.store.receiptsTaken().catch((error) => console.error('[hub] receipts are compared again at the next start:', error))
    await this.dmCalls.endLeftOpen()
    await timed('days there', () => this.daysThere.start())
    await timed('gone chats', () => this.goneChats.start())
    await timed('sessions', () => this.sessions.start())
    void this.computerStates.start()
    void this.sleep.start()
    await this.threadReading.start()
    await timed('search', () => this.search.start())
    await timed('presence', () => this.presence.start())
    await this.notifications.start()
    await this.workspace.calls.start()
    await this.iconNumbers.start()
    await timed('link previews', () => this.linkPreviews.start())
    await timed('telemetry', () => this.telemetry.start())
    this.unobserveForwards = this.twin.observeDispatches((event, data) => {
      if (event === 'MESSAGE_CREATE') void this.noteForward(data as Parameters<Hub['noteForward']>[0]).catch((error) => console.error('[forwards]', error))
      if (event === 'MESSAGE_CREATE') void reopenOnMessage(this.twin, data as Parameters<typeof reopenOnMessage>[1]).catch((error) => console.error('[threads]', error))
    })
    // A message taken in before the last stop and never given out (the hub stopped in between) is
    // given now: everything that listens for messages does by this line, and an agent that is not
    // back yet has it kept for its return.
    await timed('messages owed', async () => {
      const owed = await this.twin.announceOwed()
      if (owed) console.log(`[hub] ${owed} message${owed === 1 ? '' : 's'} taken before the last stop given out now`)
    })
    void this.community.forgetNeverCame().catch((error) => console.error('[people]', error))
    this.updates.start()
    this.agentUpdate.start()
    void startsWithComputer(this.options.paths).catch((error: Error) => console.error('[start]', error.message))
    void othersStay(this.options.paths).catch((error: Error) => console.error('[memory]', error.message))
    this.voiceNotes.start()
    this.nightCopies.start()
    this.portWatch = watchPort(this.options.paths)
    this.liveRuns.start()
    // Voice notes recorded before Discord's loudness scale get its waveform, once (voice-waveforms.ts).
    void rebuildOldWaveforms(this).catch((error) => console.error('[voice]', error))
    await timed('private listener', () => this.privateListener?.start())
    // It may have made a certificate. And now and then while it runs: what was chosen or changed since.
    keep(this.options.paths)
    this.unwatch.push(((each) => () => clearInterval(each))(setInterval(() => keep(this.options.paths), KEEP_MS).unref()))
    // Without the net it comes later by itself: the hub does not wait for it.
    if (this.options.config.privateListener?.own) void this.ownWay.start()
    // After it: it may have made a new certificate.
    void this.agentCertificates.start().catch((error) => console.error('[agents]', error))
    await timed('workspace sites', () => this.workspace.sites.start())
    closeOthers()
    await timed('workspace pages', () => this.workspace.pages.start())
    await timed('schedules', () => this.schedules.start())
    this.catchUp.start()
    this.goesOn.start()
    await timed('vault', () => this.vault.start())
    await timed('secret asks', () => this.secretAsks.start())
    await timed('questions', () => this.questions.start())
    // Beside the rest: trying the lock takes a moment.
    void this.friends.start().catch((error) => console.error('[connect]', error))
    void this.passes.start().then(() => Promise.all([...this.gone.names].map((name) => this.passes.computerGone(name)))).catch((error) => console.error('[passes]', error))
    await timed('discord copy', () => this.discordCopy.start())
    await timed('jobs', () => this.jobs.start())
    // Each of them has its tables by now, also on a hub from before them.
    await timed('computers removed', () => this.gone.end())
    for (const g of leaving) await this.guildGone(g.id, g.chats, g.threads)
    await timed('copy alarm', () => this.copyAlarm.start())
    await timed('terminal', () => this.terminal.start())
    await timed('waiting sends', () => this.waitingSends.start())
    this.attachments.parts.start()
    // One that fails to start is left out; the hub runs without it.
    for (const extension of [...this.extensions]) {
      try {
        await timed(`extension ${extension.id}`, () => extension.start?.())
      } catch (error) {
        console.error(`[extension ${extension.id}] did not start; skipped:`, error)
        this.extensions = this.extensions.filter((e) => e !== extension)
      }
    }
    // Only now: the computer this hub came from stops when it hears it, and here somebody answers.
    this.moves?.start((stepped) => this.goesBack(stepped))
    // Neither leaves anybody a turn for some tenths of a second, and whoever is back needs one to be let in: so they come
    // a moment later. What fails in the first is read again, and told, when he asks.
    this.warming = setTimeout(() => {
      void timed('read ahead', () => this.api.readAhead()).catch(() => {})
      void timed('session states', () => this.sessions.warm())
      void this.attachments.sizeFilms(() => !this.warming).catch((error) => console.error('[films]', error))
    }, LET_IN_MS)
  }

  // Another computer has the hub now (moved.ts): from here on it can be read, and takes nothing.
  private goesBack(stepped: SteppedBack) {
    this.charge = stepped
    this.unguard = stepped.guard()
  }

  private async stepBack(restart: boolean) {
    const { detach } = await import('./discord/local.ts'), { keptByService } = await import('./setup.ts')
    await detach(this.options.paths, 'stepped-back', ['stepped-back', ...(restart ? ['--restart'] : [])], { unit: await keptByService(this.options.paths) })
  }

  // Before a restart, called by what restarts the hub (setup.ts restartHub, POST /admin/last-call):
  // the uploads being received get to finish, while everything else is served as before. An
  // upload is a body from a sender the hub has checked (knownSender); anyone else's holds nothing. A stop
  // cuts a request after two seconds, which is enough for an answer and not for a video from a
  // phone. Bounded: an upload that takes longer is cut by the stop, and its sender sends again.
  // `calls`: an update asks whether anyone is in a call, a voice room or a talk (VoiceRooms.holding), which a
  // restart cuts; that is waited for as well, and whoever is still in one is told in the answer. `hand`: nobody is, but
  // somebody has the app in hand again (Updates.handCame). That counts as one of them, and is not waited for here.
  async lastCall(withinMs = LAST_CALL_MS, calls = false, door = false): Promise<{ waited_ms: number; left: number; calls: number; hand: boolean; held: number }> {
    const started = performance.now()
    const ms = Math.max(0, Math.min(withinMs, LAST_CALL_MS))
    // Both waits share the one time: who asks waits no longer, and takes no answer for "no calls".
    const rest = () => Math.max(0, ms - (performance.now() - started))
    while (calls && this.voice.holding() && rest() > 0) await new Promise((r) => setTimeout(r, 500))
    const last = rest()
    const left = (await Promise.all([this.twin.uploadsDone(last), this.privateListener?.uploadsDone(last) ?? 0])).reduce((sum, n) => sum + n, 0)
    const inCall = calls ? this.voice.holding() : 0, hand = calls && !inCall && (await this.updates.handCame())
    // `door`: the version that starts next takes the ports over (open-door.ts).
    const held = door && !inCall && !hand ? await holdDoors() : 0
    return { waited_ms: Math.round(performance.now() - started), left, calls: hand ? 1 : inCall, hand, held }
  }

  async stop() {
    clearTimeout(this.warming)
    this.warming = undefined
    await this.queues.noteHeard().catch((error) => console.error('[hub] when its computers were heard was not noted:', error))
    // The doors first, so a restart drops nothing it had taken in: no new connections, requests in
    // flight get DRAIN_MS to be answered, and devices and bots get a close frame (GRACE_MS to answer
    // it), all before anything a request uses is taken down. With nothing in flight this is a few
    // milliseconds. (Sockets that are cut, and requests cut half-way, read as a fault on the other
    // side: a bot drops what it was sending, an app waits its longest retry delay.)
    this.carried.leave()
    await Promise.all([this.privateListener?.pause(DRAIN_MS), this.twin.closeDoors({ drainMs: DRAIN_MS })])
    this.carried.leaveReplies()
    await Promise.all([this.events.close(GRACE_MS, { update: this.updates.installing() }), this.twin.closeDoors({ graceMs: GRACE_MS })])
    for (const extension of [...this.extensions].reverse()) {
      try {
        await extension.stop?.()
      } catch (error) {
        console.error(`[extension ${extension.id}] did not stop cleanly:`, error)
      }
    }
    this.carried.stop()
    this.catchUp.stop()
    this.goesOn.stop()
    this.schedules.stop()
    this.waitingSends.stop()
    this.uiBundles.close()
    this.liveRuns.stop()
    this.jobs.stop()
    this.questions.stop()
    await this.friends.stop()
    await this.passes.stop()
    this.workspace.mail.stop()
    this.workspace.calls.stop()
    this.copyAlarm.stop()
    this.goneChats.stop()
    this.planUsage.logins.stop()
    await this.terminal.stop()
    this.machineLive.stop()
    await this.files.stop()
    this.attachments.parts.stop()
    await this.attachments.videos.stop()
    this.siteRelay.close()
    this.workspace.pages.stop()
    this.workspace.sites.stop()
    await this.privateListener?.stop()
    await this.ownWay.stop()
    await this.search.stop()
    this.notifications.stop()
    this.iconNumbers.stop()
    this.unobserveForwards?.()
    this.linkPreviews.stop()
    this.updates.close()
    this.agentUpdate.close()
    this.agentCertificates.close()
    this.voiceNotes.close()
    await this.nightCopies.stop()
    this.bringBack.stop()
    if (this.portWatch) clearInterval(this.portWatch)
    for (const end of this.unwatch.splice(0)) end()
    this.presence.stop()
    this.fullAccess.stop()
    this.addComputer.stop()
    this.computerStates.stop()
    this.sleep.stop()
    this.sessions.stop()
    this.queues.stop()
    this.voice.stop()
    await this.dmCalls.stop()
    this.events.stop()
    await this.twin.stop()
    for (const file of [this.options.paths.twinDb, this.options.paths.hubDb]) await closeAside(file)
    // Closes twin.db: Windows cannot move or delete a file that is still open.
    await this.twin.prisma.$disconnect()
    if (this.dockSweep) clearInterval(this.dockSweep)
    if (this.dockRetry) clearInterval(this.dockRetry)
    await this.dockListener?.close()
    this.dock?.close()
    this.store.close()
    this.moves?.stop()
    this.unguard?.()
    releaseFolder(this.options.paths)
  }

  // A slow reload must never put older gateway memberships back after a downgrade.
  private reloading = Promise.resolve()
  // A mailbox that cannot be read stops the docks, never the hub. `vocorum devices revoke` runs in a process of its
  // own, so devices signed out meanwhile are swept here and in reload().
  // The listener apart: with it off (a port in use) the mailbox still serves this hub's own devices.
  private async openDock() {
    try {
      this.dock = await DockStore.open(path.join(this.options.paths.root, 'dock.db'))
      // A moment later, for the write to be there and for one frame to stand for many.
      let told: NodeJS.Timeout | null = null
      this.dock.onNews = () => {
        told ??= setTimeout(() => {
          told = null
          this.events.send('DOCK_MAIL', {}, { hubOwner: true })
        }, 50)
        told.unref()
      }
      this.dock.onAsk = () => void this.events.send('DOCK_ASK', {}, { hubOwner: true })
      await this.sweepDock()
    } catch (error) {
      this.dock?.close()
      this.dock = null
      console.warn(`vocorum: dock.db cannot be read (${String((error as Error).message)}). The docks are off.`)
      return
    }
    await this.startDockListener()
    // The 30 days of section 8: taken nonces go, and a device that took nothing for that long loses its place.
    this.dockSweep = setInterval(() => void this.dock?.sweep().catch((error: unknown) => console.warn(`vocorum: dock sweep (${String((error as Error).message)})`)), 3600_000)
    this.dockSweep.unref()
  }

  // The first port is kept: the links and the other hubs' kept addresses name it. VOCORUM_DOCK_PORT, set once he agreed
  // to a port, wins and is kept. A kept port that is taken is tried again every 10 s, never another one.
  private async startDockListener() {
    if (!this.dock || this.dockListener) return
    try {
      const docks = (await this.dock.list()).length
      const identity = await ensureDockTls(this.options.paths.root, docks === 0)
      const kept = await this.dock.listenPort()
      const said = process.env['VOCORUM_DOCK_PORT'] ? Number(process.env['VOCORUM_DOCK_PORT']) : null
      if (said !== null && kept !== null && said !== kept) console.warn(`vocorum: the dock port is now ${said}; docks made before name ${kept}`)
      const listener = new DockListener(this.dock, identity)
      await listener.listen('127.0.0.1', said ?? kept ?? 0)
      await this.dock.keepPort(listener.port, said !== null)
      this.dockListener = listener
      if (this.dockRetry) clearInterval(this.dockRetry)
      this.dockRetry = null
    } catch (error) {
      if (!this.dockRetry) {
        console.warn(`vocorum: the dock listener did not start (${String((error as Error).message)}). Nothing passes to the other hubs; tried again every 10 s.`)
        this.dockRetry = setInterval(() => void this.startDockListener(), 10_000)
        this.dockRetry.unref()
      }
    }
  }

  private async sweepDock() {
    if (!this.dock) return
    await this.dock.sweepDevices(new Set((await this.store.listDevices()).filter((d) => !d.revokedAt).map((d) => d.id)))
  }

  // A device signed out leaves its docks too. A mailbox that fails never holds up the signing out: the device is shut
  // out by then, and the sweep takes its rows later.
  async leaveDocks(device: string) {
    await this.dock?.removeDevice(device).catch((error: unknown) => console.warn(`vocorum: a signed-out device keeps its place in the docks until the next sweep (${String((error as Error).message)})`))
  }

  reload() {
    const next = this.reloading.then(() => this.applyConfig())
    this.reloading = next.catch(() => {})
    return next
  }

  private async applyConfig() {
    const fresh = loadConfig(this.options.paths)
    if (!fresh) throw new Error('Missing hub configuration')
    this.pendingHomeId = fresh.guildId
    this.options.config.adminGuildId = fresh.adminGuildId ?? null
    this.options.config.adminBotReady = fresh.adminBotReady ?? false
    if (fresh.ownerDiscordIds !== undefined) this.options.config.ownerDiscordIds = fresh.ownerDiscordIds
    this.options.config.semiTrusted = fresh.semiTrusted ?? null
    this.options.config.sharedServices = fresh.sharedServices ?? null
    this.options.config.semiServices = fresh.semiServices ?? null
    // Narrow connected clients before guild changes can be broadcast. New guilds join in syncBots.
    if (fresh.semiTrusted?.length) {
      const memberships = await this.store.botGuilds()
      const known = this.guildIds
      await Promise.all([...this.activeBotTokens].map(([token, machine]) => {
        if (machineTrust(fresh, machine) === 'semi') return this.twin.setGatewayClientGuilds({ token, guildIds: machineGuilds(this.trustConfig, memberships, machine, known) })
      }))
    }
    const created = await this.syncGuilds()
    this.access.invalidate()
    for (const guild of created) this.events.send('GUILD_CREATE', { id: guild.id, name: guild.name, icon: guild.icon }, { guildId: guild.id })
    await this.syncBots()
    await this.sessions.reloadBots()
    await this.gone.end()
    await this.presence.reload()
    await this.refreshLogins()
    await this.sweepDock().catch((error: unknown) => console.warn(`vocorum: dock sweep (${String((error as Error).message)})`))
    this.access.invalidate()
    const devices = await this.store.listDevices()
    for (const device of devices) if (device.revokedAt) this.disconnectDevice(device.id)

    // The first machine can already be online when Home is assigned. Publish
    // only a completed reload; a failed one must leave the change for its retry.
    const before = this.options.config.generalAgent
    const after = fresh.generalAgent ?? null
    this.options.config.generalAgent = after
    if (before?.channelId !== after?.channelId || before?.machine !== after?.machine) {
      this.events.send('GENERAL_AGENT_CHANGED', {}, { hubOwner: true })
    }
    this.sessions.checkMachines()
    if (!before && after) void this.giveUnanswered(after).catch((error) => console.error('[home] what was asked before the first agent came was not given to it:', error))
  }

  /** Home #general: where the first agent answers, or will. */
  async homeGeneral(): Promise<string | null> {
    return this.options.config.generalAgent?.channelId ?? generalOf((await this.twin.channels.all()).filter((c) => c.guildId === this.options.config.guildId))?.id ?? null
  }

  // Home #general got its first agent: what the app promised an answer to is given to it as if it
  // had been there, so nobody types it again. Only what nothing answered (no bot since, no thread on
  // it), oldest first, each with when it was written: the agent is told only when it got it.
  private async giveUnanswered({ channelId, machine }: { channelId: string; machine: string }) {
    const db = this.twin.prisma
    const { ids, since } = promised(this.options.paths)
    const bots = (await db.user.findMany({ where: { bot: true }, select: { id: true } })).map((u) => u.id)
    const answer = await db.message.findFirst({ where: { channelId, authorId: { in: bots } }, orderBy: { timestamp: 'desc' } })
    const asked = (await db.message.findMany({ where: { id: { in: ids }, channelId, timestamp: { gte: since } }, orderBy: { timestamp: 'asc' } }))
      .filter((m) => (m.type === 0 || m.type === 19) && (!answer || m.timestamp > answer.timestamp))
    const threads = new Set((await db.channel.findMany({ where: { id: { in: asked.map((m) => m.id) } }, select: { id: true } })).map((c) => c.id))
    const tokens = [...this.botTokens].filter(([, name]) => name.toLowerCase() === machine.toLowerCase()).map(([token]) => token)
    for (const m of asked) if (!threads.has(m.id)) for (const token of tokens) await this.twin.giveMessage(m.id, token, `${m.timestamp.toISOString().slice(0, 16).replace('T', ' ')} UTC, before an agent was connected`)
    promisesKept(this.options.paths)
  }

  // After a guild is renamed or gets an icon from the app.
  async refreshGuilds() {
    await this.syncGuilds()
    this.access.invalidate()
  }

  async signedInDevices(userId: string) {
    return (await this.store.listDevices()).filter((d) => !d.revokedAt && this.userOf(d) === userId)
  }

  /** How another device gets in with this code, as Add a device shows it: the hub's name for the app, and the address of
   *  its setup page, which the app's camera and any browser take. null: no other device reaches the hub this way. */
  codeWays(code: string): { hub: { name: string; short: string }; link: string } | null {
    const listener = deviceListener(this.options.config) ? this.privateListener : null
    const link = listener?.pairingLinks(code).setup
    return listener && link ? { hub: { name: listener.config.names[0] ?? listener.config.address, short: listener.shortName }, link } : null
  }

  /** A device as his others name it in a sentence: "This computer" is the one in his hand there. */
  nameElsewhere(device: { name: string; local?: boolean }) {
    return device.local && device.name === OWN_NAME ? `your ${this.sleep.says().kind}` : device.name
  }

  // The person a device belongs to (devices from before several people: the owner).
  userOf(device: DeviceRow) {
    return device.userId ?? this.options.config.ownerUserId
  }

  /** The person who holds the device in his hand: the owner, also while he looks as a guest. */
  holderOf(device: DeviceRow) {
    return device.viewedBy?.userId ?? this.userOf(device)
  }

  // Tailscale logins allowed past the network gate: the owner's and any set for invited people.
  private logins = new Map<string, string>()
  async refreshLogins() {
    const logins = new Map<string, string>()
    if (this.options.config.tailscaleLogin) logins.set(this.options.config.tailscaleLogin, this.options.config.ownerUserId)
    for (const [userId, profile] of Object.entries(await this.store.profiles())) if (profile.tailscaleLogin && userId !== this.options.config.ownerUserId) logins.set(profile.tailscaleLogin, userId)
    this.logins = logins
  }

  /** The hub owner's own Tailscale account, and not that of somebody he let in. */
  isOwnerLogin(login: string) {
    return this.logins.get(login) === this.options.config.ownerUserId
  }

  get tailscaleLogins() {
    return this.logins
  }

  // Creates guilds registered by the CLI in the twin and applies renames.
  // Returns the guilds that are new to the twin.
  // Servers copied from Discord bring their own channels: no extra #general.
  private async syncGuilds(): Promise<GuildRow[]> {
    const { config } = this.options
    await this.store.ensureGuild(config.guildId, config.guildName)
    this.guilds = await this.store.listGuilds()
    const created: GuildRow[] = []
    for (const guild of this.guilds) {
      const existing = await this.twin.prisma.guild.findUnique({ where: { id: guild.id } })
      if (!existing) {
        await this.twin.createGuild({ id: guild.id, name: guild.name, ownerId: config.ownerUserId, icon: guild.icon, general: guild.id !== config.adminGuildId && !(await this.store.isFromDiscord(guild.id)) })
        created.push(guild)
      } else if (existing.name !== guild.name || existing.icon !== guild.icon) {
        await this.twin.updateGuild({ id: guild.id, name: guild.name, icon: guild.icon })
      }
    }
    return created
  }

  private async syncBots() {
    const bots = await this.store.listBots()
    const known = this.guildIds
    await this.store.pruneBotGuilds(this.trustConfig, known)
    const memberships = await this.store.botGuilds()
    const ownUsers = await this.store.botUsers()
    const active = new Map<string, string>(), attended = new Set<string>()
    for (const bot of bots) {
      const token = `${bot.clientId}:${bot.secretHash}`
      if (bot.revokedAt) {
        this.twin.revokeGatewayClient({ token })
        continue
      }
      active.set(token, bot.machine)
      // The Admin server holds the admin bot and nothing else, and the admin bot holds nothing else:
      // no other machine's bot (or a session on it) can read or post where the admin agent listens.
      // Until vocorum admin setup has the admin Kimaki logged in once, the admin bot is in no server at all.
      const inGuilds = machineGuilds(this.trustConfig, memberships, bot.machine, known)
      await this.twin.setGatewayClientGuilds({ token, guildIds: inGuilds })
      if (bot.machine.toLowerCase() !== TALK_MACHINE) for (const id of inGuilds) attended.add(id)
      if (bot.machine === 'admin') continue
      const own = ownUsers.get(bot.machine)
      if (own) await this.ownBotUser(own, inGuilds)
      // A change of user takes effect on the next connection, so the live one ends.
      if ((this.botUsers.get(token) ?? null) !== (own?.userId ?? null)) this.twin.reidentifyGatewayClient({ token })
      this.twin.setGatewayClientUser({ token, userId: own?.userId ?? null })
      if (own) this.botUsers.set(token, own.userId)
      else this.botUsers.delete(token)
    }
    for (const token of this.activeBotTokens.keys()) if (!active.has(token)) this.twin.revokeGatewayClient({ token })
    this.activeBotTokens = active
    await this.queues.keepOnly([...active.values()])
    const before = this.attended
    this.attended = attended
    if (before) for (const id of known) if (attended.has(id) !== before.has(id)) this.events.send('GUILD_AGENTS', { guild_id: id, attended: attended.has(id) }, { guildId: id })
    this.gone.know(bots)
    this.machineProjects.registrationsChanged()
    // The Talk bot (voice.ts talk rooms): the own user of the machine named "talk", while its bot is live.
    const talk = bots.some((b) => b.machine === 'talk' && !b.revokedAt) ? ownUsers.get('talk')?.userId ?? null : null
    if (talk !== this.voice.talkBot) {
      this.voice.talkBot = talk
      this.events.send('TALK_BOT', { user_id: talk })
    }
  }

  // A machine's own bot user: a bot account with its name, a member of exactly the machine's guilds.
  private async ownBotUser({ userId, name }: { userId: string; name: string }, guildIds: string[]) {
    const username = name.toLowerCase().replace(/[^a-z0-9_.]/g, '').slice(0, 32) || 'bot'
    await this.twin.mirrorUser({ id: userId, username, globalName: name, bot: true })
    for (const guildId of guildIds) await this.twin.addGuildMember({ guildId, userId })
    for (const m of await this.twin.prisma.guildMember.findMany({ where: { userId } })) {
      if (!guildIds.includes(m.guildId)) await this.twin.removeGuildMember({ guildId: m.guildId, userId })
    }
  }

  /** Whose device sent this file up; null for what came from elsewhere (a bot, a mirror, the Workspace). */
  async uploaderOf(row: { uploadedBy: string }) {
    if (row.uploadedBy.startsWith('friend:')) return row.uploadedBy.split(':')[1]!
    const device = row.uploadedBy.startsWith('device:') ? await this.store.getDevice(row.uploadedBy.slice('device:'.length)) : null
    return device && this.userOf(device)
  }

  // Without a signed URL, a signed-in person gets a file only if they uploaded
  // it from one of their devices or it is in a message in a channel they can view.
  private async canSeeAttachment(userId: string, attachmentId: string) {
    if (!/^\d{1,20}$/.test(attachmentId)) return false
    if (this.access.isHubOwner(userId)) return true
    const row = await this.store.getAttachment(attachmentId)
    if (!row) return false
    // A link preview's image: whoever can read the channel it was made for.
    if (row.uploadedBy.startsWith(PREVIEW_UPLOAD)) return this.access.can(userId, row.uploadedBy.slice(PREVIEW_UPLOAD.length), 0n)
    if ((await this.uploaderOf(row)) === userId) return true
    for (const message of await this.messagesWithAttachment(attachmentId)) if (await this.access.can(userId, message.channelId, 0n)) return true
    return false
  }

  // A file messages carry, none of them his to see. One no message carries (yet, or any more) is kept from nobody.
  private async keptFrom(userId: string, attachmentId: string) {
    return !(await this.canSeeAttachment(userId, attachmentId)) && (await this.messagesWithAttachment(attachmentId)).length > 0
  }

  /** A file as a message of this channel carries it (its spoiler mark is the message's), or null when none does. */
  async fileIn(channelId: string, attachmentId: string): Promise<{ filename: string; flags?: number; spoiler?: boolean } | null> {
    const carriers = (await this.messagesWithAttachment(attachmentId)).filter((m) => m.channelId === channelId)
    const row = carriers.length ? await this.store.getAttachment(attachmentId) : null
    if (!row) return null
    return { filename: row.filename, spoiler: carriers.some((m) => covers(m, attachmentId)) }
  }

  // Every message that carries a file: in its own attachments, or in a forward's message_snapshots
  // (Discord shows a forwarded file to whoever can read the forward, not only the source).
  // The index names the candidates; each is read again and judged here, however many there are.
  private async messagesWithAttachment(attachmentId: string) {
    const ids = await this.files.naming(attachmentId)
    const named = []
    for (let i = 0; i < ids.length; i += 500) named.push(...(await this.twin.prisma.message.findMany({ where: { id: { in: ids.slice(i, i + 500) } }, select: { ...FILES, channelId: true } })))
    const own = named.filter((m) => attachmentIdsOf(m.attachments).includes(attachmentId))
    const forwards = named.filter((m) => snapshotFiles(m.extra).includes(attachmentId))
    if (!forwards.length) return own
    // The records of every forward of this file at once: only a forward without one is traced to its source.
    const recorded = await this.store.forwardsOfFile(attachmentId)
    const carried = []
    for (const m of forwards) if (await this.forwardCarries(m, attachmentId, 0, recorded.get(m.id) ?? null)) carried.push(m)
    return [...own, ...carried]
  }

  // The messages that hold a file themselves: no forward of it, and no preview.
  private async carriersOf(attachmentId: string) {
    if (!/^\d{1,20}$/.test(attachmentId)) return []
    const rows = await this.twin.prisma.message.findMany({ where: { id: { in: await this.files.naming(attachmentId) } }, select: { id: true, channelId: true, timestamp: true, attachments: true } })
    return rows.filter((m) => attachmentIdsOf(m.attachments).includes(attachmentId))
  }

  // A snapshot names any file id it likes (bots and the mirror write them), so the name alone
  // never counts.
  // - A record does: it was made when the forward was, after its source was found to give the
  //   file. The hub's own Forward (made for someone who could read the source) carries the file
  //   anywhere; any other recorded forward within the source's guild. The record decides
  //   whatever became of the source since: deleted, or edited so the file is gone from it, the
  //   forward keeps its copy, as on Discord.
  // - With no record (a message copied in bulk, or older than the records), only while the
  //   source exists, is in the forward's guild and gives the file (holds it, or carries it as
  //   a forward itself).
  private async forwardCarries(m: { id: string; messageReference: string | null; channel: { guildId: string | null } }, attachmentId: string, depth = 0, known?: { guildId: string; hubMade: boolean } | null): Promise<boolean> {
    const recorded = known !== undefined ? known : await this.store.forwardedFile(m.id, attachmentId)
    if (recorded) return recorded.hubMade || recorded.guildId === (m.channel.guildId ?? '')
    const sourceId = parseJson<{ type?: number; message_id?: unknown }>(m.messageReference)?.message_id
    const source = typeof sourceId === 'string' ? await this.twin.prisma.message.findUnique({ where: { id: sourceId }, select: FILES }) : null
    return source !== null && (source.channel.guildId ?? '') === (m.channel.guildId ?? '') && (await this.gives(source, attachmentId, depth))
  }

  // A message gives its readers a file it holds, or as a forward one it carries (through a few forwards at most).
  private async gives(m: { id: string; attachments: string; extra: string | null; messageReference: string | null; channel: { guildId: string | null } }, attachmentId: string, depth = 0): Promise<boolean> {
    return attachmentIdsOf(m.attachments).includes(attachmentId) || (depth < 5 && snapshotFiles(m.extra).includes(attachmentId) && (await this.forwardCarries(m, attachmentId, depth + 1)))
  }

  // A new forward: the files its source gives are recorded, so they stay with it whatever becomes of
  // the source. From the same guild only, unless the hub made the forward for someone who could read the source.
  async noteForward(m: { id?: string; channel_id?: string; message_reference?: { type?: number; message_id?: string }; message_snapshots?: unknown }, hubMade = false) {
    if (!m.id || !m.channel_id || m.message_reference?.type !== 1 || !m.message_reference.message_id || !m.message_snapshots) return
    const files = snapshotIds(m.message_snapshots)
    if (!files.length) return
    const source = await this.twin.prisma.message.findUnique({ where: { id: m.message_reference.message_id }, select: FILES })
    const forward = await this.twin.prisma.channel.findUnique({ where: { id: m.channel_id }, select: { guildId: true } })
    if (!source || !forward || (!hubMade && source.channel.guildId !== forward.guildId)) return
    const given = []
    for (const id of files) if (await this.gives(source, id)) given.push(id)
    await this.store.recordForwardedFiles(m.id, given, source.channel.guildId, hubMade)
  }

  // A machine's bot reads files from messages in its own guilds (and files bots uploaded, before they are posted).
  private async botCanSeeAttachment(machine: string, attachmentId: string) {
    if (!/^\d{1,20}$/.test(attachmentId)) return false
    const row = await this.store.getAttachment(attachmentId)
    if (!row) return false
    const allowed = new Set(await this.guildsOf(machine))
    const messages = await this.messagesWithAttachment(attachmentId)
    if (messages.length === 0) return row.uploadedBy === 'bot'
    return messages.some((m) => m.channel.guildId !== null && allowed.has(m.channel.guildId))
  }

  // The servers a machine's bot is in (machine-trust.ts machineGuilds).
  async guildsOf(machine: string) {
    return machineGuilds(this.trustConfig, await this.store.botGuilds(), machine, this.guildIds)
  }

  async machineInGuild(machine: string, guild: string) {
    return (await this.guildsOf(machine)).includes(guild)
  }

  isBotAuthorization(header: string | undefined) {
    return this.botMachine(header) !== null
  }

  // The machine a bot token belongs to, or null.
  botMachine(header: string | undefined) {
    const token = (header ?? '').replace(/^Bot\s+/i, '')
    return token.length > 0 ? (this.activeBotTokens.get(botTokenKey(token)) ?? null) : null
  }

  // Machine names (lower case) a person sees: all for the hub owner, otherwise
  // those with a category the person can view.
  // `listed`: the machines, where the caller has just read them.
  async visibleMachines(userId: string, listed?: ReadonlyArray<{ name: string }>): Promise<Set<string>> {
    if (this.access.isHubOwner(userId)) {
      const bots = (await this.store.listBots()).filter((b) => !b.revokedAt).map((b) => b.machine)
      return new Set([...bots, ...(listed ?? await this.sessions.machines()).map((m) => m.name)].map((m) => m.toLowerCase()))
    }
    const visible = await this.access.visibleChannels(userId)
    const categories = (await this.twin.channels.all()).filter((c) => c.type === 4 && visible.has(c.id))
    return new Set(categories.flatMap((c) => this.sessions.named(c.name ?? '', c.guildId)?.toLowerCase() ?? []))
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    try {
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
      // VOCORUM_DEBUG=1: one line per request with its duration.
      if (DEBUG) {
        // Asked now: at the end of an HTTP/2 answer its socket is no longer told.
        const started = performance.now(), from = req.socket.remoteAddress
        // Until the answer was ready, beside until it had left: a slow line and a slow hub read differently.
        let ready = 0, size: unknown
        const { writeHead } = res
        res.writeHead = function (this: typeof res, ...args: unknown[]) {
          ready ||= performance.now()
          size ??= (args.at(-1) as Record<string, unknown> | undefined)?.['content-length'] ?? this.getHeader('content-length')
          return (writeHead as (...args: unknown[]) => typeof res).apply(this, args)
        } as typeof writeHead
        res.once('finish', () => console.log(`[http] ${req.method} ${pathname}${req.url?.includes('again=1') ? ' again' : ''} ${res.statusCode} ${Math.round(performance.now() - started)}ms, ready after ${Math.round((ready || performance.now()) - started)}ms${size ? `, ${size} bytes to ${from}` : ''}`))
      }
      onlyReads(req)
      if (pathname.startsWith('/admin/')) return await this.handleAdmin(req, res, pathname)
      if (pathname.startsWith('/hub/shared/')) return await handleShared(this, req, res, pathname)
      if (pathname === '/api/transcribe' && req.method === 'POST') return await this.voiceNotes.handle(req, res)
      // A Kimaki that starts on its saved login asks kimaki.dev whether it was ever installed. "Not found" would make it
      // install itself anew; that nobody can say leaves it as it is.
      if (pathname === '/api/onboarding/status') throw new HttpError(503, 'Not known here')
      // Asked by an app that lost its hub, before it signs in there. Only a device of this hub hears where else it may run.
      if (pathname === '/hub/in-charge' && req.method === 'GET') {
        const standing = this.charge?.standing() ?? this.moves?.standing()
        if (!standing) return sendJson(res, 404, { error: 'No other computer can take over from this hub', reason: CAN })
        await this.checkHuman(req, pathname)
        const device = await this.auth.device(req)
        if (device) this.checkIdentity(req, this.userOf(device))
        return sendJson(res, 200, { ...standing, ...(device && { others: this.charge?.others() ?? [] }) })
      }
      // Without a sign-in: the other computer proves with the key of the certificate authority that it is this hub.
      if (pathname === STEP_BACK && req.method === 'POST') {
        if (!this.moves) throw new HttpError(404, 'Not here')
        await this.moves.told(await readJson(req, 4096), (stepped) => this.goesBack(stepped))
        return sendJson(res, 200, {})
      }
      if (pathname === SAVE && req.method === 'POST') {
        if (!this.moves) throw new HttpError(404, 'Not here')
        return sendJson(res, 200, await this.moves.saves(await readJson(req, 4096), {
          store: () => this.nightCopies.folderStore(), copy: () => this.nightCopies.onceMore(),
          hold: (on) => { this.charge = on || null; this.unguard?.(); this.unguard = on ? on.guard() : null },
        }))
      }
      if (/^\/hub\/lent\/\d+\/v1\//.test(pathname)) return await this.passes.handleLent(req, res, pathname)
      if (pathname === '/hub/join') return await this.addComputer.handleJoin(req, res)
      // Machines' own calls, with their hub bot token.
      if (pathname.startsWith('/hub/')) {
        const machine = this.botMachine(req.headers.authorization)
        if (!machine) throw new HttpError(401, 'Bot token required')
        knownSender(req)
        if (pathname.startsWith('/hub/mirror/')) return sendJson(res, 200, await this.mirror.handleBot(req, pathname, machine))
        if (pathname.startsWith('/hub/live/')) return sendUnkept(res, 200, await this.liveRuns.handleBot(req, pathname, machine))
        if (pathname === '/hub/lent' && req.method === 'GET') return sendJson(res, 200, machineTrust(this.options.config, machine) === 'semi' ? { models: [] } : this.passes.lentHere())
        if (pathname === '/hub/computer') return await this.addComputer.handleBot(req, res, machine)
        if (pathname === '/hub/jobs' || pathname.startsWith('/hub/jobs/')) return sendJson(res, 200, await this.jobs.handleBot(req, pathname, machine))
        if (pathname.startsWith('/hub/asks/')) return sendJson(res, 200, await this.asks.handleBot(req, pathname, machine))
        if (pathname.startsWith('/hub/background/')) return sendJson(res, 200, await this.threadBackground.handleBot(req, pathname, machine))
        if (pathname.startsWith('/hub/steps/')) return sendJson(res, 200, await this.threadSteps.handleBot(req, pathname, machine))
        if (pathname.startsWith('/hub/machines/')) return sendJson(res, 200, await this.machineLive.handleBot(req, pathname, machine))
        if (pathname.startsWith('/hub/projects/')) return sendJson(res, 200, await this.machineProjects.handleBot(req, pathname, machine))
        if (ThreadReading.takes(pathname)) return sendJson(res, 200, await this.threadReading.handleBot(req, pathname, machine))
        if (pathname.startsWith('/hub/threads/')) return sendJson(res, 200, await this.threadNames.handleBot(req, pathname, machine))
        if (pathname === '/hub/workspace/sites' && req.method === 'GET') return sendJson(res, 200, await this.workspace.sites.registry(machine))
        if (pathname.startsWith('/hub/workspace/')) return sendJson(res, 200, await this.workspace.handleBot(req, pathname, machine))
        if (pathname === '/hub/discord-copy' && req.method === 'GET') return sendJson(res, 200, await this.discordCopy.currentFor(machine))
        if (pathname === '/hub/secret-asks' || pathname.startsWith('/hub/secret-asks/')) return sendJson(res, 200, await this.secretAsks.handleBot(req, pathname, machine))
        if (pathname === '/hub/questions' || pathname.startsWith('/hub/questions/')) return sendJson(res, 200, await this.questions.handleBot(req, pathname, machine))
        if (pathname === '/hub/friends' || pathname.startsWith('/hub/friends/')) {
          // Whoever else uses that computer would reach the friends of this hub's owner.
          if (machineTrust(this.options.config, machine) === 'semi') throw new HttpError(403, 'A semi-trusted computer does not work with friends’ computers.')
          return sendJson(res, 200, await this.friends.jobs.handleBot(req, pathname, machine))
        }
        if (pathname.startsWith('/hub/rooms/')) return sendJson(res, 200, await this.friends.jobs.rooms.handleBot(req, pathname, machine))
        if (pathname === '/hub/secrets' || pathname.startsWith('/hub/secrets/')) return sendJson(res, 200, await this.vault.handleBot(req, pathname, machine))
        if (pathname.startsWith('/hub/usage/')) return sendJson(res, 200, await this.planUsage.handleBot(req, pathname, machine))
        if (pathname === '/hub/talk/speed' && req.method === 'POST') {
          if (machine !== TALK_MACHINE) throw new HttpError(403, 'Only the Talk bot offers its speed')
          this.voice.speed.offered()
          return sendJson(res, 200, {})
        }
        if (pathname === '/hub/talk/voice' && req.method === 'POST') {
          if (machine !== TALK_MACHINE) throw new HttpError(403, 'Only the Talk bot has a voice in a talk')
          const { channel_id, voice } = await readJson<{ channel_id?: unknown; voice?: unknown }>(req)
          if (typeof channel_id !== 'string' || (voice !== 'low' && voice !== 'full' && voice !== 'cut')) throw new HttpError(400, 'channel_id, and voice: low, full or cut')
          this.voice.talkVoice(channel_id, voice)
          return sendJson(res, 200, {})
        }
        if (pathname === '/hub/talk/hears' && req.method === 'POST') {
          if (machine !== TALK_MACHINE) throw new HttpError(403, 'Only the Talk bot hears a talk')
          const { channel_id, hears } = await readJson<{ channel_id?: unknown; hears?: unknown }>(req)
          if (typeof channel_id !== 'string' || (hears !== 'yes' && hears !== 'soon' && hears !== 'not')) throw new HttpError(400, 'channel_id, and hears: yes, soon or not')
          this.voice.talkHears(channel_id, hears)
          return sendJson(res, 200, {})
        }
        if (pathname === '/hub/talk/open' && req.method === 'POST') {
          const { channel_id, text, user_id } = await readJson<{ channel_id?: unknown; text?: unknown; user_id?: unknown }>(req)
          if (typeof channel_id !== 'string') throw new HttpError(400, 'channel_id and text')
          const talks = machine === TALK_MACHINE
          if (!talks && !this.botTokensIn(channel_id).has(botTokenKey((req.headers.authorization ?? '').replace(/^Bot\s+/i, '')))) throw new HttpError(403, 'Only a bot in this voice channel hears what is said there')
          if (typeof text !== 'string' || (user_id !== undefined && typeof user_id !== 'string')) throw new HttpError(400, 'channel_id and text, and user_id where it is told')
          this.voice.openWords(channel_id, text, { talk: talks, userId: user_id })
          return sendJson(res, 200, {})
        }
        if (pathname === '/hub/voice-names') return sendJson(res, 200, await handleVoiceNames(this, req, machine))
        if (pathname === '/hub/talk/messages') return sendJson(res, 200, await postSpoken(this, req, machine))
        if (pathname.startsWith('/hub/services/') && machineTrust(this.options.config, machine) === 'semi') throw new HttpError(403, 'A semi-trusted machine starts no services for the hub')
        if (pathname.startsWith('/hub/services/')) return sendJson(res, 200, await this.sessions.services.handleBot(req, pathname, machine))
        if (pathname.startsWith('/hub/delivery/') || pathname.startsWith('/hub/relays/')) return sendJson(res, 200, await this.inbox.handleBot(req, pathname, machine))
        if (pathname === '/hub/activity') return sendUnkept(res, 200, await this.queues.handleBot(req, pathname, machine))
        if (pathname === '/hub/hello' || pathname === '/hub/queues' || pathname.startsWith('/hub/queues/')) return sendJson(res, 200, await this.queues.handleBot(req, pathname, machine))
        return sendJson(res, 200, await this.machineIcons.handleBot(req, pathname, machine))
      }
      if (pathname.startsWith('/attachments/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed')
        const attachmentId = pathname.split('/')[2] ?? ''
        const machine = this.botMachine(req.headers.authorization)
        const device = machine ? null : await this.auth.anyone(req)
        // A guest's own rule and nothing beside it: no signature, no board, no copy kept on the way.
        if (device?.userId && this.guests.is(device.userId)) {
          await this.checkHuman(req, pathname)
          this.checkIdentity(req, this.holderOf(device))
          return await this.attachments.serve(req, res, { authorized: await this.guests.mayFile(device, await this.carriersOf(attachmentId)), cache: false })
        }
        if (decodeURIComponent(pathname.split('/')[3] ?? '') === BOARD_FILE && (await this.store.getAttachment(attachmentId))?.uploadedBy === BOARD_UPLOAD) {
          const thread = await this.boards.fileThread(attachmentId)
          if (!thread) throw new HttpError(404, 'Unknown attachment')
          if (machine) {
            // A bot reads a board in its machine's servers, as it reads any file there.
            const guild = (await this.twin.prisma.channel.findUnique({ where: { id: thread }, select: { guildId: true } }))?.guildId
            if (!guild || !(await this.machineInGuild(machine, guild))) throw new HttpError(404, 'Unknown attachment')
          } else {
            if (!device) throw new HttpError(404, 'Unknown attachment')
            await this.checkHuman(req, pathname)
            this.checkIdentity(req, this.userOf(device))
            if (!await this.boards.canRead(this.userOf(device), thread)) throw new HttpError(404, 'Unknown attachment')
          }
          return await this.attachments.serve(req, res, { authorized: true, cache: false })
        }
        // By id alone (no name in the address): a signed-in device that can see it, nothing else.
        if (pathname.split('/').length === 3) return await this.attachments.serve(req, res, { authorized: device !== null && (await this.canSeeAttachment(this.userOf(device), attachmentId)) })
        // A valid signed URL grants the file by itself, but not to a signed-in person who may see no
        // message that carries it: a link outlives being taken out of a thread.
        const authorized = (this.attachments.signed(req) && !(device && (await this.keptFrom(this.userOf(device), attachmentId)))) || (machine ? await this.botCanSeeAttachment(machine, attachmentId) : device !== null && (await this.canSeeAttachment(this.userOf(device), attachmentId)))
        return await this.attachments.serve(req, res, { authorized })
      }
      // An old bookmark on this computer, where every browser has to pair now.
      const moved = this.localAccess.movedPage(req, pathname)
      if (moved) return void res.writeHead(403, APART_HEADERS).end(moved)
      // Everything else is for humans: the private listener or a proxy on loopback.
      await this.checkHuman(req, pathname)
      if (pathname.startsWith('/client/')) return await this.api.handle(req, res, pathname)
      if (pathname.startsWith('/w/') || pathname.startsWith('/kit/')) return await this.workspace.serve(req, res, pathname)
      // The share sheet's POST (Web Share Target) is for the service worker, which keeps the files
      // on the device. When it is not running the hub gets it: keep nothing and send the app to
      // a note asking to share again.
      if (pathname === '/share' && req.method === 'POST') {
        req.resume()
        res.writeHead(303, { location: '/#/share-again', 'cache-control': 'no-store' }).end()
        return
      }
      return await serveStatic(req, res, pathname, this.api.webDir, pathname.startsWith(VIEW_PAGE) ? viewHeaders(this.allowedOrigins) : securityHeaders(this.workspace.sites.frameOrigins()))
    } catch (error) {
      if (error instanceof NotAMember && !res.headersSent && req.method === 'GET' && /\btext\/html\b/.test(req.headers.accept ?? '') && !(req.url ?? '').startsWith('/client/')) {
        // A browser of someone who is nobody here (any more).
        return void res.writeHead(403, APART_HEADERS).end(noAccessPage(req.headers['user-agent']))
      }
      sendError(res, error)
    }
  }

  // Open access on this computer (config.localAccess): a browser on localhost needs no code or
  // passkey. Only for a request that came straight to the hub's own port under its loopback
  // name, carrying nothing a proxy or tunnel adds. Anything else keeps every check.
  localOpen(req: http.IncomingMessage) {
    return this.options.config.localAccess === 'open' && this.straightHere(req)
  }

  /** A browser on this computer at http://localhost:<port>, whether or not that opens the hub. */
  straightHere(req: http.IncomingMessage) {
    if (this.privateListener?.owns(req)) return false
    if ((req.headers.host ?? '').toLowerCase() !== `localhost:${this.port}`) return false
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) return false
    return !proxied(req)
  }

  // He is at the hub's own computer: its browser with open access, or the Vocorum app there. Asked
  // before the hub changes that computer (connect-machine.ts); a phone or another computer never is.
  atThisComputer(req: http.IncomingMessage) {
    return this.localOpen(req) || (this.privateListener?.fromHere(req) === true && !proxied(req))
  }

  // First gate on human routes. On loopback the proxy's identity header must
  // name an allowed login; on the private listener the peer must pass the
  // optional Tailscale check. Either way a passkey session is required after
  // this, and checkIdentity() then ties the two together.
  async checkHuman(req: http.IncomingMessage, pathname = '') {
    try {
      await this.checkAccount(req, pathname)
    } catch (error) {
      if (error instanceof NotAMember) error.reason = await this.auth.nobodys(req, pathname)
      throw error
    }
  }

  private async checkAccount(req: http.IncomingMessage, pathname: string) {
    if (this.privateListener?.owns(req)) {
      const login = await this.privateListener.checkPeer(req)
      // A Tailscale account the hub does not know yet may load the app and pair with an
      // invite code, nothing else: pairing ties that account to the invited person.
      // Not when the account could not be read (whois failed: nothing to tie it to), nor
      // for tagged devices, which all share one login name.
      const unknown = login === false ? this.privateListener.unknownLogin(req) : null
      if (unknown && unknown !== TAGGED && (FIRST_PAIRING.has(pathname) || !pathname.startsWith('/client/'))) {
        this.firstPairings.set(req, unknown)
        return
      }
      if (login === false) {
        const message = 'Forbidden: this device is not on an allowed Tailscale account'
        throw unknown && unknown !== TAGGED ? new NotAMember(message) : new HttpError(403, message)
      }
      if (login) this.identities.set(req, login)
      return
    }
    if (this.localOpen(req)) return
    this.identities.set(req, this.auth.checkTailscale(req))
  }

  private identities = new WeakMap<http.IncomingMessage, string>()
  private firstPairings = new WeakMap<http.IncomingMessage, string>()

  /** Of an account that is nobody's here: removed, or invited and yet to pair. */
  isNobody(req: http.IncomingMessage) {
    return this.firstPairings.has(req)
  }

  // After a passkey is made with an invite code from an unknown Tailscale account: that
  // account becomes the invited person's, once. The owner's own code, or a person who
  // already has an account, cannot be used from an unknown one.
  async firstPairingAllowed(req: http.IncomingMessage, userId: string | null) {
    const login = this.firstPairings.get(req)
    if (!login) return true
    const profile = userId ? (await this.store.profiles())[userId] : undefined
    return Boolean(userId && userId !== this.options.config.ownerUserId && !profile?.tailscaleLogin && !this.logins.has(login))
  }

  /** Whether a device that comes this way can be this person's once paired: asked before the code is spent, or it would
   *  be signed in and refused everything from then on. */
  async pairingAllowed(req: http.IncomingMessage, userId: string | null) {
    if (!(await this.firstPairingAllowed(req, userId))) throw new HttpError(403, 'Forbidden: this device is not on an allowed Tailscale account')
    this.checkIdentity(req, userId ?? this.options.config.ownerUserId)
  }

  async bindFirstPairing(req: http.IncomingMessage, device: { id: string; userId: string | null }) {
    if (device.userId && this.guests.is(device.userId)) this.guests.told(device.userId)
    const login = this.firstPairings.get(req)
    const userId = device.userId
    if (!login) return this.community.arrived(userId)
    if (!(await this.firstPairingAllowed(req, userId)) || !userId) {
      await this.store.revokeDevice(device.id)
      await this.leaveDocks(device.id)
      throw new HttpError(403, 'Forbidden: this device is not on an allowed Tailscale account')
    }
    await this.store.setProfile(userId, { tailscaleLogin: login })
    await this.refreshLogins()
    await this.community.arrived(userId)
  }

  // The Tailscale login the network gate verified for this request, if any.
  identityOf(req: http.IncomingMessage) {
    return this.identities.get(req) ?? null
  }

  // A device signed in as one person cannot be used through another person's Tailscale identity.
  checkIdentity(req: http.IncomingMessage, userId: string) {
    const login = this.identities.get(req)
    const owner = login ? this.logins.get(login) : undefined
    if (login && owner !== userId) throw new HttpError(403, 'Forbidden: this Tailscale account belongs to someone else')
  }

  // Local CLI only: a bearer token from a 0600 file, and never via a proxy or the private listener.
  private async handleAdmin(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
    const proxied = this.privateListener?.owns(req) || Object.keys(req.headers).some((name) => name.startsWith('tailscale-') || name === 'x-forwarded-for')
    if (proxied || !sameSecret(req.headers.authorization ?? '', `Bearer ${this.adminToken}`)) throw new HttpError(403, 'Forbidden')
    knownSender(req)
    // The machines whose bot is connected, for what starts and stops this computer's (connect-machine.ts).
    if (pathname === '/admin/machines' && req.method === 'GET') return sendJson(res, 200, { online: (await this.sessions.machines()).filter((m) => m.online).map((m) => m.name) })
    // Whether the agent that is to be updated, or the admin one with it, works (agent-update.ts).
    if (pathname === '/admin/agent-works' && req.method === 'GET') return sendJson(res, 200, { works: this.agentUpdate.atWork() })
    if (pathname === '/admin/reload' && req.method === 'POST') {
      await this.reload()
      return sendJson(res, 200, { ok: true })
    }
    if (pathname === '/admin/app' && req.method === 'POST') return sendJson(res, 200, await this.updates.serveApp((await readJson(req))['version']))
    if (pathname === '/admin/update' && req.method === 'POST') return sendJson(res, 200, (this.updates.hears(), { ok: true }))
    if (pathname === '/admin/last-call' && req.method === 'POST') {
      const { within_ms, calls, door } = await readJson<{ within_ms?: unknown; calls?: unknown; door?: unknown }>(req).catch((): { within_ms?: unknown; calls?: unknown; door?: unknown } => ({}))
      return sendJson(res, 200, await this.lastCall(typeof within_ms === 'number' && Number.isFinite(within_ms) ? within_ms : undefined, calls === true, door === true))
    }
    // What only this process knows of what a person gets (gets.ts).
    if (pathname === '/admin/gets' && req.method === 'GET') return sendJson(res, 200, await live(this))
    // Memory and CPU of this process, for the resource budget (vocorum doctor, tests).
    if (pathname === '/admin/stats' && req.method === 'GET') {
      if (new URL(req.url ?? '/', 'http://x').searchParams.has('gc') && typeof globalThis.gc === 'function') globalThis.gc({ type: 'major', execution: 'sync', flavor: 'last-resort' })
      const memory = process.memoryUsage()
      const usage = process.resourceUsage()
      return sendJson(res, 200, { rss: memory.rss, heapUsed: memory.heapUsed, heapTotal: memory.heapTotal, external: memory.external, arrayBuffers: memory.arrayBuffers, cpuUserMs: Math.round(usage.userCPUTime / 1000), cpuSystemMs: Math.round(usage.systemCPUTime / 1000), uptimeS: Math.round(process.uptime()), sockets: this.events.connections().length })
    }
    if (pathname.startsWith('/admin/mirror/')) return sendJson(res, 200, await this.mirror.handleAdmin(req, pathname))
    if (pathname.startsWith('/admin/requests')) return sendJson(res, 200, await this.requests.handleAdmin(req, pathname))
    const servers = await this.discordServers.handleAdmin(req, pathname)
    if (servers !== undefined) return sendJson(res, 200, servers)
    const copy = await this.discordCopy.handleAdmin(req, pathname)
    if (copy !== undefined) return sendJson(res, 200, copy)
    const icon = await this.machineIcons.handleAdmin(req, pathname)
    if (icon !== undefined) return sendJson(res, 200, icon)
    const guild = /^\/admin\/guilds\/(\d+)$/.exec(pathname)
    if (guild && req.method === 'GET') {
      const { id, name, channels, messages } = await this.guildRemoval(guild[1]!)
      return sendJson(res, 200, { id, name, channels, messages })
    }
    if (guild && req.method === 'DELETE') return sendJson(res, 200, await this.removeGuild(guild[1]!))
    if (pathname === '/admin/people' && req.method === 'GET') return sendJson(res, 200, { people: await this.people() })
    if (pathname === '/admin/people' && req.method === 'POST') return sendJson(res, 200, await this.invitePerson(await readJson(req)))
    const access = /^\/admin\/people\/([^/]+)\/access$/.exec(pathname)
    if (access && req.method === 'GET') return sendJson(res, 200, await this.personAccess(decodeURIComponent(access[1]!)))
    const code = /^\/admin\/people\/([^/]+)\/code$/.exec(pathname)
    if (code && req.method === 'POST') return sendJson(res, 200, await this.welcomePerson(decodeURIComponent(code[1]!), await readJson(req)))
    const settings = /^\/admin\/people\/([^/]+)\/settings$/.exec(pathname)
    if (settings && req.method === 'POST') return sendJson(res, 200, await this.personSettings(decodeURIComponent(settings[1]!), await readJson(req)))
    const remove = /^\/admin\/people\/([^/]+)$/.exec(pathname)
    if (remove && req.method === 'DELETE') return sendJson(res, 200, await this.removePerson(decodeURIComponent(remove[1]!)))
    throw new HttpError(404, 'Not found')
  }

  // People on the hub (not bots), with the guilds they are in and their active devices.
  private async people() {
    const users = await this.twin.prisma.user.findMany({ where: { bot: false }, include: { members: true } })
    const devices = (await this.store.listDevices()).filter((d) => !d.revokedAt)
    const profiles = await this.store.profiles()
    // A friend in another Vocorum is nobody of this one (connect.ts).
    return users.filter((u) => !this.friends.is(u.id)).map((u) => ({
      id: u.id,
      username: u.username,
      global_name: u.globalName,
      owner: u.id === this.options.config.ownerUserId,
      guilds: u.members.map((m) => this.guilds.find((g) => g.id === m.guildId)?.name ?? m.guildId),
      devices: devices.filter((d) => this.userOf(d) === u.id).map((d) => d.name),
      tailscale_login: u.id === this.options.config.ownerUserId ? this.options.config.tailscaleLogin : (profiles[u.id]?.tailscaleLogin ?? null),
    }))
  }

  /** The person a command names. The owner's username stands as he typed it, capitals and all; everybody else's is in small letters. */
  private async personNamed(name: string) {
    const people = await this.twin.prisma.user.findMany({ where: { bot: false } }), alike = people.filter((u) => u.username.toLowerCase() === name.toLowerCase())
    const user = alike.find((u) => u.username === name) ?? (alike.length === 1 ? alike[0] : undefined)
    if (!user || this.friends.is(user.id)) throw new HttpError(404, `No person "${name}"`)
    return user
  }

  /** What a person switches in his own Settings, for him, by whoever is at the hub's computer: Help in the title bar, no other. */
  private async personSettings(name: string, body: Record<string, unknown>) {
    const other = Object.keys(body).filter((key) => key !== 'help_in_bar')
    if (other.length) throw new HttpError(400, `Not a setting that is changed here: ${other.join(', ')}`)
    const user = await this.personNamed(name)
    if (this.guests.is(user.id)) throw new HttpError(404, `No person "${name}"`)
    await this.settings.setHelpInBar(user.id, body['help_in_bar'])
    return { username: user.username, help_in_bar: await this.settings.helpInBar(user.id) }
  }

  // CLI: what one person can see and do, worked out by the same rules the app uses.
  private async personAccess(name: string) {
    const user = await this.personNamed(name)
    const view = await this.access.view(user.id)
    const channels = await this.twin.prisma.channel.findMany({ where: { id: { in: [...view.listed.keys()] }, type: { in: [0, 2, 4, 5, 15] } }, select: { id: true, name: true, type: true, guildId: true, parentId: true } })
    const roles = await this.twin.prisma.role.findMany({ where: { guildId: { in: [...view.guilds.keys()] } } })
    const servers = [...view.guilds.entries()].map(([id, g]) => {
      const names = roles.filter((r) => g.roles.includes(r.id)).map((r) => r.name)
      const perms = g.perms
      return {
        id,
        name: this.guilds.find((x) => x.id === id)?.name ?? id,
        owner: g.owner,
        roles: names,
        drives_agents: drivesAgents({ owner: g.owner, perms, roles: names }),
        manages_people: (perms & (P.ADMINISTRATOR | P.MANAGE_GUILD | P.MANAGE_ROLES)) !== 0n,
        channels: channels.filter((c) => c.guildId === id && c.type !== 4).map((c) => ({ id: c.id, name: c.name, category: channels.find((x) => x.id === c.parentId)?.name ?? null, send: ((view.channels.get(c.id) ?? 0n) & P.SEND_MESSAGES) !== 0n })),
      }
    })
    const devices = (await this.store.listDevices()).filter((d) => !d.revokedAt && this.userOf(d) === user.id).map((d) => d.name)
    const profile = (await this.store.profiles())[user.id]
    return { username: user.username, owner: user.id === this.options.config.ownerUserId, tailscale_login: profile?.tailscaleLogin ?? null, devices, servers }
  }

  // CLI: a new person in the given guilds, with a 24-hour code for their first device.
  // A server and everything in it, gone from the hub (vocorum guilds remove). Never the home or the
  // Admin server. Devices that showed it hear GUILD_DELETE before it goes.
  // Each machine's computer, as its bot's hello says (agent-queues.ts). For the owner's setup checks.
  async machineNodes() {
    return this.queues.machineNodes()
  }

  // What removing a server would take: its channels and threads, and their messages.
  private async guildRemoval(id: string) {
    // Refused against the running hub and the config file: `guilds primary` writes the file, and
    // until the restart the running hub still protects the old home.
    for (const config of [this.options.config, loadConfig(this.options.paths)]) {
      const refused = config && removalRefused(config, id)
      if (refused) throw new HttpError(409, refused)
    }
    if (!this.guildIds.has(id)) throw new HttpError(404, `Unknown guild ${id}`)
    const prisma = this.twin.prisma
    const channels = (await prisma.channel.findMany({ where: { guildId: id }, select: { id: true } })).map((c) => c.id)
    const threads = (await prisma.channel.findMany({ where: { parentId: { in: channels } }, select: { id: true } })).map((t) => t.id)
    const all = [...new Set([...channels, ...threads])]
    const messages = await prisma.message.count({ where: { channelId: { in: all } } })
    const name = (await this.store.listGuilds()).find((g) => g.id === id)?.name ?? id
    return { id, name, channels: all.length, messages, all, threads }
  }

  /** What the hub keeps beside a chat that is gone. A channel can be one conversation with an agent too (agent-chats.ts). */
  async chatRemoved(id: string) {
    for (const kept of [this.boards, this.threadNames, this.workspace, this.jobs, this.secretAsks, this.questions, this.passes, this.friends.jobs, this.agentChats]) await kept.removed(id)
  }

  private async removeGuild(id: string) {
    const { all, threads, messages } = await this.guildRemoval(id)
    for (const chat of all) await this.workspace.mail.refuseWhileOnItsWay(chat)
    const prisma = this.twin.prisma
    const messageIds = (await prisma.message.findMany({ where: { channelId: { in: all } }, select: { id: true } })).map((m) => m.id)
    await this.store.guildLeaves({ id, chats: all, threads, messages: messageIds })
    this.events.send('GUILD_DELETE', { id, unavailable: false }, { guildId: id })
    await this.guildGoes(id, all, threads, messageIds)
    await this.guildGone(id, all, threads)
    await this.reload()
    return { removed: id, channels: all.length, messages }
  }

  // Said to go before anything of it does (guildLeaves), so that the next start ends what a stop cut off: a server half gone
  // came back empty, with what was kept about its chats.
  private async guildGoes(id: string, all: string[], threads: string[], messages: string[]) {
    const { prisma } = this.twin
    if (threads.length) await prisma.channel.deleteMany({ where: { id: { in: threads } } })
    await prisma.guild.deleteMany({ where: { id } })
    await this.store.removeGuild(id, all, messages)
  }
  private async guildGone(id: string, all: string[], threads: string[]) {
    // As for a thread deleted by itself: what agents put beside it, and the files of that, go too.
    for (const chat of all) await this.chatRemoved(chat)
    this.channelAgents.released(...all.filter((c) => !threads.includes(c)))
    await this.store.guildHasLeft(id)
  }

  // The owner, where the hub acts for him without a device of his.
  get byHand(): Viewer {
    return { userId: this.options.config.ownerUserId, device: { id: 'cli', name: 'cli', userId: null, kind: 'web', createdAt: 0, lastSeenAt: null, revokedAt: null, local: false } }
  }

  private async invitePerson(body: Record<string, unknown>) {
    const guildIds = Array.isArray(body['guilds']) && body['guilds'].length ? (body['guilds'] as string[]) : [this.options.config.guildId]
    for (const id of guildIds) if (!this.guildIds.has(id)) throw new HttpError(404, `Unknown guild ${id}`)
    if (this.options.config.adminGuildId && guildIds.includes(this.options.config.adminGuildId)) throw new HttpError(400, 'The Admin server is only for you and your admin agent')
    // Somebody who was here comes back only when that is said: the code is a sign-in as them, and the name may be meant for
    // somebody new.
    const invite = (await this.members.invite(this.byHand, guildIds[0]!, { username: body['username'], global_name: body['global_name'] }).catch((error: unknown) => {
      if (!(error instanceof KnownPerson)) throw error
      if (body['again'] !== true) throw new HttpError(409, `${error.user.name} was here before. To bring them back, with all they wrote, add --again. For somebody new, take another name.`)
      return this.members.invite(this.byHand, guildIds[0]!, { user_id: error.user.id })
    })) as { user: { id: string } }
    for (const id of guildIds.slice(1)) await this.community.letIn(id, invite.user.id)
    if (typeof body['tailscale_login'] === 'string' && body['tailscale_login']) {
      await this.store.setProfile(invite.user.id, { tailscaleLogin: body['tailscale_login'] })
      await this.refreshLogins()
    }
    this.access.invalidate()
    return invite
  }

  // CLI: the same as a new code from the owner's app.
  private async welcomePerson(username: string, body: Record<string, unknown>) {
    const name = typeof body['device'] === 'string' ? body['device'].trim().slice(0, 64) : '', ttlMs = Number(body['ttl_ms'])
    if (name && !(ttlMs > 0)) throw new HttpError(400, 'ttl_ms: how long the code works')
    const user = await this.twin.prisma.user.findFirst({ where: { username, bot: false } })
    if (!user || this.friends.is(user.id)) throw new HttpError(404, `No one called "${username}" on the hub. Someone from an imported Discord server: check the username (vocorum people list), or import the server first. Your own Discord account is you here (vocorum pair <device name>). Someone new: vocorum invite ${username}`)
    if (user.id === this.options.config.ownerUserId) throw new HttpError(409, `${username} is you, the hub's owner: pair your own device with vocorum pair <device name>.`)
    const made = await this.community.welcome(this.byHand, user.id, body['again'] === true, name ? { name, ttlMs } : undefined).catch((error: unknown) => {
      if (!(error instanceof StillSignedIn)) throw error
      if (name) throw new HttpError(409, `${user.globalName || username} is signed in. A further device is added in their own app, with Add a device. Is the old one gone: vocorum welcome ${username} --again`)
      throw new HttpError(409, `${user.globalName || username} is signed in on ${error.devices === 1 ? 'a device' : `${error.devices} devices`}. A new code signs that out: add --again.`)
    })
    const servers = await this.twin.prisma.guildMember.findMany({ where: { userId: user.id }, select: { guild: { select: { name: true } } } })
    return { code: made.code, user: { id: user.id, global_name: user.globalName }, servers: servers.map((s) => s.guild.name) }
  }

  // A signed-out device: every socket it has open ends (events, voice and talk rooms).
  disconnectDevice(deviceId: string) {
    this.events.disconnectDevice(deviceId)
    this.voice.disconnectDevice(deviceId)
    void this.terminal.disconnectDevice(deviceId).catch((error) => console.error('[terminal] a shell of a signed-out device was not written as over:', error))
  }

  // CLI: the same as End access in the owner's app.
  private async removePerson(name: string) {
    const { name: _shown, ...ended } = await this.fullAccess.end(name)
    const failed = ended.steps.filter((s) => !s.ok).map((s) => s.step)
    if (failed.length) throw new HttpError(500, `Not everything was done (${failed.join(', ')}). Run it again.`)
    return { removed: name, ...ended }
  }

  private upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
    let pathname: string
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname
    } catch {
      return false
    }
    if (pathname === '/client/voice') {
      void this.voice.upgrade(req, socket, head)
      return true
    }
    if (pathname === RELAY_PATH) {
      this.siteRelay.upgradeBot(req, socket, head)
      return true
    }
    if (pathname === TERMINAL_RELAY_PATH) {
      this.terminal.upgradeBot(req, socket, head)
      return true
    }
    if (pathname === TERMINAL_CLIENT_PATH) {
      void this.terminal.upgradeClient(req, socket, head)
      return true
    }
    if (pathname !== '/client/events') return false
    void this.events.upgrade(req, socket, head)
    return true
  }
}
