// Converters from Prisma DB rows to Discord API object shapes.
// Uses discord-api-types for return types. Return type annotations enforce
// type safety -- the compiler rejects missing/wrong fields. We avoid blanket
// `as Type` casts which silently bypass that checking.
//
// Exceptions where `as` is still used (each documented inline):
// - APIChannel return: union type that can't be satisfied without knowing
//   the concrete channel variant at compile time
// - APIMessage return: has many optional fields set conditionally
// - JSON.parse results: returns `any`, needs a type annotation
//
// For enum bitfield "zero" values (no flags set), we use a small helper
// that keeps the cast localized to one place.

import { createHash } from 'node:crypto'
import { snowflakeDate } from './snowflake.js'
import { FORUM_TYPES, parseTags, type ForumTag } from './forum-tags.js'
import {
  GuildMemberFlags,
  GuildSystemChannelFlags,
  Locale,
  MessageFlags,
  RoleFlags,
  ThreadMemberFlags,
} from 'discord-api-types/v10'
import type {
  APIAttachment,
  APIUser,
  APIGuild,
  APIChannel,
  APIMessage,
  APIGuildMember,
  APIRole,
  APIThreadMember,
  GuildFeature,
} from 'discord-api-types/v10'
import type {
  User,
  Guild,
  Channel,
  Message,
  GuildMember,
  Role,
  ThreadMember,
} from './generated/client.js'

// Discord bitfield enums don't include 0 as a member, but 0 is a valid
// value meaning "no flags set". This helper keeps the cast in one place.
function noFlags<T>(): T {
  return 0 as T
}

// Format a Date as ISO 8601 with +00:00 offset instead of Z.
// Twilight's timestamp parser rejects the Z suffix due to minimum length checks.
export function isoTimestamp(date: Date): string {
  return date.toISOString().replace('Z', '+00:00')
}

export function userToAPI(user: User): APIUser {
  return {
    id: user.id,
    username: user.username,
    discriminator: user.discriminator,
    avatar: user.avatar,
    bot: user.bot,
    system: user.system,
    flags: user.flags,
    global_name: user.globalName,
    // mfa_enabled is required by twilight when deserializing the READY payload.
    mfa_enabled: false,
  } as APIUser
}

export function roleToAPI(role: Role): APIRole {
  return {
    id: role.id,
    name: role.name,
    color: role.color,
    hoist: role.hoist,
    position: role.position,
    permissions: role.permissions,
    managed: role.managed,
    mentionable: role.mentionable,
    flags: role.flags ? RoleFlags.InPrompt : noFlags<RoleFlags>(),
    icon: undefined,
    unicode_emoji: undefined,
    colors: undefined as unknown as APIRole['colors'],
  }
}

export function channelToAPI(channel: Channel): APIChannel {
  // APIChannel is a discriminated union of 12 channel types keyed by `type`.
  // We build the shape generically because the concrete variant is only
  // known at runtime. The `as APIChannel` cast is justified -- it's a
  // single-hop cast on an object that has all the fields discord.js reads.
  const isThread =
    channel.type === 10 || channel.type === 11 || channel.type === 12

  const base = {
    id: channel.id,
    type: channel.type,
    guild_id: channel.guildId ?? undefined,
    name: channel.name ?? undefined,
    // null, not absent, like Discord: clients keep an absent field's old value.
    topic: channel.topic ?? null,
    parent_id: channel.parentId ?? null,
    position: channel.position,
    last_message_id: channel.lastMessageId ?? undefined,
    rate_limit_per_user: channel.rateLimitPerUser,
    ...(FORUM_TYPES.has(channel.type) && { available_tags: parseTags<ForumTag[]>(channel.availableTags, []) }),
    // Only posts in a forum carry applied_tags.
    ...(isThread && channel.appliedTags != null && { applied_tags: parseTags<string[]>(channel.appliedTags, []) }),
    ...(isThread
      ? {
          owner_id: channel.ownerId ?? undefined,
          message_count: channel.messageCount,
          member_count: channel.memberCount,
          total_message_sent: channel.totalMessageSent,
          thread_metadata: {
            archived: channel.archived,
            auto_archive_duration: channel.autoArchiveDuration,
            // Older imports have no archive time. Their row creation date is the import day.
            archive_timestamp: (
              channel.archiveTimestamp ?? snowflakeDate(channel.id)
            ).toISOString().replace('Z', '+00:00'),
            locked: channel.locked,
          },
        }
      : {}),
  }

  return base as APIChannel
}

