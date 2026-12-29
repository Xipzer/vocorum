// A link or code that lets somebody in, for as many as he says and no more (Connect, Add a device, Invite to a server).
// First how many, then the code for a camera and the link to send, with who has come in. Each comes in on their own; the
// hub counts the places down.

import { useRef, useState, type ReactNode } from 'react'
import { copyText } from './clipboard.tsx'
import { FormError } from './ErrorNote.tsx'
import { Icon } from './icons.tsx'
import { PressButton } from './PressButton.tsx'
import { fitsCode, QrCode } from './QrCode.tsx'
import { useSeenWhole } from './scroll-anchor.ts'
import { StopButton } from './StopButton.tsx'
import { isMobile } from './viewport.ts'
import { inSentence } from './direction.ts'

export const MOST_PLACES = 10
/** What the hub says of one: until when, for how many, and who has come in. */
export type Taken = { until: number; places: number; taken: Array<{ id: string; name: string }>; /** False: ended before all had come. */ open?: boolean }
/** With the address it stands for, which only the page that made it has. None: no other device reaches this hub. */
export type Way = Taken & { link: string | null }
type Kind = 'person' | 'device'
const many = (n: number, of: Kind) => (n === 1 ? `one ${of}` : `${n} ${of === 'person' ? 'people' : 'devices'}`)
export const listed = (people: string[]) => {
  const each = people.map((one) => inSentence(one))
  return each.length < 3 ? each.join(' and ') : `${each.slice(0, -1).join(', ')} and ${each.at(-1)}`
}

/** How many it is for, 1 to 10. */
export function Places({ of, value, onChange, disabled }: { of: Kind; value: number; onChange: (n: number) => void; disabled?: boolean }) {
  return (
    <div className="oneoff-row" role="group" aria-label={of === 'person' ? 'How many people' : 'How many devices'}>
      <span>{of === 'person' ? 'How many people' : 'How many devices'}</span>
      <button type="button" className="icon-button" aria-label="One less" disabled={disabled || value <= 1} onClick={() => onChange(value - 1)}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true"><path d="M5 12h14" /></svg></button>
      <output className="num">{value}</output>
      <button type="button" className="icon-button" aria-label="One more" disabled={disabled || value >= MOST_PLACES} onClick={() => onChange(value + 1)}><Icon name="plus" /></button>
    </div>
  )
}

const isFull = (way: Taken) => way.taken.length >= way.places

/** Who came in with one, until when it works, and its end for the places that are left. */
export function OneOffRow({ of, way, to, until, onEnd }: { of: Kind; way: Taken; /** Whom it is for, where that is known. */ to?: string; until?: ReactNode; onEnd?: () => unknown }) {
  const full = isFull(way) || way.open === false
  return (
    <div className="oneoff-row" role="status">
      <span>
        <b>{way.taken.length ? <>{way.places > 1 && `${way.taken.length} of ${way.places}: `}{listed(way.taken.map((t) => t.name))}</> : `For ${to ? inSentence(to) : many(way.places, of)}`}</b>
        <small>{!full ? until : of === 'person' ? 'The link has ended.' : 'The code has ended.'}</small>
      </span>
      {!full && onEnd && <StopButton onPress={onEnd}>{of === 'person' ? 'End link' : 'End code'}</StopButton>}
    </div>
  )
}

/** The others that still let somebody in: on a phone the rows of one card (settings.css). */
export const OneOffRows = ({ of, ways, until, onEnd }: { of: Kind; ways: Array<Taken & { id: string }>; until: (at: number) => ReactNode; onEnd: (id: string) => unknown }) => ways.length > 0 && (
  <div className="oneoff-rows">
    {ways.map((way) => <OneOffRow key={way.id} of={of} way={way} until={until(way.until)} onEnd={() => onEnd(way.id)} />)}
  </div>
)

/** `scan`: with what the code is read. `words`: what is sent with the link. `until`: when it ends, in words. `code`: what can be typed instead.
 *  `send`: in place of its own Share or Copy. `ready`: false while something is still to be said before one is made. Without `onMake` it is made elsewhere. */
export function OneOff({ of, way, to, scan, words, until, code, send: sends, ready = true, onMake, onEnd, error }: { of: Kind; way: Way | null; to?: string; scan: string; words?: (link: string) => string; send?: (link: string, shares: boolean) => Promise<unknown>; until?: ReactNode; code?: ReactNode; ready?: boolean; onMake?: (places: number) => Promise<unknown>; /** Closes the places that are left. */ onEnd?: () => unknown; error?: string | null }) {
  const [places, setPlaces] = useState(1)
  const shares = isMobile() && typeof navigator.share === 'function'
  const link = way?.link ?? null, text = () => words?.(link!) ?? link!
  const send = () => (sends ? sends(link!, shares) : shares ? navigator.share({ text: text() }).then(() => true, () => null) : copyText(text(), 'Link copied'))
  const open = way && !isFull(way), block = useRef<HTMLDivElement>(null)
  useSeenWhole(block, open && (link ?? way.until))
  return (
    <div ref={block} className="oneoff">
      {open ? <>
        <div className="oneoff-code">
          {/* A company's own relay can have a name that no code holds: then it is sent. */}
          {link && fitsCode(link) && <QrCode text={link} label={of === 'person' ? 'QR code of the link' : 'Pairing QR code'} />}
          <div>
            {link && fitsCode(link) && <p>{scan}</p>}
            {code}
          </div>
        </div>
        {/* Whoever has a device's code is signed in as him: it is shown, not sent. */}
        {of === 'person' && link && <PressButton key="send" className="button success" icon={shares ? 'share' : 'copy'} onPress={send}>{shares ? 'Share Link' : 'Copy Link'}</PressButton>}
      </> : onMake && <>
        <Places of={of} value={places} onChange={setPlaces} />
        <PressButton key="make" className="button success" disabled={!ready} onPress={() => onMake(places)}>Make {of === 'person' ? 'a link' : 'a code'}</PressButton>
      </>}
      {way && <OneOffRow of={of} way={way} to={to} until={until} onEnd={onEnd} />}
      <FormError>{error}</FormError>
    </div>
  )
}
