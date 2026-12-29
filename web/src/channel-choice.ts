// A channel moved to another place or category, by the list, by its row in the settings or by its own settings: one writer for
// all three, so that a later choice waits for the one before it and none is sent for rights that are gone.

import { useLayoutEffect, useState } from 'react'
import { api, ApiError, type Channel } from './api.ts'
import { arranged, holdMoves } from './arrange.ts'
import { failureText } from './failure.ts'
import { can, P } from './perms.ts'
import { FORUM_TYPES } from './Forum.tsx'
import { byChannelOrder, byId, isDm, store, THREAD_TYPES } from './store.ts'
// A move or temporary loss of access keeps the draft. Explicit deletion ends
// this editor lifetime, even if the same id appears again before a save lands.
export const deletedDrafts = new Map<string, number>()
export const channelTarget = (channel: Channel, guild: string) => `${guild}:${channel.type}:${channel.id}:${deletedDrafts.get(channel.id) ?? 0}`
export const choiceKey = (target: string) => JSON.stringify([store.settingsViewer(), target])

// Both controls replace a whole field. Keep the latest choice visible across
// reopen, but let the previous write settle before sending its replacement.
type ChannelChoice = { parent_id: string | null } | { applied_tags: string[] }
type ChannelWrite = { pick: ChannelChoice | null; done: Promise<void>; uncertain?: boolean; handedOff?: boolean }
const channelChoices = new Map<string, ChannelWrite>()
const channelOrders = new Map<string, ChannelWrite>()
// Whether a control showing that choice heard it.
const choiceListeners = new Set<(key: string, error?: string) => boolean>()
const tellChoice = (key: string, error?: string) => {
  let heard = false
  for (const show of choiceListeners) heard = show(key, error) || heard
  return heard
}
const ACCESS_CHANGED = 'Channel access changed. Check this edit again.'
// A hub refusal that reaches no open control, or arrives after another
// account took over, waits for its own person on the same target.
const parkedChoices = new Map<string, string>()
store.onViewerChange(() => {
  channelOrders.clear()
  for (const [key, entry] of channelChoices) {
    entry.handedOff = true
    channelChoices.delete(key)
    tellChoice(key)
  }
})

// The row menu and drop targets must also see a pending Settings move.
export function channelParent(channel: Channel, guild: string) {
  const pick = channelChoices.get(choiceKey(channelTarget(channel, guild)))?.pick
  return pick && 'parent_id' in pick ? pick.parent_id : channel.parent_id ?? null
}

type ChannelMove = { id: string; position: number; parent_id?: string | null }
/** `channels`: those of the state, or as they are shown with the moves still on their way. */
export type OrderChannels = (source: Channel, channels: Channel[]) => ChannelMove[] | undefined

// Use listed rows only. A previously opened channel can still be cached
// after a full snapshot removes it from the list.
const listedChannel = (id: string) => {
  const state = store.data.state
  return state && byId(state.channels, id)
}

async function applyOrder(guild: string, moves: ChannelMove[], positions: Map<string, Channel>, current: () => Channel) {
  positions.clear()
  for (const move of moves) {
    const member = listedChannel(move.id)
    if (!member) throw new Error('The channel list changed. Move the channel again.')
    positions.set(move.id, member)
  }
  current()
  const { channels } = await api.reorderChannels(guild, moves)
  const source = current()
  // Validate the entire batch before merging any positions. The hub omits
  // unchanged rows, so accept an omission only at the confirmed position.
  const replies = new Map(channels.map(c => [c.id, c]))
  for (const move of moves) {
    const original = positions.get(move.id)!, live = listedChannel(move.id)!
    const result = replies.get(move.id) ?? live
    if ((result.guild_id ?? store.data.state?.guild.id) !== guild || result.type !== original.type ||
        result.position !== move.position || (move.parent_id !== undefined && result.parent_id !== move.parent_id) ||
        (live.position !== original.position && live.position !== move.position) ||
        (live.parent_id !== original.parent_id && (move.parent_id === undefined || live.parent_id !== move.parent_id))) {
      throw new Error('The channel list changed. Check the order again.')
    }
  }
  for (const { id, position } of moves) {
    const live = listedChannel(id)!
    if (live.position !== position) store.apply('CHANNEL_UPDATE', { ...live, position })
  }
  return replies.get(source.id) ?? current()
}

