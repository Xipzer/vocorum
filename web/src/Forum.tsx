// A forum channel (Discord's type 15): no messages of its own, only posts, each a thread.
// Shown as Discord does, a list of post cards newest activity first; a card opens its post.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { noChat } from './chat-open.ts'
import { AuthorAvatar } from './Avatar.tsx'
import { api, type Channel, type ForumTag, type HubState } from './api.ts'
import { Empty } from './Empty.tsx'
import { SearchField } from './Chat.tsx'
import { ChannelTopic } from './ChannelTopic.tsx'
import { ChannelsButton } from './ChannelsButton.tsx'
import { CustomEmoji, E, Emoji } from './emoji.tsx'
import { EmojiPicker } from './parts.ts'
import { FilterMenu } from './FilterMenu.tsx'
import { Icon } from './icons.tsx'
import { useKept } from './kept.ts'
import { Switch } from './Switch.tsx'
import { can, P } from './perms.ts'
import { agoIn, plain, topicText } from './text.ts'
import { shownAuthor, snowflakeGt, store, useLasts, useMessageCount, useStore } from './store.ts'
import { focusHome } from './live-rows.ts'
import { newPostsIn } from './api.ts'
import { useRowsGlide } from './rows-glide.ts'
import { FormError } from './ErrorNote.tsx'
import { PressButton } from './PressButton.tsx'
import { Act, Behind, Group, Item, TextSetting, Thing, useRoomy } from './SettingsKit.tsx'
import { failureText } from './failure.ts'
import { hubAway } from './writes.ts'
import { Waits } from './WaitRing.tsx'
import { inSentence, sideBySide } from './direction.ts'
import { hasNews } from './notify.ts'
import { modOf } from './shortcut-keys.ts'

const snowflakeTime = (id: string) => Number((BigInt(id) >> 22n) + 1420070400000n)

export const MAX_POST_TAGS = 5
export const MAX_FORUM_TAGS = 20
export const FORUM_TYPES = new Set([15, 16])

// A post's tags, in the forum's order; ids of deleted tags are left out.
export const postTags = (forum: Channel | undefined, post: Channel) => (forum?.available_tags ?? []).filter((t) => post.applied_tags?.includes(t.id))

const tagArt = (tag: ForumTag) => (tag.emoji_id ? <CustomEmoji id={tag.emoji_id} name={tag.emoji_name ?? 'emoji'} /> : tag.emoji_name ? <Emoji emoji={tag.emoji_name} /> : null)

export function TagChip({ tag, pressed, disabled, onClick }: { tag: ForumTag; pressed?: boolean; disabled?: boolean; onClick?: () => void }) {
  const inner = (
    <>
      {tagArt(tag)}
      <span className="forum-tag-name" dir="auto">{tag.name}</span>
    </>
  )
  if (!onClick) return <span className="forum-tag">{inner}</span>
  return (
    <button type="button" className="forum-tag" aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      {inner}
    </button>
  )
}

// Discord's Tags dropdown: every tag to tick, and Clear.
function TagMenu({ tags, picked, onChange }: { tags: ForumTag[]; picked: string[]; onChange: (ids: string[]) => void }) {
  const rows = tags.map((t) => ({ itemKey: t.id, label: t.name, art: tagArt(t), check: true, stays: true, checked: picked.includes(t.id), run: () => onChange(picked.includes(t.id) ? picked.filter((id) => id !== t.id) : [...picked, t.id]) }))
  return (
    <FilterMenu menu="Filter by tags" align="start" className="forum-tag forum-tag-trigger" aria-pressed={picked.length > 0} rows={[rows, [{ label: 'Clear', disabled: !picked.length, stays: true, run: () => onChange([]) }]]}>
      <Icon name="tag" size={14} />
      <span className="forum-tag-name">{picked.length ? `Tags · ${picked.length}` : 'Tags'}</span>
      <Icon name="down" size={12} />
    </FilterMenu>
  )
}

