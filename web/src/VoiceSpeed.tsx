// How fast a voice agent talks, in a call with it: one button showing his speed. A press opens the choices;
// holding it is faster, and letting go goes back at once. The button fills the moment it is touched, as when
// held: he sees the hold before he hears it. His speed is kept by the hub, the same on every device. Shown
// only when the hub keeps one (voice.ts speed).

import { useState } from 'react'
import { useHoldPress } from './CallBubble.tsx'
import { below, Sheet, type SheetSpec } from './Sheet.tsx'
import { holdSpeed, setSpeed, useVoice } from './voice.ts'

const RATES = [1, 1.25, 1.5, 1.75, 2]
// Sooner than a held mute (300 ms): a tap is over well before it.
const HOLD_MS = 200
export const times = (rate: number) => `${Number(rate.toFixed(2))}×`
const hold = { down: () => holdSpeed(true), up: () => holdSpeed(false) }

export function speedSheet({ rate, holdRate, usual }: { rate: number; holdRate: number; usual: number }, el: Element): SheetSpec {
  return {
    at: below(el, 'start'),
    title: 'Voice speed',
    subtitle: 'Yours, on every device',
    groups: [
      RATES.map((r) => ({ label: times(r), sub: r === usual ? 'Usual pace' : undefined, radio: true, checked: r === rate, run: () => setSpeed(r) })),
      // What holding gives at his speed; a line to read, not a choice.
      [{ label: `While you hold: ${times(holdRate)}`, sub: '1.5 times your speed, up to 2×', disabled: true, run: () => {} }],
    ],
  }
}

export function SpeedButton({ className }: { className: string }) {
  const { speed } = useVoice()
  const press = useHoldPress(hold, undefined, HOLD_MS)
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  if (!speed) return null
  const shown = speed.hold ? speed.holdRate : speed.rate
  return (
    <>
      <button
        className={`${className} voice-speed${press.down || speed.hold ? ' holding' : ''}`}
        aria-label={`Voice speed, ${times(speed.rate)}. Hold for ${times(speed.holdRate)}`}
        title={`Voice speed: press for choices, hold for ${times(speed.holdRate)}`}
        onPointerDown={press.onPointerDown}
        onClick={(e) => {
          if (press.pressed(e)) return
          setSheet(speedSheet(speed, e.currentTarget))
        }}
      >
        <span className="num">{times(shown)}</span>
      </button>
      {sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
    </>
  )
}
