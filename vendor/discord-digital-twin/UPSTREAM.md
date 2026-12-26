# Changes to discord-digital-twin since 0.2.0

This copy of discord-digital-twin (author: remorses, MIT) is vendored in Vocorum, a
self-hosted chat hub that serves the twin to real bots and people. This file lists what
Vocorum changed against the npm release 0.2.0, grouped by theme, so the author can pick
what to take upstream.

Already on upstream main (0165a68) and so not new here: guild command GET, POST, PATCH
and DELETE routes, `PATCH /guilds/:id/channels`, `getGuildChannels()`, and channel
order by position then id.

"Twin test" means a file in `tests/` here. "Hub test" means a file in Vocorum's own
`tests/` folder, which needs the hub and does not travel with the twin.

## 1. Database: node:sqlite driver, indexes, persistent files

- `src/node-sqlite.ts` gives Prisma's libsql adapter a client built on Node's
  `node:sqlite`. `@libsql/client` kept native memory for every statement it ran and a
  long-running server grew by hundreds of MB a day. Needs Node 22.16 or 24+.
- New indexes on Message (channel, id) and (channel, timestamp, id), Channel parentId,
  guildId and starterMessageId, and ThreadMember userId. History pages, thread lookups
  and search stayed slow on a 400k-message database without them.
- `PRAGMA cache_size = -8000` bounds the page cache.
- A file database is seeded once (only when it has no guild), and `applySchema` adds
  columns that are missing from older files with `ALTER TABLE`.
- `snowflake.ts`: `snowflakeDate`, `compareSnowflakes`, `sqlSnowflakeNewer`. Ids grew
  from 18 to 19 digits in 2022, so comparing them as text sorts them wrong.
- Tests: all twin tests run on the new driver. Hub tests: memory, history-after, backup.

## 2. Gateway-proxy mode: client users, guild membership, presence

- `setGatewayClientUser` lets a client token act as its own bot user (READY user,
  message author, reactions, voice) instead of the shared bot.
- `setGatewayClientGuilds` sends GUILD_CREATE or GUILD_DELETE to live sessions, as when a
  bot is added to or removed from a server. `createGuild` makes a new guild at runtime.
- `revokeGatewayClient` closes live sessions with 4004; `reidentifyGatewayClient` with
  4009. `gatewayClientKey` lets the host store only a hash of each client secret.
- `directAudience` limits DM channel events and REST to the clients in that DM.
- Presence: `simulatePresenceUpdate` sends PRESENCE_UPDATE only to clients with the
  GUILD_PRESENCES intent, invisible shows as offline, and GUILD_CREATE carries the
  presences. A bot's op 3 activity and IDENTIFY presence are kept (`gatewayActivities`).
- Twin tests: gateway-proxy, hub-hooks (revoke). Hub tests: bot-own-user, bot-activity,
  user-status, dms, guild-create.

## 3. Host extension hooks

- `extension` (`HttpExtension`): extra HTTP routes and WebSocket upgrades on the same
  port, an `accept` check for every request (a Host allowlist), a per-Host gateway URL,
  and `apiRoute` for the host's own `/api` routes after auth.
- `threadStarted` (told which registered client started a thread, before the thread is announced).
- `channelMessage` and `channelMessageDelete` (run around a bot's channel post or edit, and its
  delete) and `interactionAudience` (which clients get a click).
- `storeAttachment` stores bot uploads somewhere other than `data:` URIs and can report
  image width and height. `memberPermissions` sets `member.permissions` and
  `app_permissions` on interactions.
- `observeDispatches`, `observeGatewayConnections`, `sendToGatewayToken`, `attachServer`
  (serve the same app on a second listener), and `port`/`host` options.
- `start()` is `prepare()` then `listen()`. A host that must know its clients before
  anyone reaches it opens the port with `listen()` once it does: until then a client
  finds the port closed and tries again, instead of an Identify closed with 4004.
- Twin test: hub-hooks. Hub tests: extensions, origins, interaction-scope, hub-starting.

## 4. Private (ephemeral) replies

- `src/private-replies.ts` keeps ephemeral replies out of the message table, like
  Discord, where they are never channel messages. They live 15 minutes and go only to
  the person who triggered the interaction.
- An ephemeral deferral is answered in private or refused (10008), never in public.
  Sending `flags: EPHEMERAL` to a plain channel route is refused.
- Twin test: interactions ("an ephemeral deferral..."). Hub tests: interactions, thinking.browser.

## 5. Interactions

- Tokens are random (`itk.` plus 32 bytes), checked in constant time, expire after 15
  minutes, and webhook routes must match the application. `resolveRouteScope` refuses
  short tokens. Before, a guessable token reached any interaction.
- A deferral posts Discord's "is thinking..." message (LOADING flag), and the first
  edit or follow-up fills it in without marking it edited.
- Responses carry `interaction_metadata` (and the older `interaction`).
- Only one callback can acknowledge; a failed callback leaves the interaction open.
  `expireInteraction` closes the 3 second window (10062 afterwards).
- Webhook routes reach only the original response and its own follow-ups.
- Slash options of type user, role, mentionable, channel and attachment carry
  `data.resolved`. So do user, role, mentionable and channel selects (new
  `componentType`). Only members, roles and channels of the same guild resolve.
- Modal submits take `components` with selects, radio groups, checkboxes, text displays
  and file uploads, with the ids Discord echoes.
