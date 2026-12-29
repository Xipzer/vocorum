// Where a login or key is saved, on Limits: each computer by its picture on a row of its own, which says at its end what
// that sign-in does there. A line under "Signed out" has them side by side.

import { useRef, useState } from 'react'
import { endThere } from '../Accounts.tsx'
import { Icon } from '../icons.tsx'
import { MachineFace } from '../MachineFace.tsx'
import { activeOn, AT_OWN_LIMIT, atOwnLimit, type PlanAccount, named } from '../plans.ts'
import { useRowsGlide } from '../rows-glide.ts'
import { signInAt } from '../login.tsx'
import { signInWhere } from '../SignInAll.tsx'
import { useMachineName, useStore } from '../store.ts'

type Thread = PlanAccount['threads'][number]
type Props = { account: PlanAccount; all: PlanAccount[]; now: number; onThreads: (at: Element, threads: Thread[], on: string) => void }

/** What its sign-in on one computer has that the account as a whole has not. */
function wrong(a: PlanAccount, machine: string) {
  const own = a.out?.find((o) => o.machine === machine)?.status
  return !own || own === a.status ? '' : own === 'login' ? 'Signed out' : 'Not reachable'
}
export const threadCount = (n: number) => (n === 1 ? '1 thread' : `${n} threads`)

export function SideBySide({ account }: Pick<Props, 'account'>) {
  const name = useMachineName()
  const machines = [...account.machines].sort((a, b) => Number(Boolean(wrong(account, a))) - Number(Boolean(wrong(account, b))))
  return (
    <ul className="pl-side" aria-label="Saved on">
      {machines.map((m) => (
        <li key={m}>
          <MachineFace machine={m} named />
          <span>{name(m)}</span>
          {wrong(account, m) && <span className="pl-wrong">{wrong(account, m).toLowerCase()}</span>}
        </li>
      ))}
    </ul>
  )
}

const FEW = 4, SHOWN = 3

/** Under a computer's name: that the login is at his own limit there, and when it ends. */
export const noteThere = (a: PlanAccount, machine: string, ends?: string) => [a.status === 'ok' && atOwnLimit(a, machine) && AT_OWN_LIMIT, ends].filter(Boolean).join(' · ') || undefined

export function InRows({ account, all: accounts, now, onThreads }: Props) {
  const [all, setAll] = useState(false), list = useRef<HTMLUListElement>(null)
  // The page's own glide does not reach this deep: what "3 more" brings, and a computer whose threads end.
  useRowsGlide(list)
  const name = useMachineName(), using = activeOn(account)
  const threads = (m: string) => account.threads.filter((t) => t.machine === m)
  const rank = (m: string) => (using.includes(m) ? 0 : wrong(account, m) ? 1 : 2)
  const machines = [...account.machines].sort((a, b) => rank(a) - rank(b) || threads(b).length - threads(a).length)
  const ends = (m: string) => endThere(account, accounts, now, m), needs = (m: string) => Number(Boolean(wrong(account, m) || ends(m)))
  // Of many the first few, among them always one that needs him.
  const many = machines.length > FEW, few = [...machines].sort((a, b) => needs(b) - needs(a)).slice(0, SHOWN)
  const shown = many && !all ? machines.filter((m) => few.includes(m)) : machines
  // Where one is signed out and that computer has a channel, the word is the press that starts it.
  // All at once where the app can (SignInAll.tsx), else in its chat.
  const signs = (m: string) => { const all = signInWhere(account, named(account, accounts)); return all?.there.includes(m) ? all.run : signInAt(m) }
  const again = useStore(() => machines.filter((m) => (account.status === 'login' || wrong(account, m) === 'Signed out') && signs(m)).join('\n')).split('\n')
  const does = (m: string) => {
    const n = threads(m).length, bad = wrong(account, m) || (account.status === 'login' && 'Signed out')
    return (
      <>
        {n > 0 && <button className="pl-uses" aria-haspopup="menu" aria-label={`${threadCount(n)} on ${name(m)}`} onClick={(e) => onThreads(e.currentTarget, threads(m), name(m))}>{threadCount(n)}</button>}
        {again.includes(m) ? <button className="pl-uses pl-again" aria-label={`Sign in again on ${name(m)}`} onClick={() => signs(m)?.()}>Sign in again</button> : bad ? <span className="pl-wrong">{bad}</span> : n > 0 ? null : using.includes(m) ? 'In use' : <span className="pl-quiet">{atOwnLimit(account, m) && !atOwnLimit(account) ? AT_OWN_LIMIT : 'Saved'}</span>}
      </>
    )
  }
  return (
    <ul ref={list} className="pl-rows" aria-label="Saved on">
      {shown.map((m) => (
        <li key={m}>
          <MachineFace machine={m} named />
          <span className="pl-row-name">{name(m)}{noteThere(account, m, ends(m)) && <small>{noteThere(account, m, ends(m))}</small>}</span>
          {does(m)}
        </li>
      ))}
      {many && (
        <li key="more">
          <button className="pl-more" aria-expanded={all} onClick={() => setAll(!all)}>
            <Icon name="down" size={14} />
            <span className="pl-row-name">{all ? 'Show less' : `${machines.length - SHOWN} more`}</span>
          </button>
        </li>
      )}
    </ul>
  )
}