export function moveChannel(channel: Channel, guild: string, parent_id: string | null, order?: OrderChannels) {
  const key = choiceKey(channelTarget(channel, guild))
  channelWriter(channel, guild, key, order, 'sidebar')({ parent_id })
}

/** Where he let a channel or a category go: beside `target`, or, of a channel on a category, first in it. */
export function dropChannel(channel: Channel, guild: string, target: Channel, after: boolean) {
  const category = channel.type === 4, into = target.type === 4 && !category
  const inGuild = (c: Channel) => (c.guild_id ?? store.data.state?.guild.id) === guild
  const parentIn = (rows: Channel[]) => {
    const shown = new Set(rows.filter((c) => c.type === 4).map((c) => c.id))
    return (c: Channel) => (c.parent_id && shown.has(c.parent_id) ? c.parent_id : null)
  }
  const parent = category ? null : into ? target.id : parentIn(store.data.state?.channels.filter(inGuild) ?? [])(target)
  moveChannel(channel, guild, parent, (source, channels) => {
    // The preceding move can have changed the source's parent while
    // this drop was waiting. Rebuild one complete batch at dispatch.
    const rows = channels.filter(inGuild), currentParent = parentIn(rows)
    const list = category
      ? rows.filter((c) => c.id !== source.id && c.type === 4).sort(byChannelOrder)
      : rows.filter((c) => c.id !== source.id && c.type !== 4 && !THREAD_TYPES.has(c.type) && !isDm(c) && currentParent(c) === parent).sort(byChannelOrder)
    const index = list.findIndex((c) => c.id === target.id)
    if (!into && index < 0) return
    list.splice(into ? 0 : index + (after ? 1 : 0), 0, source)
    return list.flatMap((c, position) => {
      const reparent = c.id === source.id && !category && currentParent(c) !== parent
      return c.position !== position || reparent ? [{ id: c.id, position, ...(reparent ? { parent_id: parent } : {}) }] : []
    })
  })
}

export function useChannelChoice(channel: Channel, guild: string, target: string) {
  const key = choiceKey(target)
  const [shown, setShown] = useState(() => ({ key, pick: channelChoices.get(key)?.pick, error: undefined as string | undefined }))
  useLayoutEffect(() => {
    const show = (changed: string, reason?: string) => {
      if (changed !== key) return false
      setShown({ key, pick: channelChoices.get(key)?.pick, error: reason })
      return true
    }
    const parked = parkedChoices.get(key)
    parkedChoices.delete(key)
    show(key, parked && `An earlier change was not saved. ${parked}`)
    choiceListeners.add(show)
    return () => { choiceListeners.delete(show) }
  }, [key])

  return { choose: channelWriter(channel, guild, key), pick: shown.key === key ? shown.pick : undefined, error: shown.key === key ? shown.error : undefined }
}

