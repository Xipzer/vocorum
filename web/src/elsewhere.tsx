// "Open on Another Device": the menu row and the list of his devices that are connected now, and, on the
// device that is asked, the notice he presses (src/open-elsewhere.ts). Nothing opens by itself.
import { useEffect, useRef, useState } from 'react'
import { api, type OpenHere } from './api.ts'
import { deviceIcon } from './device-icon.ts'
import { Icon } from './icons.tsx'
import { goTo } from './layers.ts'
import { focusHome } from './live-rows.ts'
import { unavailable, waiting } from './ModelMenus.tsx'
import type { SheetAction, SheetSpec } from './Sheet.tsx'
import { byId, dmName, isDm, store, useStore } from './store.ts'
import { plain } from './text.ts'

const TITLE = 'Open on Another Device'

/** The menu row that offers `url` (a place in the app) on his other devices; none on a hub that cannot. */
export function elsewhereRow(url: string, show: (spec: SheetSpec) => void, at?: SheetSpec['at']): SheetAction[] {
  if (!store.data.state?.features?.includes('open-elsewhere')) return []
  const spec = () => elsewhereSheet(url, at)
  return [{ label: TITLE, icon: 'monitor', run: () => show(spec()), more: spec }]
}

/** The same row for a file of the chat on screen, by its address on the hub; none for one that is not the hub's. */
export function fileElsewhere(file: string, show: (spec: SheetSpec) => void, at?: SheetSpec['at']): SheetAction[] {
  const chat = /^#\/c\/(\d+)/.exec(location.hash)?.[1], id = /\/attachments\/(\d+)\//.exec(file)?.[1]
  return chat && id ? elsewhereRow(`#/c/${chat}?w=a:${id}`, show, at) : []
}

function elsewhereSheet(url: string, at?: SheetSpec['at']): SheetSpec {
  const send = (id: string, name: string) => void api.openOn(id, url).then(
    ({ reached }) => (reached ? store.notice(`Sent to ${name}`) : store.fail(`Not sent. Open Vocorum on ${name} first.`)),
    (e) => store.fail(e),
  )
  const later = api.devices().then(({ devices }): SheetSpec => {
    const there = devices.filter((d) => d.online && !d.current)
    return { title: TITLE, at, groups: [there.length
      ? there.map((d) => ({ itemKey: d.id, label: d.name, icon: deviceIcon(d.name, d.app?.platform), run: () => send(d.id, d.name) }))
      : [{ label: 'No other device has Vocorum open', disabled: true, run: () => {} }]] }
  }).catch((e) => unavailable(TITLE, [], e))
  return { title: TITLE, at, groups: [waiting('Looking for your devices')], later, again: () => elsewhereSheet(url, at) }
}

/** What another device of his asked this one to show: a notice that stays until he presses it or puts it away. */
export function OpenHereNotice() {
  const [offer, setOffer] = useState<{ d: OpenHere; viewer: () => boolean; key: number } | null>(null)
  const key = useRef(0)
  useEffect(() => {
    const off = store.onEvent((type, d) => {
      if (type === 'OPEN_HERE' && typeof d?.url === 'string' && d.url.startsWith('#/c/')) setOffer({ d: d as OpenHere, viewer: store.viewerGuard(), key: ++key.current })
    })
    return () => { off() }
  }, [])
  const state = useStore((s) => s.state)
  const chat = offer && state && (byId(state.channels, offer.d.chat_id) ?? byId(state.threads, offer.d.chat_id))
  if (!offer || !state || !offer.viewer()) return null
  const { from, url, title, kind } = offer.d
  const name = plain(title ?? '') || (chat && isDm(chat) ? dmName(chat, state.me.id) : 'A chat')
  const close = () => setOffer(null)
  return (
    <div key={offer.key} className="notice open-here" {...focusHome} data-row-action="" data-edge="info" role="status" aria-live="polite">
      <Icon name={deviceIcon(from.name, from.platform)} size={24} />
      <button type="button" className="notice-body" onClick={() => { close(); goTo(url) }}>
        <span className="notice-head"><b>From {from.name}</b></span>
        <span className="notice-text">Open {kind === 'message' ? `a message in ${name}` : name}</span>
      </button>
      <button type="button" className="notice-close" aria-label="Dismiss" onClick={close}><Icon name="close" size={16} /></button>
    </div>
  )
}
