// "Can't reach the hub": the card shown when the hub does not answer at launch. In its picture (first/Stage.tsx) the line to
// this device is open; round the device its ring drains with the seconds to the next try (retry.ts: the same clock that
// makes the try) and turns while a try is out. When the hub answers, line and ring close as the card fades into the app
// under it. It is one layer over the window in all three states, so nothing moves when the app appears beneath.

import { useRef, useState } from 'react'
import { useBare } from './bare.ts'
import { First, Head, Row, Rows } from './first/First.tsx'
import { OtherHubs } from './hubs/Hubs.tsx'
import { useOtherHubs } from './hubs/hubs.ts'
import type { IconName } from './icons.tsx'
import { checkFirst } from './login.ts'
import { useStore } from './store.ts'
import { hubComputer, useWhyAway, whySaid } from './why-away.ts'

/** `waiting`: counting down to the next try. `trying`: a try is out. `back`: the hub answered. */
export type RetryState = 'waiting' | 'trying' | 'back'

/** Why the app has no sign-in key, in its own word (`reason` in hub.rs). `key-locked`: the system could not ask anybody (a
 *  locked Mac, one in dark wake). `key-withheld`: it did not give it (its window was closed, or it does not know this app
 *  as the one that saved the key, as after the app's files were replaced under it). Apps up to 0.2.111 say the first for both. */
export type KeyKept = 'key-locked' | 'key-withheld'
export const isKeyKept = (reason: string | undefined): reason is KeyKept => reason === 'key-locked' || reason === 'key-withheld'

/** What the card says then: the hub is not the trouble, and the person can end it. */
export function keyKeptWords(kept: KeyKept, platform: string | undefined): { title: string; note: string } {
  if (platform === 'macos')
    return kept === 'key-locked'
      ? { title: 'Unlock your Mac', note: 'Then Vocorum goes on by itself. Already unlocked? Try again, with your password if macOS asks.' }
      : { title: 'Vocorum needs its sign-in key', note: 'Try again. If macOS asks, choose Always Allow; if it doesn’t, quit and reopen Vocorum.' }
  if (platform === 'linux') return { title: 'Unlock your keyring', note: 'Enter your keyring’s password if a window asks: Vocorum needs its sign-in key.' }
  return { title: 'Unlock this device', note: 'Vocorum can read its sign-in key once this device is unlocked.' }
}

/** What the card says when the hub holds another certificate than the one this app was paired with. */
export const NEW_CERTIFICATE = { title: 'Your hub’s certificate has changed', note: 'If you moved the hub or set it up again, add this device again. If not, stop: something else may be answering.' }

type Says = { title?: string | undefined; note?: string | undefined; wears?: IconName | undefined; hub?: IconName | undefined; onAdd?: (() => void) | undefined }

/** Nothing answers: why, where that is known, and where in the picture it is. An answer or a new network ends what was known;
 *  the card stays as it was until he is in, or a try has failed since. */
function useSilence(state: RetryState): Says {
  const now = useWhyAway(), computer = useStore(hubComputer)
  const [known, setKnown] = useState({ why: now, state }), { why } = known
  if (state !== known.state || (now && now !== why)) setKnown({ why: now || state === 'waiting' ? now : why, state })
  if (why === 'stopped') return { title: whySaid(why, computer), hub: 'stop' }
  if (why === 'offline' || why === 'no-tailnet') return { title: whySaid(why, computer), wears: 'warn' }
  return { note: `${checkFirst()} It tries again by itself.` }
}

/** What it is about has its mark in the picture: `wears` on this device, which leaves the rest in sight, `hub` on the hub. With neither `title` nor `note` nothing answered. `onAdd`: the app can be paired again from here. */
export function HubUnreachable({ state, left, whole, onTry, onGone, ...now }: Says & { state: RetryState; left: number; whole: number; onTry: () => void; onGone: () => void }) {
  const silence = useSilence(state), back = state === 'back'
  useBare(!back)
  const others = useOtherHubs().length > 0
  // Who draws it has nothing to say of it any more once the hub answers: what he read last stands until the card is gone.
  const last = useRef<Says>({})
  if (!back) last.current = now.title || now.note ? now : silence
  const { title = "Can't reach the hub", note, wears, hub, onAdd } = last.current
  return (
    <First
      className="hub-unreachable"
      state={back ? 'added' : wears ? 'open' : 'broken'}
      wears={wears}
      hub={back ? undefined : hub}
      tries={state === 'trying' ? 'now' : state === 'waiting' ? { left, whole } : undefined}
      role={back ? undefined : 'alert'}
      gone={back}
      onGone={onGone}
    >
      <Head title={back ? 'Connected' : title} done={back}>
        {note && <p>{note}</p>}
        {/* The seconds are not read out one by one; that the hub is back is. */}
        <p className="retry-status" aria-hidden="true">{state === 'waiting' ? `Trying again in ${left} s` : 'Trying now'}</p>
      </Head>
      <div className="first-choices">
        <button className="button success wide" onClick={onTry}>
          Try again
        </button>
        {(others || onAdd) && (
          <Rows>
            {onAdd && <Row icon="retry" onClick={onAdd}>Add this device again</Row>}
            <OtherHubs />
          </Rows>
        )}
      </div>
    </First>
  )
}