- A guild command's create, edit, delete or bulk overwrite tells observers (never bots)
  `GUILD_APPLICATION_COMMANDS_UPDATE` with the guild and application, so a host can give
  people the new list. Discord sends people no such event.
- Twin tests: interactions, gateway-proxy. Hub tests: interactions, interaction-scope,
  slash-options.browser, modal-fields.browser, commands-live.

## 6. Messages and REST coverage

- A route reaches a message only if it is in that channel (10008 otherwise). Editing
  another author's message answers 50005.
- Forwards (`message_reference` type 1) store a `message_snapshots` copy, only from the
  same guild, and get the HAS_SNAPSHOT flag. Polls, stickers and other fields are kept in
  a new `extra` column. `mentions` are stored and returned.
- PATCH a message can keep, drop or add attachments.
- A file sent with a message keeps the `description` its `attachments` entry gives it, up to 1024 characters.
- Pins: both the new `/messages/pins` routes and the older `/pins` ones, with
  CHANNEL_PINS_UPDATE and the "pinned a message" system line.
- `GET /channels/:id/threads/archived/public|private`.
- A thread from a message takes the message's id, the message carries `thread` and
  HAS_THREAD, and system or LOADING messages cannot start one (50021).
- Thread member count is the real count; THREAD_MEMBERS_UPDATE on join and leave.
- A reaction is dispatched only when it changed something: a repeated PUT or DELETE
  (`changeReaction`, for bots and simulated users) is answered and is no news.
- New simulators: reactions, pins, thread from a message, archive, join and leave,
  channel create, update and delete, roles, members, profile and guild updates, and
  person messages with mentions, `mention_everyone`, `mention_roles`, flags and nonce.
- `mirror*` methods copy users, channels and messages from real Discord under their own
  ids. Mirrored messages reach observers only, never bots.
- Twin test: messages (mention_everyone). Hub tests: message-actions, mirror, threads,
  history-after, community, fields.
- `PATCH /channels/:id` takes `parent_id` (a category of the same guild, or null) and
  `position`, as Discord does. A thread's or a category's parent is refused with 50035.
  Before, both were dropped and the answer was 200. Twin test: guilds.

## 7. Forum tags

- `src/forum-tags.ts`: forums and media channels have up to 20 `available_tags`, posts
  up to 5 `applied_tags`, checked as Discord does (50035 on bad input).
- Creating a forum post needs a first message, and that message has the post's id.
- Hub tests: forum-tags, forum-tags.browser. No twin test yet.

## 8. Gateway hardening and fixes

- 1 MiB frame limit, a 3 second IDENTIFY timeout (4003), and a cap on sessions that
  have not identified (oldest dropped first, per address except loopback).
- A malformed request or upgrade loses only its own socket; HTTP errors answer 400 or
  500 instead of hanging.
- GUILD_CREATE lists active threads only, as Discord does. TYPING_START from the bot
  reaches observers.
- `close()` terminates sockets and `stopServer` closes keep-alive connections, so stop
  does not wait 30 seconds.
- The server keeps an idle connection for 65 seconds (`KEEP_ALIVE_MS`) instead of Node's 5,
  so a client that asks every few seconds, or once a minute, stays on one connection. A
  stop still closes idle connections at once.
- `resume_gateway_url` follows the Host or `gatewayUrlOverride`.
- The server binds 127.0.0.1 by default.
- Hub tests: security, voice, private-keepalive.

## 9. Voice

- Voice works for client users, not only the shared bot.
- `sendFrame` relays live Opus from a person to everyone else in the channel, with
  Speaking and a new talk spurt after 500 ms of silence. `onAudio` sees every frame and
  `record = false` stops buffering on a long-running server.
- `voiceStates()`, self mute and deafen on `setUserVoiceChannel`.
- `admit`: the host can refuse a client's voice join (no state change, no voice server).
- If voice fails to start (no openssl) the rest still runs. The certificate lasts 10
  years instead of 1 day.
- Twin test: voice. Hub tests: voice, mirror-voice.

## 10. Serializer fixes

- `topic` and `parent_id` are `null` instead of absent, so clients clear old values.
- Option `fixedRole(name)`: a role of such a name is not a bot's to change, nor may it give another role one (403, 50013).
- Option `rolePermissions(wanted, had)`: which permissions a bot may put into a role, new (`had` null) or there already (else 403, 50013).
- A thread's `archive_timestamp` falls back to its snowflake time, not the row time.
- HAS_SNAPSHOT, stored mentions, `interaction_metadata` and `extra` fields as above.
- Tests: covered by the interactions and messages twin tests.

## Packaging differences (vendoring only, not proposed)

`package.json` here drops `files`, the `build`, `generate` and `prepublishOnly` scripts
and the `prisma` dev dependency, pins `discord-api-types` 0.38.49, moves vitest to 5
and typescript to 7, and sets `private`. `src/generated` is committed already generated
from `schema.prisma`, and `src/schema.sql` carries hand-written comments on the new
indexes, so running `pnpm generate` upstream regenerates both and drops those comments.

The twin builds and tests on its own: with its own `tsconfig.json`, `tsc --noEmit` is clean,
and `vitest run` passes 63 tests in 8 files. Upstream needs Node 22.16 or newer for
`node:sqlite` (worth an `engines` entry).
