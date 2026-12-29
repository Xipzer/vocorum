// Connect with someone (docs/connect.md): one dialog. He makes a link and sends it, or puts in the one he was sent, sees
// whose it is, and says yes. What went wrong is said in the hub's own words.

import { useEffect, useRef, useState, type ClipboardEvent } from 'react'
import type { Message } from '../api.ts'
import { api, ApiError } from '../api.ts'
import { connectLinkIn, connectPageLink } from '../../../src/connect-words.ts'
import { Avatar } from '../Avatar.tsx'
import { Confirm } from '../Confirm.tsx'
import { Dialog } from '../Dialog.tsx'
import { FormError } from '../ErrorNote.tsx'
import { view } from '../guests/view.ts'
import { hubNow } from '../hub-clock.ts'
import { goTo } from '../layers.ts'
import { appInfo, canScan, invoke, native, scanQr } from '../native.ts'
import { PasteField } from '../PasteField.tsx'
import { OneOff, OneOffRows } from '../OneOff.tsx'
import { PressButton } from '../PressButton.tsx'
import { remindSaid } from '../remind.ts'
import { SendMark } from '../SendMark.tsx'
import { StopButton } from '../StopButton.tsx'
import { store, unnamed, useStore } from '../store.ts'
import { FriendAgents } from './FriendAgents.tsx'
import { connectApi, connectHost, connectLinkOf, friendBy, friendIn, keepFriend, mayConnect, openConnect, watchFriends, type FriendLink } from './connect.ts'
import { inSentence } from '../direction.ts'
import { NAME } from '../keyboard-asks.ts'

const why = (e: unknown) => (e instanceof ApiError && e.message) || 'The hub did not answer. Try again.'

/** Mounted once. */
export function ConnectHost() {
  const [open, setOpen] = useState<{ link?: string; n?: number } | null>(null)
  const [agents, setAgents] = useState<string | null>(null)
  const signedIn = useStore((d) => !!d.state)
  // One he opened outside, which the app holds until it is taken. It opens a door: it is nowhere but in this window's memory.
  useEffect(() => {
    if (!signedIn || !native || view) return
    const look = () => void appInfo().then(async ({ connectLink }) => {
      const link = connectLink && connectLinkOf(connectLink)
      if (!link) return
      await invoke('connect_taken', { link })
      if (mayConnect()) setOpen((was) => ({ link, n: (was?.n ?? 0) + 1 })) // The same one pressed again is looked at again.
      else store.fail(!store.data.state?.hub_owner ? 'Only the owner of this Vocorum can connect with others.' : store.data.state.features?.includes('connect-off') ? 'Connect is off in your Vocorum. An agent on its computer can switch it on.' : 'Update your Vocorum, then open the link again.')
    }).catch(() => {})
    look()
    window.addEventListener('vocorum-connect-link', look)
    return () => window.removeEventListener('vocorum-connect-link', look)
  }, [signedIn])
  useEffect(() => { const end = watchFriends(); connectHost({ connect: () => { if (mayConnect()) setOpen({}) }, agents: setAgents }); return () => { connectHost(null); end() } }, [])
  // Somebody took his link. The window he made it in says so itself.
  const shown = useRef(open)
  shown.current = open
  useEffect(() => { const off = store.onEvent((type, d) => {
    if (type !== 'FRIENDS_CHANGED' || !d.came || shown.current) return
    const friend = d.came as { name: string; channel: string }
    store.notice(`${friend.name} is connected with you now`, { label: 'Open', run: () => goTo(`#/c/${friend.channel}`) })
  }); return () => void off() }, [])
  return open ? <Connect key={open.n} link={open.link} onClose={() => setOpen(null)} /> : agents && <FriendAgents friendId={agents} onClose={() => setAgents(null)} />
}

const NONE: FriendLink[] = []
type Sent = { link: string; name: string }

function Connect({ link, onClose }: { link: string | undefined; onClose: () => void }) {
  const [from, setFrom] = useState<Sent | null>(null)
  return from ? <Yes {...from} onClose={onClose} /> : <Links link={link} onSent={setFrom} onClose={onClose} />
}

