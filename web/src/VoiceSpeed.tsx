// How fast a voice agent talks, in a call with it: one round button showing his speed. A press goes to the next
// one; holding it is faster, and letting go goes back at once. The button fills the moment it is touched, as when
// held: he sees the hold before he hears it. His speed is kept by the hub, the same on every device. Shown
// only when the hub keeps one (voice.ts speed).

import { useHoldPress } from './CallBubble.tsx'
import { holdSpeed, setSpeed, useVoice } from './voice.ts'

const RATES = [1, 1.25, 1.5, 1.75, 2]
// Sooner than a held mute (300 ms): a tap is over well before it.
const HOLD_MS = 200
const times = (rate: number) => `${Number(rate.toFixed(2))}×`
const hold = { down: () => holdSpeed(true), up: () => holdSpeed(false) }

export function SpeedButton({ className }: { className: string }) {
  const { speed } = useVoice()
  const press = useHoldPress(hold, undefined, HOLD_MS)
  if (!speed) return null
  const next = RATES.find((r) => r > speed.rate) ?? RATES[0]!
  return (
    <button
      className={`${className} call-speed${press.down || speed.hold ? ' holding' : ''}`}
      aria-label={`Voice speed, ${times(speed.rate)}. Press for ${times(next)}, hold for ${times(speed.holdRate)}`}
      title={`Voice speed: press for ${times(next)}, hold for ${times(speed.holdRate)}`}
      onPointerDown={press.onPointerDown}
      onClick={(e) => {
        if (press.pressed(e)) return
        setSpeed(next)
      }}
    >
      <span className="num">{times(speed.hold ? speed.holdRate : speed.rate)}</span>
    </button>
  )
}
