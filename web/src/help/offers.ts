// What this hub and this app do not have is not in Help: a page about it would lead nowhere. Asked of the same places that show or
// leave out the feature itself.

import { useEffect, useState } from 'react'
import { GROUPS, TOPICS, type Found, type Group } from '../../../src/help/topics.ts'
import { api } from '../api.ts'
import { canLock } from '../AppLock.tsx'
import { hasAsked } from '../Asked.tsx'
import { mayConnect } from '../friends/connect.ts'
import { mayShare } from '../guests/guests.ts'
import { appCan } from '../native.ts'
import { passesOn } from '../pass-list.ts'
import { canManageMany } from '../pick-threads.ts'
import { store, useStore } from '../store.ts'
import { TERMINAL_FEATURE } from '../terminal-live.ts'
import { hasToday } from '../Today.tsx'

const has = (feature: string) => store.data.state?.features?.includes(feature) === true
const owner = () => store.data.state?.hub_owner !== false
// What only the hub can say, asked once as Help opens. Until it answers, both are taken to run.
let runs: { talk: boolean; services: boolean } | null = null

const OFFERED: Record<string, () => boolean> = {
  schedule: () => store.data.reminders !== null, remind: () => store.data.reminders !== null, bookmark: () => store.data.bookmarks !== null,
  today: hasToday, asked: hasAsked, bulk: canManageMany, share: mayShare, connect: mayConnect, 'friend-agents': mayConnect, pass: passesOn,
  docked: () => has('dock-v1') && owner() && appCan('dock'),
  talk: () => Boolean(store.data.state?.talk) || (owner() && runs?.talk !== false),
  'talk-away': () => OFFERED['talk']!(), speed: () => OFFERED['talk']!(),
  'add-computer': () => has('add-computer-v1') && owner(), terminal: () => has(TERMINAL_FEATURE) && owner(), services: () => owner() && runs?.services !== false,
  project: owner, invite: owner, leave: owner, plan: owner, load: owner, stuck: owner, backup: owner, secrets: owner, 'every-browser': owner, move: () => owner() && (has('discord-bring') || has('discord-move')), both: () => owner() && has('discord-servers'),
  'open-elsewhere': () => has('open-elsewhere'), lock: canLock, 'felt-wrong': () => owner() && has('telemetry'), 'on-this-computer': owner,
}
export const offered = (id: string) => OFFERED[id]?.() ?? true

/** The groups as this person has them. */
export function useHelp(): { groups: Group[]; topics: Found[] } {
  const asks = useStore(() => owner() && has('extras')), online = useStore((d) => d.online)
  const [, heard] = useState(runs)
  useEffect(() => {
    if (runs || !asks || !online) return
    void Promise.all([api.extras(), api.services()]).then(([extras, services]) => {
      runs = { talk: extras.some((e) => e.id === 'talk'), services: services.available }
      heard(runs)
    }, () => {})
  }, [asks, online])
  // One text for all of it: the page is drawn anew only when something came or went.
  const absent = () => TOPICS.filter((t) => !offered(t.id)).map((t) => t.id).join()
  useStore(absent)
  const gone = absent()
  const without = new Set(gone.split(','))
  return { groups: GROUPS.map((g) => ({ ...g, topics: g.topics.filter((t) => !without.has(t.id)) })).filter((g) => g.topics.length), topics: TOPICS.filter((t) => !without.has(t.id)) }
}