/** Setup asks nobody's name, and here it goes to somebody who knows him: who has none gives it first. It is asked for until
 *  what it is for is done, so the field does not go before the rest of the window changes. */
function useNameFirst() {
  const [asks, setAsks] = useState(() => !!store.data.state && unnamed(store.data.state))
  const [name, setName] = useState('')
  return {
    ready: !asks || Boolean(name.trim()),
    save: async () => { if (asks) { await api.patchMe({ global_name: name.trim() }); void store.loadState() } },
    done: () => setAsks(false),
    field: asks && <label className="field connect-name">
      <span className="field-label">Your name, as they see it</span>
      <input {...NAME} value={name} maxLength={32} autoComplete="name" dir="auto" onChange={(e) => setName(e.target.value)} />
    </label>,
  }
}

/** The one made last, for as long as this window is open: the hub keeps only its hash, so it can be shown nowhere else. */
let kept: { id: string; link: string } | null = null
const ends = (until: number) => `Ends ${remindSaid(until)}`
/** What travels with it, whole: he adds nothing. In hours, as a clock there may show another time. The page first, as it can be pressed
 *  everywhere; the link itself at the end, for a Vocorum that does not know the page yet and for who has no app. */
const goesWith = (link: string, until: number) => {
  const hours = Math.max(1, Math.floor((until - hubNow()) / 3_600_000 + 0.1))
  return `Open this within ${hours === 1 ? 'an hour' : `${hours} hours`} to connect with me in Vocorum:\n${connectPageLink(link)}\n\nOr copy this whole message and paste it in Vocorum, under Messages, +, “Connect with Someone”.\n${link}`
}

function Links({ link: opened, onSent, onClose }: { link: string | undefined; onSent: (sent: Sent) => void; onClose: () => void }) {
  const links = useStore((d) => d.friendLinks) ?? NONE
  const [error, setError] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [refused, setRefused] = useState<{ words: string; retry?: () => void } | null>(null)
  const [looks, setLooks] = useState(false)
  const named = useNameFirst()
  const here = links.find((l) => l.id === kept?.id)
  // Made on another device, or before this page was read anew: who came can be seen, and its end.
  const others = links.filter((l) => l !== here && l.taken.length < l.places)
  const make = async (places: number) => {
    setError(null)
    try {
      await named.save()
      const { link, ...made } = await connectApi.link(places)
      kept = { id: made.id, link }
      named.done()
      store.setFriendLinks([made, ...links])
      return true
    } catch (e) { setError(why(e)); return false }
  }
  const end = (id: string) => connectApi.endLink(id).then((now) => store.setFriendLinks(now.links), (e: unknown) => { setError(why(e)); return false })
  const asked = useRef<AbortController | null>(null)
  useEffect(() => () => asked.current?.abort(), [])
  const put = (value: string) => {
    setText(value)
    setRefused(null)
    asked.current?.abort()
    const link = value.trim()
    setLooks(link.length >= 16)
    if (link.length < 16) return
    const { signal } = (asked.current = new AbortController())
    connectApi.look(link, signal).then(({ name }) => { if (!signal.aborted) onSent({ link, name }) }, (e: unknown) => {
      if (signal.aborted) return
      setLooks(false)
      // What the hub said of the link stays so; what never reached it can be asked again.
      setRefused({ words: why(e), ...(!(e instanceof ApiError && e.status >= 400 && e.status < 500) && { retry: () => put(value) }) })
    })
  }
  useEffect(() => { if (opened) put(opened) }, [])
  // Read before the field makes one line of it: the words under the link would become its last letters.
  const pasted = (e: ClipboardEvent<HTMLInputElement>) => {
    const link = connectLinkIn(e.clipboardData.getData('text/plain'))
    if (!link) return
    e.preventDefault()
    put(link)
  }
  const scan = async () => {
    const text = await scanQr('connect').catch(() => null), link = text && connectLinkOf(text)
    if (link) put(link)
    else if (text) setRefused({ words: 'That QR code is not a link to connect.' })
    return null
  }
  return (
    <Dialog title="Connect with someone" className="connect" onClose={onClose}>
      <p>Write to someone who has a Vocorum of their own.</p>
      {!here && named.field}
      <OneOff of="person" ready={named.ready} way={here && kept ? { ...here, link: kept.link } : null} scan="Scan it inside Vocorum, or send the link." words={(link) => goesWith(link, here!.until)} until={here && ends(here.until)} onMake={make} onEnd={() => end(here!.id)} error={error} />
      <OneOffRows of="person" ways={others} until={ends} onEnd={end} />
      <label className="field">
        <span className="field-label">Got a link?</span>
        <PasteField value={text} asks={looks} placeholder="Paste it here" autoComplete="off" onChange={(e) => put(e.target.value)} onPaste={pasted} />
      </label>
      {canScan() && <PressButton className="button" icon="camera" onPress={scan}>Scan QR Code</PressButton>}
      <FormError retry={refused?.retry}>{refused?.words}</FormError>
    </Dialog>
  )
}

