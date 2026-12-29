// "Open on Another Device": the menu row and the list of his devices that are connected now, and, on the
// device that is asked, the notice he presses (src/open-elsewhere.ts). Nothing opens by itself.
// And what this device cannot confirm: the button that asks for it on those of his devices that can.
import { useEffect, useRef, useState } from 'react'
import { api, type AskedOn, type ConfirmHere, type OpenHere } from './api.ts'
import { deviceIcon, DeviceSign } from './device-sign.tsx'
import { Icon } from './icons.tsx'
import { goTo } from './layers.ts'
import { FormError } from './ErrorNote.tsx'
import { failureText } from './failure.ts'
import { focusHome } from './live-rows.ts'
import { unavailable, waiting } from './ModelMenus.tsx'
import { sessionActions, type SheetAction, type SheetSpec } from './Sheet.tsx'
import { byId, dmName, isDm, store, useStore } from './store.ts'
import { plain, together } from './text.ts'
import { isPhone } from './viewport.ts'
import { Waits } from './WaitRing.tsx'
import { inSentence, sideBySide } from './direction.ts'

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

const CONFIRMS = /^#\/(requests\/[0-9a-f]{12}|x\/terminal|settings\/(?:secrets|backup|health))$/
const either = (names: string[]) => names.length > 2 ? 'another device' : sideBySide(names, ' or ')
const every = (names: string[]) => together(names.map(inSentence))

/** Whether this device has a passkey or a key of its own to confirm with, and which others of his have. An older hub does not say: then as before. */
export function useConfirmers(): { here: boolean; others: string[] } {
  const on = useStore((d) => d.state?.confirm_on), me = useStore((d) => d.state?.device?.id)
  return on && me ? { here: on.some((d) => d.id === me), others: on.filter((d) => d.id !== me).map((d) => d.name) } : { here: true, others: [] }
}

function askedWords(devices: AskedOn[]) {
  const told = devices.filter((d) => d.how !== 'waits').map((d) => d.name), waits = devices.filter((d) => d.how === 'waits').map((d) => d.name)
  return told.length ? `Sent to ${every(told)}.` : `Open Vocorum on ${either(waits)}. It is waiting there.`
}

/** In the place of a button this device could only fail at: asks for the confirm on those of his devices that can give it. */
export function ConfirmElsewhere({ url, verb, className = 'button success' }: { url: string; verb: string; className?: string }) {
  const { others } = useConfirmers()
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!others.length) return <p className="confirm-elsewhere-note">None of your devices can confirm this yet. <button type="button" className="link-button" onClick={() => sessionActions.settings?.('devices')}>{isPhone() ? 'Add another device' : 'Add your phone'}</button></p>
  // A phone where one of his can: that is what he reaches for.
  const icons = others.map((name) => deviceIcon(name, null))
  const icon = (['handset', 'tablet', 'monitor'] as const).find((i) => icons.includes(i))!
  const ask = () => {
    const viewer = store.viewerGuard()
    setBusy(true)
    setError(null)
    void api.confirmElsewhere(url).then(({ devices }) => { if (viewer()) setSaid(askedWords(devices)) }, (e) => { if (viewer()) setError(failureText(e, 'Not sent. Try again.')) }).finally(() => setBusy(false))
  }
  return (
    <>
      <button type="button" className={className} disabled={busy} onClick={ask}><Waits icon={icon} soon on={busy} failed={!!error}>{`${verb} on ${either(others)}`}</Waits></button>
      {said && !error && <p className="confirm-elsewhere-note" role="status">{said}</p>}
      <FormError>{error}</FormError>
    </>
  )
}

/** What waits on another device of his for a confirm that this one can give. Gone when it is decided anywhere. */
export function ConfirmHereNotice() {
  const [offer, setOffer] = useState<{ d: ConfirmHere; viewer: () => boolean; key: number } | null>(null)
  const key = useRef(0)
  useEffect(() => {
    // He came by the alert, or was there already: the notice for the same place says nothing new.
    let last = ''
    const gone = (url: string) => setOffer((o) => (o?.d.url === url ? null : o))
    const off = store.onEvent((type, d) => {
      if (type === 'CONFIRM_OVER') gone(d?.url)
      // The line was cut, and what is over may have been told meanwhile. Whether a request is, the list says.
      if (type === 'RESYNC') setOffer((o) => (o?.d.kind === 'request' ? o : null))
      if (type === 'CONFIRM_HERE' && typeof d?.url === 'string' && CONFIRMS.test(d.url) && d.url !== last && d.url !== location.hash) setOffer({ d: d as ConfirmHere, viewer: store.viewerGuard(), key: ++key.current })
    })
    let forget = 0
    const there = () => {
      const url = location.hash
      if (!CONFIRMS.test(url) || !store.data.state?.confirm_on) return
      last = url
      window.clearTimeout(forget)
      forget = window.setTimeout(() => { last = '' }, 15_000)
      gone(url)
      void api.confirmOpened(url).catch(() => {})
    }
    there()
    window.addEventListener('hashchange', there)
    return () => { off(); window.clearTimeout(forget); window.removeEventListener('hashchange', there) }
  }, [])
  const decided = useStore((s) => offer?.d.kind === 'request' && s.requests.some((r) => offer.d.url === `#/requests/${r.id}` && r.status !== 'pending'))
  if (!offer || !offer.viewer() || decided) return null
  const { from, url, title, kind } = offer.d
  const close = () => setOffer(null)
  return (
    <div key={offer.key} className="notice open-here" {...focusHome} data-row-action="" data-edge="waiting" role="status" aria-live="polite">
      <DeviceSign name={from.name} platform={from.platform} size={24} />
      <button type="button" className="notice-body" onClick={() => { close(); goTo(url) }}>
        <span className="notice-head"><b>From {inSentence(from.name)}</b></span>
        <span className="notice-text" dir="ltr">{kind === 'request' ? `Approve: ${inSentence(plain(title))}` : `Open ${inSentence(title)}`}</span>
      </button>
      <button type="button" className="notice-close" aria-label="Dismiss" onClick={close}><Icon name="close" size={16} /></button>
    </div>
  )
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
      <DeviceSign name={from.name} platform={from.platform} size={24} />
      <button type="button" className="notice-body" onClick={() => { close(); goTo(url) }}>
        <span className="notice-head"><b>From {inSentence(from.name)}</b></span>
        <span className="notice-text" dir="ltr">Open {kind === 'message' && 'a message in '}{inSentence(name)}</span>
      </button>
      <button type="button" className="notice-close" aria-label="Dismiss" onClick={close}><Icon name="close" size={16} /></button>
    </div>
  )
}
