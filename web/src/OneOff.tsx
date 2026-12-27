// A link or code that lets somebody in, for as many as he says and no more (Connect, Add a device, Invite to a server).
// First how many, then the code for a camera and the link to send, with who has come in. Each comes in on their own; the
// hub counts the places down.

import { useState, type ReactNode } from 'react'
import { copyText } from './clipboard.tsx'
import { FormError } from './ErrorNote.tsx'
import { Icon } from './icons.tsx'
import { PressButton } from './PressButton.tsx'
import { fitsCode, QrCode } from './QrCode.tsx'
import { isMobile } from './viewport.ts'
import { inSentence } from './direction.ts'

export const MOST_PLACES = 10
/** What the hub says of one: until when, for how many, and who has come in. */
export type Taken = { until: number; places: number; taken: Array<{ id: string; name: string }> }
/** With the address of the app it stands for, which only the page that made it has. */
export type Way = Taken & { link: string }
type Kind = 'person' | 'device'
const many = (n: number, of: Kind) => (n === 1 ? `one ${of}` : `${n} ${of === 'person' ? 'people' : 'devices'}`)
const listed = (people: string[]) => {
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
export function OneOffRow({ of, way, until, onEnd }: { of: Kind; way: Taken; until?: ReactNode; onEnd?: () => unknown }) {
  const thing = of === 'person' ? 'link' : 'code', full = isFull(way)
  return (
    <div className="oneoff-row" role="status">
      <span>
        <b>{way.taken.length ? <>{way.places > 1 && `${way.taken.length} of ${way.places}: `}{listed(way.taken.map((t) => t.name))}</> : `For ${many(way.places, of)}`}</b>
        <small>{full ? `The ${thing} has ended.` : until}</small>
      </span>
      {!full && onEnd && <PressButton className="button" onPress={onEnd}>End {thing}</PressButton>}
    </div>
  )
}

/** `scan`: with what the code is read. `words`: what is sent with the link. `until`: when it ends, in words. `code`: what can be typed instead. */
export function OneOff({ of, way, scan, words, until, code, onMake, onEnd, error }: { of: Kind; way: Way | null; scan: string; words?: (link: string) => string; until?: ReactNode; code?: ReactNode; onMake: (places: number) => Promise<unknown>; /** Closes the places that are left. */ onEnd?: () => unknown; error?: string | null }) {
  const [places, setPlaces] = useState(1)
  const shares = isMobile() && typeof navigator.share === 'function'
  const text = way && (words?.(way.link) ?? way.link)
  const send = () => (shares ? navigator.share({ text: text! }).then(() => true, () => null) : copyText(text!, 'Link copied'))
  const open = way && !isFull(way)
  return (
    <div className="oneoff">
      {open ? <>
        <div className="oneoff-code">
          {/* A company's own relay can have a name that no code holds: then it is sent. */}
          {fitsCode(way.link) && <QrCode text={way.link} label={of === 'person' ? 'QR code of the link' : 'Pairing QR code'} />}
          <div>
            {fitsCode(way.link) && <p>{scan}</p>}
            {code}
          </div>
        </div>
        {/* Whoever has a device's code is signed in as him: it is shown, not sent. */}
        {of === 'person' && <PressButton className="button success" icon={shares ? 'share' : 'copy'} onPress={send}>{shares ? 'Share Link' : 'Copy Link'}</PressButton>}
      </> : <>
        <Places of={of} value={places} onChange={setPlaces} />
        <PressButton className="button success" onPress={() => onMake(places)}>Make {of === 'person' ? 'a link' : 'a code'}</PressButton>
      </>}
      {way && <OneOffRow of={of} way={way} until={until} onEnd={onEnd} />}
      <FormError>{error}</FormError>
    </div>
  )
}
