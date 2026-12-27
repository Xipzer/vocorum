// The picture of the first screens: Vocorum's V in the middle of its devices. A hub and what is joined to it, which is
// what Vocorum is, and the device in his hand is the one still open. So the picture says how it stands, without a word:
//   open     the ring and the line to this device are dashed
//   adding   a light runs along that line and the ring turns
//   added    line and ring close in green, and the ring has its tick
//   failed   they are red, and the ring has its cross
//   broken   that line is open again and the rest is out of sight: the hub does not answer
//   joined   it is one of them already
// What is wrong has its mark where it is: in this device's ring (`wears`), or at the V, which is the hub's computer (`hub`): that is
// dark where Vocorum does not run on it.
// It is drawn in one unit, --u (first.css), so it fits any room it is given: over a keyboard as on a large window.

import type { CSSProperties } from 'react'
import { Icon, type IconName } from '../icons.tsx'
import { appPlatform } from '../native.ts'
import { fits } from '../window-fits.ts'

export type StageState = 'open' | 'adding' | 'added' | 'failed' | 'broken' | 'joined'
/** The app tries again by itself: in so many seconds of the whole wait, or that try is out. */
export type Tries = { left: number; whole: number } | 'now'

const DEVICES = ['tablet', 'monitor', 'laptop', 'handset'] as const
type Device = (typeof DEVICES)[number]

/** What he holds: an iPad also where the app has half of its screen, or with a mouse. */
function thisDevice(): Device {
  const mac = /Mac/.test(navigator.userAgent)
  if (fits('(pointer: coarse)') || /^(ios|android)$/.test(appPlatform() ?? '') || (mac && navigator.maxTouchPoints > 1)) return Math.min(screen.width, screen.height) < 600 ? 'handset' : 'tablet'
  return mac || appPlatform() === 'macos' ? 'laptop' : 'monitor'
}

// Round the V, evenly: this device below it, the nearest to what he presses, and the rest over it from left to right.
const AT = [162, 234, 306, 18]
const way = (at: number, nth: number) => ({ '--at': `${at}deg`, '--nth': nth }) as CSSProperties

export function Stage({ state, wears, hub, tries }: { state: StageState; /** What this device waits for, in place of its own icon. */ wears?: IconName | undefined; /** What is wrong with the hub. */ hub?: IconName | undefined; tries?: Tries | undefined }) {
  const device = thisDevice()
  const others: IconName[] = ['server', ...DEVICES.filter((d) => d !== device)]
  return (
    <div className="stage" data-state={state} data-off={hub === 'stop' || undefined} data-tries={tries && (tries === 'now' ? 'now' : 'soon')} aria-hidden="true">
      <div className="stage-in">
        <i className="stage-glow" />
        {others.map((icon, i) => (
          <span key={i} className="stage-way" style={way(AT[i]!, i)}>
            <i className="stage-line"><i className="stage-light" /></i>
            <span className="stage-device"><Icon name={icon} size={18} /></span>
          </span>
        ))}
        <span className="stage-way own" style={way(90, AT.length)}>
          <i className="stage-line"><i className="stage-dashes" /><i className="stage-whole" /><i className="stage-light" /></i>
          <span className="stage-device">
            <Ring tries={tries} />
            <Icon key={wears ?? device} name={wears ?? device} size={20} className="stage-sign" />
            {/* The app's own (SendMark.tsx), drawn thinner: this ring is larger. */}
            <svg className="stage-mark" viewBox="0 0 24 24"><path className="tick" d="M7 12l3.2 3.2L17 8.6" pathLength="1" /><path className="cross" d="M8.6 8.6l6.8 6.8M15.4 8.6l-6.8 6.8" pathLength="1" /></svg>
          </span>
        </span>
        <VTile />
        {hub && <span className="stage-hub"><Icon key={hub} name={hub} size={16} /></span>}
      </div>
    </div>
  )
}

/** Round this device. Its line is measured in hundredths of itself, however large it is drawn. */
function Ring({ tries }: { tries: Tries | undefined }) {
  // Each second's stretch is drawn as it passes: from where that second starts to where it ends.
  const at = (seconds: number, whole: number) => 100 * (1 - Math.max(0, seconds) / whole)
  return (
    <svg className="stage-ring" viewBox="0 0 48 48">
      <circle className="ground" cx="24" cy="24" r="23" />
      <circle className="dashes" cx="24" cy="24" r="23" pathLength="40" />
      {tries && tries !== 'now' && <circle key={tries.left} className="left" cx="24" cy="24" r="23" pathLength="100" style={{ '--of': at(tries.left, tries.whole), '--to': at(tries.left - 1, tries.whole) } as CSSProperties} />}
      <circle className="arc" cx="24" cy="24" r="23" pathLength="100" />
    </svg>
  )
}

/** The V of the app's icon and of its loading mark. */
export const V = 'M12 14 24 34 36 14'
/** The app's icon, in the theme's accent. It is 76 of the --u it stands in. */
export const VTile = () => (
  <span className="v-tile">
    <i className="v-ground" />
    <svg viewBox="0 0 48 48"><path className="v-under" d={V} /><path className="v-line" d={V} /></svg>
  </span>
)