export function channelWriter(channel: Channel, guild: string, key: string, order?: OrderChannels, origin: 'choice' | 'sidebar' | 'step' = 'choice') {
  return (pick: ChannelChoice) => {
    const viewer = store.viewerGuard()
    const step = origin === 'step'
    const tags = 'applied_tags' in pick
    const parent = tags ? channel.parent_id : pick.parent_id
    const previous = new Set<ChannelWrite>()
    const preceding = channelChoices.get(key)
    if (preceding) previous.add(preceding)
    // A button moves positions only. It must not publish a pending parent
    // or supersede a deliberate category selection waiting on this row.
    const position = channelOrders.get(choiceKey(`position:${guild}:${channel.id}`))
    if (position) previous.add(position)
    // A second move can shift a sibling even when its source differs.
    // Reserve the destination list and affected positions at gesture time,
    // including a sibling dragged out to a different list. Only wait for
    // earlier gestures, and recalculate the batch once those have settled.
    const positions = new Map<string, Channel>()
    const scopes: string[] = []
    if (order) {
      positions.set(channel.id, channel)
      let planned: ChannelMove[] = []
      // The plan can be refused only once earlier moves settle; send says why.
      try { planned = order(channel, store.data.state?.channels ?? []) ?? [] } catch { /* checked again in send */ }
      for (const move of planned) {
        const member = listedChannel(move.id)
        if (member) positions.set(member.id, member)
      }
      scopes.push(choiceKey(`order:${guild}:${channel.type === 4 ? 'categories' : parent ?? 'root'}`))
      for (const id of positions.keys()) scopes.push(choiceKey(`position:${guild}:${id}`))
      for (const scope of scopes) {
        const earlier = channelOrders.get(scope)
        if (earlier) previous.add(earlier)
      }
    }
    const current = () => !step && channelChoices.get(key) === entry
    const pending = () => store.data.pendingAccess?.has(guild) || store.data.pendingAccess?.has('*')
    // What authorised this write: the viewer's standing in the server and on
    // every row it touches. An access check that returns exactly this keeps it.
    const authority = () => {
      const state = store.data.state
      const server = state?.guilds?.find(g => g.id === guild)
      // Sorted: a write refills its positions in the order it sends them.
      const rows = [...new Set([channel.id, ...(parent ? [parent] : []), ...positions.keys()])].sort().map(id => {
        const row = order ? listedChannel(id) : store.channel(id)
        return row && [row.id, row.permissions ?? null, row.permission_overwrites ?? null]
      })
      return JSON.stringify([state?.me.id, server?.owner_id ?? null, server?.permissions ?? null, rows])
    }
    let granted = ''
    let checking = false
    let retired = false
    // Every waiting write that is retired tells the person: the control that
    // shows it if one does, a step through its own promise, else a notice.
    let untold = false
    const retire = () => {
      if (retired) return
      retired = true
      if (step) return
      if (current()) {
        entry.pick = null
        untold = !tellChoice(key, ACCESS_CHANGED)
      }
    }
    const sameGuild = (c: Channel) => (c.guild_id ?? store.data.state?.guild.id) === guild
    const liveRow = () => {
      const row = order ? listedChannel(channel.id) : store.channel(channel.id)
      const destination = parent ? (order ? listedChannel(parent) : store.channel(parent)) : undefined
      if (retired || !viewer() || pending() || !row || row.type !== channel.type || !sameGuild(row) ||
          (parent && (!destination || !sameGuild(destination)))) throw new Error('Channel access changed. Check this edit again.')
      if (tags) {
        if (row.parent_id !== parent || !destination || !FORUM_TYPES.has(destination.type) ||
            (!can(P.MANAGE_THREADS, row) && row.owner_id !== store.data.state?.me.id)) throw new Error('Check this post again.')
        const available = destination.available_tags ?? []
        const changed = available.filter(t => !!row.applied_tags?.includes(t.id) !== pick.applied_tags.includes(t.id))
        if (pick.applied_tags.some(id => !available.some(t => t.id === id)) ||
            (changed.some(t => t.moderated) && !can(P.MANAGE_THREADS, destination))) throw new Error('Check this post’s tags again.')
      } else if (!can(P.MANAGE_CHANNELS, row) || (destination && (destination.type !== 4 || (!step && !can(P.MANAGE_CHANNELS, destination))))) {
        throw new Error('Choose a current category in this server.')
      }
      for (const original of positions.values()) {
        const live = listedChannel(original.id)
        if (!live || !sameGuild(live) || live.type !== original.type || !can(P.MANAGE_CHANNELS, live)) {
          throw new Error('Channel access changed. Check this edit again.')
        }
      }
      return row
    }
    // A revoke and regrant may both happen while the panel is closed.
    // Check every accepted snapshot, even without an access event.
    const check = () => {
      try { liveRow() } catch { retire() }
      if (checking && !pending()) {
        checking = false
        if (authority() !== granted) retire()
      }
    }
    const snapshot = store.onSnapshot(check)
    const event = store.onEvent((type, data) => {
      if (type === 'RESYNC') retire()
      // The access check itself waits for its snapshot. Anything else that
      // lands while the check is out cannot be verified, so it retires.
      else if (pending()) {
        if ((type === 'ACCESS_CHANGED' || type === 'CHANNEL_PERMISSIONS_UPDATE') && !retired) checking = true
        else retire()
      } else if (data?.id === channel.id || data?.id === parent || positions.has(data?.id)) check()
    })
    // An access check still out when this write's turn comes: wait for its
    // snapshot rather than refuse, and retire if it never comes.
    const settled = () => new Promise<void>(resolve => {
      const finish = () => { clearTimeout(limit); off(); resolve() }
      const off = store.onSnapshot(() => { if (!pending()) finish() })
      const limit = setTimeout(() => { retire(); finish() }, 10_000)
    })
    const send = async () => {
      for (const earlier of previous) await earlier.done
      if (checking && pending() && !retired) await settled()
      // An order can also move siblings. A subsequent parent choice must
      // never discard that batch. Simple replacement choices may coalesce.
      if (retired || !viewer()) return
      if (!tags && [...previous].some(earlier => earlier.uncertain)) {
        entry.uncertain = true
        throw new Error('The previous move could not be confirmed. Check the channel and try again.')
      }
      if (!current() && !order) return
      const before = liveRow()
      const moves = order?.(before, store.data.state?.channels ?? [])
      if (order && !moves) throw new Error('The channel list changed. Move the channel again.')
      if (moves && !moves.length) return
      let result: Channel
      try {
        result = moves ? await applyOrder(guild, moves, positions, liveRow) : await api.patchChannel(channel.id, pick)
      } catch (e) {
        // A lost response does not establish whether the move committed.
        // Do not dispatch a waiting replacement on that assumption.
        if (!tags && (!(e instanceof ApiError) || !e.status || e.status >= 500)) entry.uncertain = true
        throw e
      }
      const live = liveRow()
      if (step || (order && channel.type === 4)) return
      const value = (row: Channel) => tags ? row.applied_tags ?? [] : row.parent_id ?? null
      const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
      const wanted = tags ? pick.applied_tags : pick.parent_id
      if (result.id !== channel.id || result.type !== channel.type || (result.guild_id ?? store.data.state?.guild.id) !== guild ||
          (tags && result.parent_id !== parent) || !equal(tags ? result.applied_tags : result.parent_id, wanted) ||
          (!equal(value(live), value(before)) && !equal(value(live), wanted))) throw new Error('This channel changed. Check this edit again.')
      // Keep the previous accepted value underneath the pending choice in
      // case its replacement is refused. Never copy unrelated receipt fields.
      if (!equal(value(live), wanted)) store.apply(tags ? 'THREAD_UPDATE' : 'CHANNEL_UPDATE', { ...live, ...pick })
    }
    // Where it stands on the page meanwhile, from where the page shows it now.
    const shownMoves = () => {
      if (!order) return [{ id: channel.id, parent_id: parent }]
      const shown = arranged(store.data.state?.channels ?? []), source = byId(shown, channel.id)
      try { return (source && order(source, shown)) ?? [] } catch { return [] }
    }
    let release: (() => void) | undefined
    let error: string | undefined
    // Only the hub's own refusal says the change was not made.
    let refused = false
    const entry: ChannelWrite = {
      pick,
      done: Promise.resolve().then(send).catch(e => {
        error = failureText(e)
        refused = e instanceof ApiError && e.status >= 400 && e.status < 500
      }).finally(() => {
        release?.()
        snapshot()
        event()
        for (const scope of scopes) if (channelOrders.get(scope) === entry) channelOrders.delete(scope)
        if (untold && viewer() && current()) store.fail(ACCESS_CHANGED)
        if (origin === 'choice' && refused && error && entry.handedOff) parkedChoices.set(key, error)
        if (!current()) return
        channelChoices.delete(key)
        if (!retired) {
          const heard = tellChoice(key, error)
          if (origin === 'sidebar' && error) store.fail(error)
          else if (origin === 'choice' && refused && error && !heard) parkedChoices.set(key, error)
        }
      }),
    }
    granted = authority()
    release = tags ? undefined : holdMoves(shownMoves())
    for (const scope of scopes) channelOrders.set(scope, entry)
    if (step) return entry.done.then(() => {
      if (!viewer()) return
      if (retired) throw new Error(ACCESS_CHANGED)
      if (error) throw new Error(error)
    })
    channelChoices.set(key, entry)
    tellChoice(key)
    return entry.done
  }
}