export function memberToAPI(
  member: GuildMember & { user: User },
): APIGuildMember {
  return {
    user: userToAPI(member.user),
    nick: member.nick ?? undefined,
    roles: JSON.parse(member.roles) as string[],
    joined_at: isoTimestamp(member.joinedAt),
    deaf: member.deaf,
    mute: member.mute,
    flags: noFlags<GuildMemberFlags>(),
  }
}

export function guildToAPI(guild: Guild & { roles: Role[] }): APIGuild {
  return {
    id: guild.id,
    name: guild.name,
    icon: guild.icon,
    splash: null,
    discovery_splash: null,
    owner_id: guild.ownerId,
    afk_channel_id: null,
    afk_timeout: 300,
    verification_level: 0,
    default_message_notifications: 0,
    explicit_content_filter: 0,
    roles: guild.roles.map(roleToAPI),
    emojis: [],
    features: JSON.parse(guild.features) as GuildFeature[],
    mfa_level: 0,
    application_id: null,
    system_channel_id: null,
    system_channel_flags: noFlags<GuildSystemChannelFlags>(),
    rules_channel_id: null,
    vanity_url_code: null,
    description: guild.description,
    banner: null,
    premium_tier: 0,
    preferred_locale: Locale.EnglishUS,
    public_updates_channel_id: null,
    nsfw_level: 0,
    premium_progress_bar_enabled: false,
    safety_alerts_channel_id: null,
    stickers: [],
    // hub_type, incidents_data, region are missing in Gelbpunkt/twilight 0.16
    // used by the gateway-proxy main branch. Our remorses/twilight 0.16-updated
    // fork ignores unknown struct fields, so these are safe to include.
    region: '',
    hub_type: null,
    incidents_data: null,
  }
}

// Stored as user objects (or bare ids from older rows).
function parseMentions(raw: string): APIUser[] {
  try {
    const list = JSON.parse(raw) as Array<APIUser | string>
    return list.map((u) => (typeof u === 'string' ? ({ id: u } as APIUser) : u))
  } catch {
    return []
  }
}

export type StoredInteraction = { id: string; type: number; name?: string; user: APIUser; interacted_message_id?: string }

export function interactionFields(stored: StoredInteraction) {
  return {
    interaction_metadata: {
      id: stored.id,
      type: stored.type,
      user: stored.user,
      authorizing_integration_owners: {},
      ...(stored.name && { name: stored.name, command_type: 1 }),
      ...(stored.interacted_message_id && { interacted_message_id: stored.interacted_message_id }),
    },
    ...(stored.name && { interaction: { id: stored.id, type: stored.type, name: stored.name, user: stored.user } }),
  }
}

export function attachmentsToAPI(message: { flags: number; attachments: string }): APIAttachment[] {
  const attachments = JSON.parse(message.attachments) as Array<APIAttachment & { mirror_voice_source?: unknown; missing?: unknown }>
  if (!(message.flags & MessageFlags.IsVoiceMessage)) return attachments
  return attachments.flatMap((a) => {
    // The mirror can be waiting for a later local file upload. Only expose a playable
    // attachment once its bytes exist; its archive lookup key is not part of the API.
    if (!('mirror_voice_source' in a)) return [a]
    const { mirror_voice_source: _source, ...file } = a
    return !file.url || file.missing ? [] : [file]
  })
}

const HAS_SNAPSHOT = 1 << 14

// This projection is shared by live events and readers. A stored poll may
// describe the importing reader's ballot, never the recipient's. Only a
// viewer-specific projection can add that back from the local ballots.
function neutralPolls(extra: Record<string, unknown>) {
  const pending = [extra]
  while (pending.length) {
    const message = pending.pop()!
    const poll = message['poll'] as { results?: { answer_counts?: unknown } } | undefined
    const counts = poll?.results?.answer_counts
    if (Array.isArray(counts)) for (const count of counts) {
      if (count && typeof count === 'object') count.me_voted = false
    }
    const snapshots = message['message_snapshots']
    if (Array.isArray(snapshots)) for (const snapshot of snapshots) {
      if (snapshot?.message && typeof snapshot.message === 'object') pending.push(snapshot.message)
    }
  }
}