// A new post needs the forum's own current grant. A guild default cannot
// tell us whether the channel permits posting or applying moderated tags.
function usePostAccess(forum: Channel) {
  const pending = useStore(d => d.pendingAccess?.has('*') || d.pendingAccess?.has(forum.guild_id ?? d.state?.guild.id ?? ''))
  return pending || !forum.permissions ? null : can(P.SEND_MESSAGES, forum)
}

const PostCount = ({ id }: { id: string }) => useMessageCount(id) ?? 0

export function Forum({ channel, state, onMenu, onOpen, onSearch }: { channel: Channel; state: HubState; onMenu: () => void; onOpen: (id: string) => void; onSearch: () => void }) {
  useLayoutEffect(() => noChat(channel.id))
  const seen = useStore((d) => d.seen)
  const lasts = useLasts()
  const [filters, setFilters] = useState<Record<string, string[]>>({})
  const [composing, setComposing] = useState(false)
  const tags = channel.available_tags ?? []
  const filter = (filters[channel.id] ?? []).filter((id) => tags.some((t) => t.id === id))
  const setFilter = (ids: string[]) => setFilters((f) => ({ ...f, [channel.id]: ids }))
  const toggle = (id: string) => setFilter(filter.includes(id) ? filter.filter((x) => x !== id) : [...filter, id])
  const canPost = usePostAccess(channel)
  const topic = topicText(channel.topic)
  const list = useRef<HTMLDivElement>(null)
  useRowsGlide(list, channel.id)
  const posts = state.threads
    .filter((t) => t.parent_id === channel.id && (!filter.length || Boolean(t.applied_tags?.some((id) => filter.includes(id)))))
    .sort((a, b) => Number(Boolean(a.thread_metadata?.archived)) - Number(Boolean(b.thread_metadata?.archived)) || snowflakeTime(lasts[b.id] ?? b.id) - snowflakeTime(lasts[a.id] ?? a.id))
  return (
    <section className="chat forum" role="main" aria-label={plain(channel.name ?? '')}>
      <header className="chat-header">
        <ChannelsButton onMenu={onMenu} />
        <div className="chat-titles">
          <div className="crumbs">
            <span className="chat-title">
              <Icon name="forum" size={18} className="title-icon" />
              <span className="title-text" dir="auto">
                <E>{channel.name}</E>
              </span>
            </span>
          </div>
          {topic && <span className="chat-sub"><ChannelTopic topic={topic} /></span>}
        </div>
        <span className="chat-actions">
          <SearchField onSearch={onSearch} guildId={channel.guild_id ?? state.guild.id} />
        </span>
      </header>
      <div ref={list} className="forum-posts">
        {(tags.length > 0 || (canPost && !composing)) && (
          <div className="forum-bar">
            {tags.length > 0 && (
              <div className="forum-filter" role="group" aria-label="Filter by tag">
                <TagMenu tags={tags} picked={filter} onChange={setFilter} />
                <div className="forum-tags">
                  {tags.map((t) => (
                    <TagChip key={t.id} tag={t} pressed={filter.includes(t.id)} onClick={() => toggle(t.id)} />
                  ))}
                </div>
              </div>
            )}
            {/* Its place stays while a post is written: the tags beside it do not move. */}
            {canPost && (!composing || tags.length > 0) && (
              <button className="button success" style={composing ? { visibility: 'hidden' } : undefined} onClick={() => setComposing(true)}>
                <Icon name="plus" size={16} />
                New Post
              </button>
            )}
          </div>
        )}
        {composing && <NewPost key={state.me.id} forum={channel} onOpen={onOpen} onClose={() => setComposing(false)} onAgain={() => setComposing(true)} />}
        {posts.length === 0 ? (
          filter.length ? (
            <Empty icon="forum" title="No posts with these tags">
              <button type="button" className="link-button" onClick={() => setFilter([])}>
                Clear the tag filter
              </button>
            </Empty>
          ) : (
            <Empty icon="forum" title="No posts yet">
              Posts in this forum show here, each with its own conversation.
            </Empty>
          )
        ) : (
          posts.map((post) => {
            const owner = state.users.find((u) => u.id === post.owner_id)
            const last = lasts[post.id] ?? post.id
            const unread = hasNews(state, post)
            const applied = postTags(channel, post)
            return (
              <button key={post.id} data-opens={post.id} className={`forum-post${post.thread_metadata?.archived ? ' archived' : ''}${unread ? ' unread' : ''}`} onClick={() => onOpen(post.id)}>
                {applied.length > 0 && (
                  <span className="forum-post-tags">
                    {applied.map((t) => (
                      <TagChip key={t.id} tag={t} />
                    ))}
                  </span>
                )}
                <span className="forum-post-title" dir="auto">
                  <E>{post.name}</E>
                </span>
                <span className="forum-post-meta">
                  {owner && (
                    <span className="forum-post-owner">
                      <AuthorAvatar author={owner} channel={post} size="inline" />
                      <bdi><E>{shownAuthor(state, post.id, owner)}</E></bdi>
                    </span>
                  )}
                  <span className="forum-post-count num">
                    <Icon name="chat" size={14} />
                    <PostCount id={post.id} />
                  </span>
                  <span className="num">{agoIn(snowflakeTime(last))}</span>
                  {post.thread_metadata?.archived && <span>Archived</span>}
                </span>
              </button>
            )
          })
        )}
      </div>
    </section>
  )
}

