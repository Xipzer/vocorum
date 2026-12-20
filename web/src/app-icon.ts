// The app's icon, chosen on this device. The set is in one place: web/src/app-icons.json (ids and
// names, in the picker's order, the first the default) and web/public/icons/<id>.svg (the tiles),
// all drawn from the one logo mark by scripts/app-icons.mjs; nothing here knows a colour or the mark.
// In a browser the tab's icon follows. An installed app changes its own (feature app-icon: the
// Home Screen icon on iPhone and iPad, the Dock or taskbar icon while open on a computer) and keeps
// the choice itself; it offers only the ids its build carries (app_icons().choices).

import { useEffect, useState } from 'react'
import list from './app-icons.json'
import retired from './app-icons-retired.json'
import { appCan, invoke, native as installed } from './native.ts'

export type AppIcon = { id: string; name: string }
export const APP_ICONS: AppIcon[] = list
const FIRST = APP_ICONS[0]!.id
const KEY = 'appIcon'
export const iconUrl = (id: string) => `/icons/${id}.svg`
// A tab draws its icon at 16 pixels, where a metal finish would only blur the mark: its small cut.
const tabUrl = (id: string) => `/icons/small/${id}.svg`

type Native = { current: string; choices: string[]; scope: 'home' | 'running' }
const known = (id: string | null): id is string => Boolean(id) && APP_ICONS.some((i) => i.id === id)
// A choice that was taken out becomes its twin.
const twin = (id: string | null) => (id && (retired as Record<string, string>)[id]) || id
// The iOS confirmation can outlive the Settings page. Finish writes in tap order, even
// across a remount, and always roll back to the last choice the app confirmed.
let pending: Promise<string> | null = null

/** This browser's choice (a browser keeps it; an app keeps its own). */
export const savedAppIcon = (): string => {
  const v = twin(localStorage.getItem(KEY))
  return known(v) ? v : FIRST
}

function tab(id: string) {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  // The default stays the page's own file.
  if (link) link.href = id === FIRST ? '/favicon.svg' : tabUrl(id)
}

/** The row's state: the icons this device can show, the one in use, and where it applies. */
export function useAppIcon() {
  const [native, setNative] = useState<Native | null>(null)
  const [current, setCurrent] = useState(() => installed ? FIRST : savedAppIcon())
  useEffect(() => {
    if (!appCan('app-icon')) return
    let live = true
    const load = async () => {
      if (pending) await pending
      if (!live) return
      const n = await invoke<Native>('app_icons')
      if (!live) return
      setNative(n)
      const id = twin(n.current)
      setCurrent(known(id) ? id : FIRST)
    }
    void load().catch(() => {})
    return () => void (live = false)
  }, [])
  const offered = native ? APP_ICONS.filter((i) => native.choices.includes(i.id)) : APP_ICONS
  const pick = (id: string) => {
    // Shown as picked at once: on iPhone and iPad the app answers only after iOS's own notice is
    // dismissed, and nothing asks it again while that is open.
    setCurrent(id)
    if (native) {
      const write = (pending ?? Promise.resolve(current)).then((previous) =>
        invoke<{ current: string }>('set_app_icon', { id }).then((n) => n.current, () => previous))
      pending = write
      void write.then((confirmed) => {
        if (pending !== write) return
        pending = null
        setCurrent(confirmed)
      })
      return
    }
    if (id === FIRST) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, id)
    tab(id)
  }
  return { offered, current, pick, scope: native?.scope ?? null }
}

if (typeof document !== 'undefined' && typeof localStorage !== 'undefined' && !installed && savedAppIcon() !== FIRST) tab(savedAppIcon())
