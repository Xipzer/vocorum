// "Can't reach the hub": the centred card shown when the hub does not answer at launch. A ring over
// its title drains with the seconds to the next try (retry.ts: the same clock that makes the try),
// turns while a try is out, and when the hub answers completes into a tick as the card fades into
// the app under it. It is one layer over the window in all three states, so nothing moves when the
// app appears beneath.

import type { CSSProperties } from 'react'
import { OtherHubs } from './hubs/Hubs.tsx'

/** `waiting`: counting down to the next try. `trying`: a try is out. `back`: the hub answered. */
export type RetryState = 'waiting' | 'trying' | 'back'

// The ring's line is measured in hundredths of itself (pathLength), whatever size it is drawn at.
const LEN = 100

/** The time left as a ring. `left` of `whole` seconds; each second's stretch is drawn as it passes. */
export function RetryRing({ state, left, whole }: { state: RetryState; left: number; whole: number }) {
  const at = (seconds: number) => LEN * (1 - Math.max(0, seconds) / whole)
  return (
    <span className={`retry-ring ${state}`} aria-hidden="true">
      <svg viewBox="0 0 44 44">
        <circle className="track" cx="22" cy="22" r="19" />
        {state === 'waiting' && <circle key={left} className="left" cx="22" cy="22" r="19" pathLength={LEN} strokeDasharray={LEN} style={{ '--from': at(left), '--to': at(left - 1) } as CSSProperties} />}
        {state === 'trying' && <circle className="turn" cx="22" cy="22" r="19" pathLength={LEN} />}
        {state === 'back' && <circle className="whole" cx="22" cy="22" r="19" pathLength={LEN} strokeDasharray={LEN} />}
        {state === 'back' && <path className="tick" d="M14.5 22.5l5.5 5.5 10-11" pathLength={1} />}
      </svg>
      {state === 'waiting' && <span className="num">{left}</span>}
    </span>
  )
}

/** What the card says when the system keeps the app's sign-in key back (a locked Mac, a password window
 *  nobody answered): the hub is not the trouble, and the person can end it. */
export function keyLockedWords(platform: string | undefined): { title: string; note: string } {
  if (platform === 'macos') return { title: 'Unlock your Mac', note: 'Vocorum needs its sign-in key from your Mac. If macOS asks for your password, enter it and choose Always Allow.' }
  if (platform === 'linux') return { title: 'Unlock your keyring', note: 'Vocorum needs its sign-in key from this computer’s keyring. If a window asks for its password, enter it.' }
  return { title: 'Unlock this device', note: 'Vocorum can read its sign-in key once this device is unlocked.' }
}

/** What the card says when the hub holds another certificate than the one this app was paired with. */
export const NEW_CERTIFICATE = { title: 'Your hub’s certificate has changed', note: 'This happens when the hub gets a new address or is set up again. If that was you, add this device again. If not, don’t continue: something else may be answering.' }

/** `onAdd`: the app can be paired again from here. */
export function HubUnreachable({ state, left, whole, title = "Can't reach the hub", note, onTry, onAdd, onGone }: { state: RetryState; left: number; whole: number; title?: string; note: string; onTry: () => void; onAdd?: () => void; onGone: () => void }) {
  const back = state === 'back'
  return (
    // The layer's own fade ends it (the words' and the ring's animations bubble here too).
    <div className={`login hub-unreachable${back ? ' back' : ''}`} onAnimationEnd={(e) => back && e.target === e.currentTarget && onGone()}>
      <div className="login-card" role={back ? undefined : 'alert'}>
        <div className="login-head">
          <RetryRing state={state} left={left} whole={whole} />
          <h1>{title}</h1>
          <p>{note}</p>
          {/* The seconds are not read out one by one; that the hub is back is. */}
          <p className="retry-status" role={back ? 'status' : undefined} aria-hidden={back ? undefined : true}>
            {back ? 'Connected' : state === 'trying' ? 'Trying now' : `Trying again in ${left} s`}
          </p>
        </div>
        <button className="button wide" tabIndex={back ? -1 : undefined} onClick={onTry}>
          Try again
        </button>
        {!back && <OtherHubs />}
        {onAdd && !back && (
          <button className="link-button login-help" onClick={onAdd}>
            Add this device again
          </button>
        )}
      </div>
    </div>
  )
}
