// Forum tags as on Discord: a forum (or media channel) has up to 20 available_tags,
// a post (a thread in it) up to 5 applied_tags, by tag id.

import { generateSnowflake } from './snowflake.js'

export type ForumTag = { id: string; name: string; moderated: boolean; emoji_id: string | null; emoji_name: string | null }

export const FORUM_TYPES = new Set([15, 16])
export const MAX_AVAILABLE_TAGS = 20
export const MAX_APPLIED_TAGS = 5

const SNOWFLAKE = /^\d{1,20}$/

export function parseTags<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

// The new list of a forum's tags, or why it is refused. A tag keeps its id when it names one of
// `before` (or any id, for a copy of Discord's own); one without gets a new id.
export function readAvailableTags(value: unknown, before: ForumTag[], { keepIds = false } = {}): ForumTag[] | string {
  if (!Array.isArray(value)) return 'available_tags must be a list'
  if (value.length > MAX_AVAILABLE_TAGS) return `A forum has at most ${MAX_AVAILABLE_TAGS} tags`
  const known = new Set(before.map((t) => t.id))
  const out: ForumTag[] = []
  for (const raw of value as Array<Record<string, unknown>>) {
    if (!raw || typeof raw !== 'object') return 'Each tag is an object'
    const name = typeof raw['name'] === 'string' ? raw['name'].trim() : ''
    if (!name || name.length > 20) return 'A tag name is 1 to 20 characters'
    const id = raw['id'] != null ? String(raw['id']) : ''
    const emojiId = raw['emoji_id'] != null && raw['emoji_id'] !== '' ? String(raw['emoji_id']) : null
    if (emojiId && !SNOWFLAKE.test(emojiId)) return 'emoji_id must be a snowflake'
    const emojiName = typeof raw['emoji_name'] === 'string' && raw['emoji_name'] ? raw['emoji_name'].slice(0, 32) : null
    const tag = { id: SNOWFLAKE.test(id) && (keepIds || known.has(id)) && !out.some((t) => t.id === id) ? id : generateSnowflake(), name, moderated: raw['moderated'] === true, emoji_id: emojiId, emoji_name: emojiId ? null : emojiName }
    out.push(tag)
  }
  return out
}

// A post's tag ids, each one of its forum's, or why they are refused.
export function readAppliedTags(value: unknown, available: ForumTag[]): string[] | string {
  if (!Array.isArray(value)) return 'applied_tags must be a list of tag ids'
  const ids = [...new Set(value.map(String))]
  if (ids.length > MAX_APPLIED_TAGS) return `A post has at most ${MAX_APPLIED_TAGS} tags`
  const unknown = ids.find((id) => !available.some((t) => t.id === id))
  return unknown ? `Unknown tag ${unknown}` : ids
}
