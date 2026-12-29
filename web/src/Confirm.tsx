// "Are you sure?", before something that cannot be taken back, or that he should know of first. One question for the whole
// app, a sheet's (Sheet.tsx `confirm`): its title, a grey line at most, and what it does. From below on a phone and a tablet,
// with one button over its whole width and Cancel under it; on a computer a small card by what was pressed, with a row (Sheet.tsx ANSWERS). Leaving it is Cancel.
//
// With more to read or to type (`children`) it is a card in the middle with its own Cancel.
//
// Where `onConfirm` returns a promise the question stays, with the ring in its button, until the hub has answered. Then it
// closes itself. The question has the keyboard, and a new Enter answers it, as in Discord. A refusal (`false`) closes it too, as the page under it says why, unless it says so itself (`wrong`).

import { useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { Dialog } from './Dialog.tsx'
import { FormError } from './ErrorNote.tsx'
import type { IconName } from './icons.tsx'
import { PressButton } from './PressButton.tsx'
import { belowPressed, HoldsLayers, Sheet, type SheetAt } from './Sheet.tsx'

type Question = {
  title: string
  line?: string
  /** The button that goes on, in the word of what it does. */
  action: string
  /** Its sign, for a computer: the one that act has in a menu. A card with more to read has none. */
  icon?: IconName
  danger?: boolean
  /** In a drawer the answer is in the app's own colour, and this is the word that leaves it ("Yes" and "No"). */
  no?: string
  /** Why it did not go. Given, even while it is null, the question stands after a refusal. */
  wrong?: ReactNode
  children?: ReactNode
  /** However it ended. */
  onClose: () => void
  onConfirm: () => unknown
}

export function Confirm({ children, ...question }: Omit<Question, 'icon' | 'children'> & ({ children: ReactNode; icon?: IconName } | { children?: undefined; icon: IconName })) {
  return children ? <Card {...question}>{children}</Card> : <Asked {...question} />
}

// Shown by one host (Questions, mounted once in the app), not by who asks: that is often the very row its act takes away, and
// the question still leaves as it came.
type Open = { key: number; question: Question; at: SheetAt | undefined; /** Its act is under way. */ on: boolean; /** Who asked is gone. */ left: boolean; /** It is on its way out, and who asked knows. */ told: boolean }
let open: readonly Open[] = [], last = 0
const watchers = new Set<() => void>()
const show = (next: readonly Open[]) => { open = next; for (const tell of watchers) tell() }
const drop = (one: Open) => { if (open.includes(one)) show(open.filter((o) => o !== one)) }

function Asked(question: Question) {
  const own = useRef<Open>(undefined)
  const { title, line, action, danger, no, wrong } = question
  // Read as they are now, whenever he presses.
  useLayoutEffect(() => { if (own.current) own.current.question = question })
  useLayoutEffect(() => { if (own.current) show([...open]) }, [title, line, action, danger, no, wrong])
  useLayoutEffect(() => {
    const one: Open = own.current = { key: ++last, question, at: belowPressed(), on: false, left: false, told: false }
    show([...open, one])
    return () => { one.left = true; if (!one.on && !one.told) drop(one) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return null
}

export function Questions() {
  const all = useSyncExternalStore((tell) => { watchers.add(tell); return () => void watchers.delete(tell) }, () => open)
  return all.map((one) => <Shown key={one.key} one={one} {...one.question} />)
}

function Shown({ one, title, line, action, icon, danger = false, no, wrong }: Question & { one: Open }) {
  const spec = useMemo(() => ({
    at: one.at, title, subtitle: line, wrong, confirm: true, no,
    groups: [[{ label: action, icon, red: danger, accent: Boolean(no), run: () => {
      const said = one.question.onConfirm()
      if (!(said instanceof Promise)) return said
      one.on = true
      return said.then((is: unknown) => (is === false && (one.left || one.question.wrong === undefined) ? undefined : is)).finally(() => { one.on = false })
    } }]],
  }), [one, title, line, no, wrong, action, icon, danger])
  // As it starts to go, not once it is gone: asked again meanwhile, that is a new question, and this end is not its end.
  const tell = () => { if (!one.told) { one.told = true; one.question.onClose() } }
  return <HoldsLayers.Provider value><Sheet opening={one} spec={spec} onLeave={tell} onClose={() => { drop(one); tell() }} /></HoldsLayers.Provider>
}

function Card({ title, line, action, danger, wrong, children, onClose, onConfirm }: Question) {
  return <Dialog title={title} bare className="confirm-card" layer="confirm-layer" exit={120} onClose={onClose} onEnter={(card) => card.querySelector<HTMLElement>('.modal-footer > :last-child')!.click()}>{(close) => <>
    <h2 dir="auto">{title}</h2>{line && <p>{line}</p>}{children}<FormError>{wrong}</FormError>
    <div className="modal-footer"><button type="button" className="button" onClick={close}>Cancel</button><PressButton className={`button ${danger ? 'danger' : 'success'}`} onPress={() => {
      const said = onConfirm()
      return said instanceof Promise ? said.then((is: unknown) => { if (is !== null && (is !== false || wrong === undefined)) close(); return is }) : close()
    }}>{action}</PressButton></div>
  </>}</Dialog>
}
