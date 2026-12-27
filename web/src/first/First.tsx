// The first screens' one frame and their parts: adding a device, signing in, no server, a hub that does not answer. On a
// phone the picture has the room at the top and what is pressed stands at the foot; on a computer they stand side by side.

import { useEffect, useLayoutEffect, useRef, useState, type AnimationEvent, type ReactNode } from 'react'
import { Icon, type IconName } from '../icons.tsx'
import { moved, reducedMotion } from '../motion.ts'
import { SheetDismiss } from '../SheetDismiss.tsx'
import { coverPlace } from '../TitleBar.tsx'
import { isPhone } from '../viewport.ts'
import { useFirstMoves } from './moves.ts'
import { Stage, type StageState, type Tries } from './Stage.tsx'

/** How long the tick stands before the app opens. */
const SEEN_MS = 300

type Props = {
  /** What the picture says (Stage.tsx). */
  state: StageState
  wears?: IconName | undefined
  hub?: IconName | undefined
  tries?: Tries | undefined
  /** What stands under the mark, and one line about it. */
  name?: ReactNode
  line?: ReactNode
  /** A phone has the name too, not only the picture. A computer has the room for it on every step. */
  named?: boolean
  /** There is nothing on it but what is under way: both stand in the middle. */
  alone?: boolean
  /** The way back, an arrow at the head. */
  back?: (() => void) | undefined
  /** A page of its own, with its name in the head: on a phone it has no picture. */
  title?: string | undefined
  role?: 'alert' | 'status' | undefined
  className?: string
  /** The line closes. `seen`: once he has seen it. */
  onAdded?: (seen: Promise<unknown>) => void
  /** What comes next is drawn under it, and it goes. */
  gone?: boolean | undefined
  onGone?: (() => void) | undefined
  /** What lies over it: a dialog. */
  over?: ReactNode
  children: ReactNode
}
/** How a page of its own takes turns with the others on a phone: it comes on over them, it goes off them, or one fades into the other. */
type Turn = 'on' | 'off' | 'fades'

export function First(props: Props) {
  const own = props.title !== undefined, was = useRef(props)
  const [turn, setTurn] = useState<{ own: boolean; nth: number; way?: Turn; left?: Props }>({ own, nth: 0 })
  // As in Settings a phone has both in sight on their way (first.css): the one that leaves stays as it was until it is out of it.
  if (turn.own !== own) setTurn(isPhone() ? { own, nth: turn.nth + 1, way: props.alone || was.current.alone ? 'fades' : own ? 'on' : 'off', left: was.current } : { own, nth: turn.nth })
  useEffect(() => { was.current = props })
  // The app under it has the window's bar once this begins to go.
  const [covers, setCovers] = useState(true)
  useLayoutEffect(() => (covers ? coverPlace() : undefined), [covers])
  return (
    <>
      {turn.left && <Page key={turn.nth - 1} {...turn.left} over={undefined} left={turn.way} onOut={() => setTurn(({ own, nth }) => ({ own, nth }))} />}
      <Page key={turn.nth} {...props} turn={turn.way} onGoes={() => setCovers(false)} />
    </>
  )
}

function Page({ state, wears, hub, tries, name = <b>Vocorum</b>, line = 'Your command centre', named, alone, back, title, role, className = '', onAdded, gone, onGoes, onGone, over, turn, left, onOut, children }: Props & { onGoes?: () => void; turn?: Turn | undefined; left?: Turn | undefined; /** It is out of sight. */ onOut?: () => void }) {
  const page = useRef<HTMLDivElement>(null), side = useRef<HTMLDivElement>(null)
  useFirstMoves(page, side)
  const added = state === 'added'
  useEffect(() => {
    if (added) onAdded?.(moved(page.current!).then(() => new Promise((seen) => setTimeout(seen, reducedMotion() ? 0 : SEEN_MS))))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [added])
  useLayoutEffect(() => {
    if (left) void moved(page.current!, (a) => (a.effect as KeyframeEffect).target === page.current).then(onOut)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left])
  // Its own move, not that of a part in it: those are heard here too.
  const of = (tell?: () => void) => (e: AnimationEvent) => { if (gone && e.target === e.currentTarget) tell?.() }
  return (
    <div className={`login first ${className}`.trim()} ref={page} data-page={title ? '' : undefined} data-named={named || undefined} data-alone={alone || undefined} data-busy={state === 'adding' || added || undefined} data-gone={gone || undefined} data-turn={turn} data-left={left} aria-hidden={left && true} inert={Boolean(left)} onAnimationStart={of(onGoes)} onAnimationEnd={of(onGone)}>
      <div className="login-card" role={role} data-rides>
        {(back || title) && (
          <header className="first-head">
            {back ? <SheetDismiss mode="pushed" onClick={back} label="Back" /> : <span />}
            {title && <h1 aria-live="polite">{title}</h1>}
          </header>
        )}
        <div className="first-top">
          <Stage state={state} wears={wears} hub={hub} tries={tries} />
          <div className="first-name">{name}<p>{line}</p></div>
        </div>
        <div className="first-side" ref={side} data-rides>{children}</div>
      </div>
      {over}
    </div>
  )
}

/** What this step is, and one line about it. What is under way takes the title's place, and is read out. `over`: there was
 *  none, and it takes the place of the button he pressed. `done`: it says so for a moment, in the room of what it said before. */
export function Head({ title, over, done, children }: { title?: string | undefined; over?: boolean; done?: boolean; children?: ReactNode }) {
  const was = useRef(title)
  if (!done) was.current = title
  return (
    <div className="login-head" data-over={over || undefined}>
      {title && <h1 aria-live="polite" data-was={done ? was.current : undefined}><span>{title}</span></h1>}
      {children}
    </div>
  )
}

/** Ways on, as rows of one card. */
export const Rows = ({ title, children }: { title?: string | undefined; children: ReactNode }) => (
  <section className="first-group">
    {title && <h2>{title}</h2>}
    <div className="first-rows">{children}</div>
  </section>
)

export const Row = ({ icon, red, children, disabled, onClick }: { icon: IconName; red?: boolean; children: ReactNode; disabled?: boolean; onClick: () => void }) => (
  <button type="button" className="first-row" data-red={red || undefined} disabled={disabled} onClick={onClick}>
    <i className="first-sign"><Icon name={icon} size={18} /></i>
    <span>{children}</span>
    {!red && <Icon name="chevron" size={18} />}
  </button>
)

/** A field as a row of such a card, under its name. `bad`: why what stands in it was refused. */
export const Field = ({ label, htmlFor, bad, children }: { label: string; htmlFor: string; bad?: string | undefined; children: ReactNode }) => (
  <div className="first-field">
    <label htmlFor={htmlFor} data-bad={bad ? '' : undefined}>{label}{bad && <span role="alert"> · {bad}</span>}</label>
    {children}
  </div>
)