function Yes({ link, name, onClose }: Sent & { onClose: () => void }) {
  const [error, setError] = useState<{ words: string; over: boolean } | null>(null)
  const named = useNameFirst()
  const yes = async () => {
    setError(null)
    try {
      await named.save()
      const friend = await connectApi.yes(link)
      keepFriend(friend)
      onClose()
      goTo(`#/c/${friend.channel_id}`)
      return true
    } catch (e) {
      setError({ words: why(e), over: e instanceof ApiError && e.status === 410 })
      return false
    }
  }
  return (
    <Dialog title={`Connect with ${inSentence(name)}?`} className="connect" onClose={onClose} footer={(close) => error?.over ? <button type="button" className="button" onClick={close}>Close</button> : <>
      <button type="button" className="button" onClick={close}>Cancel</button>
      <PressButton className="button success" disabled={!named.ready} onPress={yes}>Yes, connect</PressButton>
    </>}>
      <div className="connect-who"><Avatar id={name} size="panel" immediate /><b dir="auto">{name}</b></div>
      {error?.over ? <p role="alert">{error.words}</p> : <p>You can write to each other. Neither of you gets into the other’s Vocorum.</p>}
      {!error?.over && named.field}
      <FormError>{error?.over ? null : error?.words}</FormError>
    </Dialog>
  )
}

/** Under a message of his that is not over there yet. */
export function NotDelivered({ message }: { message: Message }) {
  const how = useStore((d) => { const f = d.friends?.find((f) => f.channel_id === message.channel_id); return f?.waiting.includes(message.id) ? 'yet' : f?.never?.includes(message.id) ? 'never' : null })
  return how && <div className="send-waiting" role="status">{how === 'yet' && <SendMark done={false} progress={0} />}<span>{how === 'yet' ? 'Not delivered yet' : 'Not delivered'}</span></div>
}

/** In the place of the message box, once either of them has disconnected. */
export function ConnectAgain({ channelId }: { channelId: string }) {
  const friend = useStore(() => friendIn(channelId))
  return friend && friend.state !== 'on' && <button className="link-button" onClick={openConnect}>Connect again</button>
}

/** On a friend's profile. */
export function Disconnect({ userId, wide, onDone }: { userId: string; wide: boolean; onDone: () => void }) {
  const friend = useStore(() => friendBy(userId))
  const [asks, setAsks] = useState(false)
  if (friend?.state !== 'on') return null
  const end = () => connectApi.end(userId).then((now) => { keepFriend(now); onDone() }, (e: unknown) => store.fail(why(e)))
  return <>
    <StopButton className={wide ? 'wide' : undefined} aria-haspopup="dialog" onClick={() => setAsks(true)}>Disconnect</StopButton>
    {asks && <Confirm title={`Disconnect from ${inSentence(friend.name)}?`} line="You can still read the chat. To write again, send a new link." action="Disconnect" icon="stop" danger onClose={() => setAsks(false)} onConfirm={end} />}
  </>
}
