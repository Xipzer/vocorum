// The app's icon, chosen on this device. The set is in one place: web/src/app-icons.json (ids and
// names, in the picker's order, the first the default) and web/public/icons/<id>.svg (the tiles),
// all drawn from the one logo mark by scripts/app-icons.mjs; nothing here knows a colour or the mark.
// In a browser the tab's icon follows. An installed app changes its own (feature app-icon: the
// Home Screen icon on iPhone and iPad, the Dock or taskbar icon while open on a computer) and keeps
// the choice itself; it offers only the ids its build carries (app_icons().choices).

import { useSyncExternalStore } from 'react'
import list from './app-icons.json'
import retired from './app-icons-retired.json'
import { appCan, appReady, invoke, native as installed } from './native.ts'

export type AppIcon = { id: string; name: string; only?: string }
// Glass is drawn by iOS alone (`only`): it is a choice for a Home Screen, not for a tab, a computer or a button of ours.
const EVERY: AppIcon[] = list
const APP_ICONS = EVERY.filter((i) => !i.only)
const FIRST = APP_ICONS[0]!.id
const KEY = 'appIcon'
export const iconUrl = (id: string) => `/icons/${id}.svg`
// A tab draws its icon at 16 pixels, where a metal finish would only blur the mark: its small cut.
const tabUrl = (id: string) => `/icons/small/${id}.svg`

type Native = { current: string; choices: string[]; scope: 'home' | 'running' }
const known = (id: string | null, of = APP_ICONS): id is string => Boolean(id) && of.some((i) => i.id === id)
// A choice that was taken out becomes its twin.
const twin = (id: string | null) => (id && (retired as Record<string, string>)[id]) || id
// The iOS confirmation can outlive the Settings page. Finish writes in tap order, even
// across a remount, and always roll back to the last choice the app confirmed.
let pending: Promise<string> | null = null

function artwork(id: string | null, of = APP_ICONS) {
  const v = twin(id)
  return known(v, of) ? v : FIRST
}
/** This browser's choice (a browser keeps it; an app keeps its own). */
export const savedAppIcon = () => artwork(read(KEY))

function read(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}

// Home belongs to this web view, even when a shell owns the device icon.
// An absent choice follows the theme. Never initialise it from the device.
const HOME = 'homeIcon'
export const THEME_ICON = 'theme'
const homeIcons = [{ id: THEME_ICON, name: 'Theme' }, ...APP_ICONS]
function savedHome() {
  const id = twin(read(HOME))
  return known(id) ? id : THEME_ICON
}
let home = savedHome()
const homeListeners = new Set<() => void>()
function subscribeHome(notify: () => void) {
  homeListeners.add(notify)
  return () => { homeListeners.delete(notify) }
}
function syncHome() {
  const id = savedHome()
  if (home === id) return
  home = id
  for (const notify of homeListeners) notify()
}
function pickHome(id: string) {
  try {
    if (id === THEME_ICON) localStorage.removeItem(HOME)
    else if (known(id)) localStorage.setItem(HOME, id)
  } catch { return }
  syncHome()
}
export function useHomeIcon() {
  return { current: useSyncExternalStore(subscribeHome, () => home), offered: homeIcons, pick: pickHome }
}

function tab(id: string) {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  // The default stays the page's own file.
  if (link) link.href = id === FIRST ? '/favicon.svg' : tabUrl(id)
}

// Keep the device read, optimistic choice and rollback across Settings remounts.
let state = { current: FIRST, offered: installed ? [] : APP_ICONS, scope: null as Native['scope'] | null }
const listeners = new Set<() => void>()
function show(current: string, scope = state.scope, offered = state.offered) {
  state = { current, scope, offered }
  for (const notify of listeners) notify()
}

let loading = false
async function load() {
  if (loading || state.scope) return
  loading = true
  try {
    await appReady
    if (!appCan('app-icon')) return
    const n = await invoke<Native>('app_icons')
    show(artwork(n.current, EVERY), n.scope, (n.scope === 'home' ? EVERY : APP_ICONS).filter(i => n.choices.includes(i.id)))
  } catch {
    // Keep the default and retry on the next mount, e.g. when Settings opens.
  } finally { loading = false }
}
function subscribe(notify: () => void) {
  listeners.add(notify)
  if (installed) void load()
  return () => { listeners.delete(notify) }
}

function pick(id: string) {
  if (!state.offered.some(i => i.id === id)) return
  if (!installed) {
    try {
      if (id === FIRST) localStorage.removeItem(KEY)
      else localStorage.setItem(KEY, id)
    } catch { return }
    tab(id)
    show(id)
    return
  }
  if (!state.scope) return
  const write = (pending ?? Promise.resolve(state.current)).then(async previous => {
    try {
      const result = await invoke<{ current: string }>('set_app_icon', { id })
      return artwork(result.current, EVERY)
    } catch { return previous }
  })
  pending = write
  show(id)
  void write.then(confirmed => {
    if (pending !== write) return
    pending = null
    show(confirmed)
  })
}

export function useAppIcon() {
  const now = useSyncExternalStore(subscribe, () => state)
  // An installed app offers only the icons its build carries: `fewer` when it lacks one of those every place has. One it
  // cannot draw is just not there.
  return { ...now, fewer: now.scope !== null && now.offered.length > 0 && APP_ICONS.some((i) => !now.offered.includes(i)), pick }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', e => {
    if (e.key === HOME || e.key === null) syncHome()
  })
}
if (installed) void load()
else if (typeof window !== 'undefined') {
  const sync = () => {
    const current = savedAppIcon()
    if (current === state.current) return
    tab(current)
    show(current)
  }
  sync()
  window.addEventListener('storage', e => { if (e.key === KEY || e.key === null) sync() })
}