// Compare the stored message, before any per-viewer decorations. Edits from
// a bot or an import can change a card or a file without advancing the clock.
export function deleteRevision(m: Message): string {
  return createHash('sha256').update(JSON.stringify([
    m.id, m.channelId, m.authorId, m.timestamp, m.editedTimestamp, m.type, m.content,
    m.attachments, m.embeds, m.components, m.flags, m.messageReference, m.extra,
  ])).digest('hex')
}

// Written by an agent of another hub's owner (`writer.friend`): people read it, no bot is given it (gateway.ts keptFrom).
const FRIEND_WROTE = '"writer":{"friend":'
export const friendWrote = (m: { extra: string | null }) => m.extra?.includes(FRIEND_WROTE) === true
export const NOT_A_FRIENDS = { OR: [{ extra: null }, { NOT: { extra: { contains: FRIEND_WROTE } } }] }

export function messageToAPI(
  message: Message,
  author: User,
  guildId?: string,
  member?: GuildMember & { user: User },
): APIMessage {
  const { writer, ...extra } = message.extra ? (JSON.parse(message.extra) as Record<string, unknown>) : {}
  if (extra['poll'] || extra['message_snapshots']) neutralPolls(extra)
  // Discord sets HAS_SNAPSHOT on every forward. Here it follows from the snapshot the message
  // carries, so forwards stored before this have it too.
  const snapshots = extra['message_snapshots']
  const flags = message.flags | (Array.isArray(snapshots) && snapshots.length ? HAS_SNAPSHOT : 0)
  // Build with all required fields in the literal, then spread optional
  // fields conditionally. The `as APIMessage` at the end is needed because
  // the optional fields (guild_id, member, webhook_id, etc.) aren't part
  // of the literal's inferred type when their conditions are false.
  const base = {
    id: message.id,
    channel_id: message.channelId,
    // `writer`: who speaks, where the author alone does not say it (server.ts messageWriter).
    author: { ...userToAPI(author), ...(writer ? { writer } : {}) },
    content: message.content,
    timestamp: isoTimestamp(message.timestamp),
    edited_timestamp: message.editedTimestamp ? isoTimestamp(message.editedTimestamp) : null,
    tts: message.tts,
    mention_everyone: message.mentionEveryone,
    mentions: parseMentions(message.mentions),
    mention_roles: JSON.parse(message.mentionRoles) as string[],
    attachments: attachmentsToAPI(message),
    embeds: JSON.parse(message.embeds),
    pinned: message.pinned,
    type: message.type,
    ...(flags ? { flags } : {}),
    // Always present, an empty list too, as Discord sends it: a client that lays an update over
    // the message it holds would otherwise keep buttons that were taken off.
    components: message.components ? JSON.parse(message.components) : [],
    ...(guildId ? { guild_id: guildId } : {}),
    ...(member
      ? (() => {
          const { user: _u, ...partialMember } = memberToAPI(member)
          return { member: partialMember }
        })()
      : {}),
    ...(message.nonce ? { nonce: message.nonce } : {}),
    ...(message.webhookId ? { webhook_id: message.webhookId } : {}),
    ...(message.applicationId ? { application_id: message.applicationId } : {}),
    // A bot's answer to an interaction: who triggered it and, for a command, its name
    // (interaction_metadata, plus the older interaction field discord.js still reads).
    ...(message.interactionMetadata ? interactionFields(JSON.parse(message.interactionMetadata) as StoredInteraction) : {}),
    // Fields kept as they came from Discord or a bot (forwards, polls, stickers, calls).
    ...extra,
    delete_revision: deleteRevision(message),
    ...(message.messageReference
      ? { message_reference: JSON.parse(message.messageReference) }
      : {}),
  }

  return base as APIMessage
}

export function threadMemberToAPI(tm: ThreadMember): APIThreadMember {
  return {
    id: tm.channelId,
    user_id: tm.userId,
    join_timestamp: isoTimestamp(tm.joinedAt),
    flags: noFlags<ThreadMemberFlags>(),
  }
}