// Discord's "New post": a title, tags and a first message; posting opens the new post.
function NewPost({ forum, onOpen, onClose, onAgain }: { forum: Channel; onOpen: (id: string) => void; onClose: () => void; onAgain: () => void }) {
  const { value: { name, content, tags, went }, change, send, cancel, waiting } = useKept(`post:${forum.id}`, () => ({ name: '', content: '', tags: [] as string[], went: null as { as: string; words: string } | null }), newPostsIn(forum.id), (post) => (post.name.trim() || post.content.trim() ? post : null))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Still on the forum when the hub answers: only then does the new post open. A reader who
  // went elsewhere meanwhile stays there; the post is in the forum's list either way.
  const here = useRef(true)
  useEffect(() => () => void (here.current = false), [])
  const canPost = usePostAccess(forum)
  const available = forum.available_tags
  const missingList = tags.length > 0 && !available
  // A deleted tag leaves the draft. A restricted tag stays selected until
  // its author removes it or regains access, including across a refusal.
  if (canPost !== null && available) {
    const retained = tags.filter(id => available.some(t => t.id === id))
    if (retained.length !== tags.length) change({ tags: retained })
  }
  const selected = available?.filter(t => tags.includes(t.id)) ?? []
  const restricted = canPost !== null && !can(P.MANAGE_THREADS, forum) ? selected.filter(t => t.moderated) : []
  const ready = canPost && !missingList && !restricted.length && name.trim() && content.trim() && !busy
  const post = () => {
    if (!ready) return
    const viewer = store.viewerGuard()
    setBusy(true)
    setError(null)
    // Kept with the words: an app that ended before the answer finds them here again, and pressed once more it is the same post.
    const body = { name: name.trim(), content: content.trim(), ...(tags.length && { applied_tags: tags }) }, words = JSON.stringify(body)
    const as = went?.words === words ? went.as : crypto.randomUUID()
    change({ went: { as, words } })
    send(api.newPost(forum.id, body, as), 'The post was not made.')
      .then(({ thread }) => {
        if (!viewer()) return
        store.apply('THREAD_CREATE', thread)
        if (here.current) onOpen(thread.id)
      })
      .catch((e: Error) => {
        if (!viewer()) return
        setError(failureText(e, 'The post was not made.'))
        setBusy(false)
        if (!hubAway(e)) change({ went: null })
      })
  }
  return (
    <form
      className="forum-new"
      {...focusHome}
      onSubmit={(e) => {
        e.preventDefault()
        post()
      }}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <input dir="auto" className="settings-input forum-new-title" readOnly={busy} autoFocus maxLength={100} placeholder="Post title" aria-label="Post title" value={name} onChange={(e) => change({ name: e.target.value })} />
      {!forum.permissions ? (
        <div className="forum-tags">{selected.map(tag => <TagChip key={tag.id} tag={tag} />)}</div>
      ) : <TagPicker forum={forum} picked={tags} disabled={busy || !canPost} onChange={(tags) => change({ tags })} />}
      {restricted.length > 0 && (
        <div role="status" data-row-action="">
          Only moderators can apply {sideBySide(restricted.map(t => t.name), ', ')}.{' '}
          {restricted.map(t => <button key={t.id} type="button" className="link-button" disabled={busy || !canPost}
            onClick={() => change({ tags: tags.filter(id => id !== t.id) })}>Remove {inSentence(t.name)}</button>)}
        </div>
      )}
      <textarea
        dir="auto"
        readOnly={busy}
        className="settings-input"
        rows={4}
        placeholder="Write the first message"
        aria-label="First message"
        value={content}
        onChange={(e) => change({ content: e.target.value })}
        onKeyDown={(e) => { if (e.key === 'Enter' && modOf(e)) { e.preventDefault(); post() } }}
      />
      {canPost === null ? <div role="status">Posting permissions are not confirmed.</div>
        : !canPost ? <div role="status">You cannot post in this forum.</div>
        : missingList && <div role="status">Selected tags are unavailable.</div>}
      <FormError>{error}</FormError>
      <div className="forum-new-actions">
        <button type="button" className="button" onClick={() => { cancel({ says: 'Post discarded', open: onAgain }); onClose() }}>
          Cancel
        </button>
        <button type="submit" className="button success" disabled={!ready}>
          <Waits on={busy} failed={!!error} says={waiting && 'Waiting for the hub'}>Post</Waits>
        </button>
      </div>
    </form>
  )
}

// Up to 5 of the forum's tags. Moderated tags are only offered to people with Manage Threads, as on Discord.
export function TagPicker({ forum, picked, onChange, disabled }: { forum: Channel; picked: string[]; onChange: (ids: string[]) => void; disabled?: boolean }) {
  const moderator = can(P.MANAGE_THREADS, forum)
  const tags = (forum.available_tags ?? []).filter((t) => moderator || !t.moderated)
  if (!tags.length) return null
  const full = picked.length >= MAX_POST_TAGS
  return (
    <div className="forum-tags forum-tag-picker" role="group" aria-label="Tags">
      {tags.map((t) => {
        const on = picked.includes(t.id)
        return <TagChip key={t.id} tag={t} pressed={on} disabled={disabled || (!on && full)} onClick={() => onChange(on ? picked.filter((id) => id !== t.id) : [...picked, t.id])} />
      })}
    </div>
  )
}

const tagEmoji = (picked: string) => {
  const custom = /^<a?:(\w+):(\d+)>$/.exec(picked)
  return custom ? { emoji_id: custom[2]!, emoji_name: custom[1]! } : { emoji_id: null, emoji_name: picked }
}

// A save sends the forum's whole list, so one made while another is out would undo it. Each waits
// its turn, also across closing and reopening the settings, and changes the list as it is by then.
const tagSaves = new Map<string, Promise<unknown>>()
function saveTags(forumId: string, change: (tags: ForumTag[]) => ForumTag[]) {
  const viewer = store.settingsViewer()
  const save = async () => {
    if (viewer !== store.settingsViewer()) return
    const channel = await api.patchChannel(forumId, { available_tags: change(store.channel(forumId)?.available_tags ?? []) })
    if (viewer === store.settingsViewer()) store.apply('CHANNEL_UPDATE', channel)
  }
  const turn = (tagSaves.get(forumId) ?? Promise.resolve()).then(save, save)
  tagSaves.set(forumId, turn)
  const done = () => { if (tagSaves.get(forumId) === turn) tagSaves.delete(forumId) }
  turn.then(done, done)
  return turn
}

// A forum's tags in its settings, as Discord's: up to 20, each with an emoji, a name and
// whether only moderators (Manage Threads) may apply it. Every change saves at once.
const NEW_TAG = 'new'
export function ForumTagsEditor({ forum, disabled, run, said }: { forum: Channel; disabled: boolean; /** Shows a refusal; true once saved. */ run: (save: () => Promise<unknown>) => Promise<boolean>; /** That refusal, where a page behind a row would cover it. */ said: ReactNode }) {
  const tags = forum.available_tags ?? []
  const [name, setName] = useState('')
  const [emoji, setEmoji] = useState<{ emoji_id: string | null; emoji_name: string | null }>({ emoji_id: null, emoji_name: null })
  // tag: the one whose emoji is picked; null is the new tag's.
  const [picker, setPicker] = useState<{ anchor: DOMRect; tag: string | null } | null>(null)
  const [adding, setAdding] = useState(false)
  const save = (change: (tags: ForumTag[]) => ForumTag[]) => run(() => saveTags(forum.id, change))
  // Its posts keep it, so it comes back as it was, at its place.
  const remove = (tag: ForumTag) => {
    const at = tags.findIndex((t) => t.id === tag.id), viewer = store.settingsViewer()
    return save((now) => now.filter((t) => t.id !== tag.id)).then((gone) => {
      if (gone) store.offerBack('Tag removed', async () => { if (viewer === store.settingsViewer()) await saveTags(forum.id, (now) => (now.some((t) => t.id === tag.id) ? now : [...now.slice(0, at), tag, ...now.slice(at)])) }, 'The tag is not back.')
      return gone
    })
  }
  const edit = (id: string, change: Partial<ForumTag>) => save((now) => now.map((t) => (t.id === id ? { ...t, ...change } : t)))
  // The new tag's name and emoji stay in the form until the hub has them.
  const add = async () => {
    if (!name.trim() || disabled || adding) return false
    setAdding(true)
    const saved = await save((now) => [...now, { id: '', name: name.trim(), moderated: false, ...emoji }])
    setAdding(false)
    if (!saved) return false
    setName('')
    setEmoji({ emoji_id: null, emoji_name: null })
    return true
  }
  const picked = picker && (
    <EmojiPicker
      anchor={picker.anchor}
      guildId={forum.guild_id}
      onPick={(picked) => {
        if (picker.tag === null) setEmoji(tagEmoji(picked))
        else void edit(picker.tag, tagEmoji(picked))
        setPicker(null)
      }}
      onClose={() => setPicker(null)}
    />
  )
  const roomy = useRoomy(), [at, setAt] = useState<string | null>(null), emojiRow = useRef<HTMLElement>(null)
  if (!roomy) {
    const art = (t: { emoji_id: string | null; emoji_name: string | null }) => tagArt(t as ForumTag) ?? <Icon name="tag" size={26} />
    const tag = tags.find((t) => t.id === at), back = () => setAt(null)
    const pick = (of: { emoji_id: string | null; emoji_name: string | null }, id: string | null) => (
      <Item own={emojiRow} hears={{ 'aria-haspopup': 'dialog' }} label="Emoji" value={tagArt(of as ForumTag) ?? 'None'} opens={() => !disabled && setPicker({ anchor: emojiRow.current!.getBoundingClientRect(), tag: id })} />
    )
    return (
      <>
        {tags.map((t) => <Item key={t.id} lead={<span className="settings-tag-sign">{art(t)}</span>} label={t.name} value={t.moderated ? 'Moderators only' : undefined} opens={() => setAt(t.id)} />)}
        {tags.length < MAX_FORUM_TAGS && !disabled && <Act icon="plus" opens onPress={() => setAt(NEW_TAG)}>Add a tag</Act>}
        {tag && (
          <Behind title="Tag" onBack={back}>
            <Thing picture={<span className="settings-thing-sign">{tagArt(tag) ?? <Icon name="tag" size={34} />}</span>} name={tag.name} />
            <Group>
              <TextSetting target={`tag:${tag.id}`} label="Tag Name" value={tag.name} max={20} disabled={disabled} onSave={(v) => saveTags(forum.id, (now) => now.map((t) => (t.id === tag.id ? { ...t, name: v } : t)))} />
              {pick(tag, tag.id)}
              <Item label="Moderators only"><Switch label={`Only moderators apply ${inSentence(tag.name)}`} checked={tag.moderated} disabled={disabled} onChange={(on) => edit(tag.id, { moderated: on })} /></Item>
            </Group>
            {said}
            {!disabled && <Group><Act last icon="trash" onPress={() => remove(tag)}>Remove</Act></Group>}
          </Behind>
        )}
        {at === NEW_TAG && (
          <Behind title="Add a tag" onBack={back}>
            <Group>
              <form className="settings-field" onSubmit={(e) => { e.preventDefault(); void add().then((added) => added && back()) }}>
                <label className="settings-label" htmlFor="new-tag">Tag Name</label>
                <input id="new-tag" dir="auto" className="settings-input" maxLength={20} readOnly={adding} value={name} onChange={(e) => setName(e.target.value)} />
              </form>
              {pick(emoji, null)}
            </Group>
            {said}
            <div className="settings-actions end"><PressButton className="button success" disabled={!name.trim()} onPress={() => add().then((added) => { if (added) back(); return added })}>Add</PressButton></div>
          </Behind>
        )}
        {!tag && at !== NEW_TAG && said}
        {picked}
      </>
    )
  }
  const emojiButton = (value: { emoji_id: string | null; emoji_name: string | null }, tag: string | null, label: string) => (
    <button type="button" className="icon-button forum-tag-emoji" aria-label={label} disabled={disabled || (tag === null && adding)} onClick={(e) => setPicker({ anchor: e.currentTarget.getBoundingClientRect(), tag })}>
      {value.emoji_id ? <CustomEmoji id={value.emoji_id} name={value.emoji_name ?? 'emoji'} /> : value.emoji_name ? <Emoji emoji={value.emoji_name} /> : <Icon name="smile" />}
    </button>
  )
  return (
    <div className="forum-tag-editor" {...focusHome}>
      {tags.map((t) => (
        <div key={t.id} className="forum-tag-row" data-row-action="">
          {emojiButton(t, t.id, `Emoji for ${t.name}`)}
          <input
            dir="auto"
            className="settings-input"
            aria-label="Tag Name"
            maxLength={20}
            defaultValue={t.name}
            disabled={disabled}
            onBlur={(e) => {
              const next = e.target.value.trim()
              if (!next) e.target.value = t.name
              else if (next !== t.name) void edit(t.id, { name: next })
            }}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          />
          <label className="forum-tag-moderated">
            <Switch label={`Only moderators apply ${inSentence(t.name)}`} checked={t.moderated} disabled={disabled} onChange={(on) => edit(t.id, { moderated: on })} />
            <span>Moderators only</span>
          </label>
          <button type="button" className="icon-button" aria-label={`Remove ${t.name}`} disabled={disabled} onClick={() => void remove(t)}>
            <Icon name="trash" />
          </button>
        </div>
      ))}
      {tags.length < MAX_FORUM_TAGS && !disabled && (
        <form
          className="forum-tag-row"
          onSubmit={(e) => {
            e.preventDefault()
            void add()
          }}
        >
          {emojiButton(emoji, null, 'Emoji for the new tag')}
          <input dir="auto" className="settings-input" aria-label="New tag name" placeholder="Tag Name" maxLength={20} readOnly={adding} value={name} onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="button" disabled={!name.trim() || adding}>
            Add tag
          </button>
        </form>
      )}
      {picked}
    </div>
  )
}
