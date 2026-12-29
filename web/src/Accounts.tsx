// The logins and keys agents run on (Machines > Usage), by machine:
// each machine by its picture with what it runs on, then what is saved and not in use. One line each: its maker's
// mark, a short name, how much of its nearest limit is used and when that is back. A press opens the rest of it and
// what can be done; on a machine's line that begins with what else that machine can run on.

import { useMemo, useRef, useState, type ReactNode } from 'react'
import { accountGroups, accountScope, activate, listed, PAID_KEY, pickerScope, slotScope, useAccountActions } from './account-actions.ts'
import { awayLine, howAway, noneSaidYet, noneWhileAway } from './computer-away.ts'
import { useFleetOrder } from './dashboard-reports.ts'
import { Empty } from './Empty.tsx'
import { useFleet } from './fleet.ts'
import { Icon } from './icons.tsx'
import { canLimitKeys, KeyLimit, UsageLimit } from './KeyLimit.tsx'
import { useSignInAt } from './login.tsx'
import { signInWhere } from './SignInAll.tsx'
import { MachineFace } from './MachineFace.tsx'
import { MeasureBar } from './Measure.tsx'
import { whole, activeOn, AT_OWN_LIMIT, atOwnLimit, balanceText, byUse, ownLimit, ownLimits, pastOwnLimits, planWord, capShare, CLOSE, endsText, endWords, kindLine, limitMeasure, lineName, makerOfAccount, makerTitle, modelWord, named, onMachine, partly, resets, share, shortMoment, signedOutOn, slots, stateOf, stateText, tightest, title, usedLeft, week, type PlanAccount, type PlanLimit, type Slot, withRoom } from './plans.ts'
import { ProviderMark } from './providers.tsx'
import { below, Sheet, usePress, type SheetAt } from './Sheet.tsx'
import { machineName, useStore } from './store.ts'
import { UsageBar } from './UsageBar.tsx'
import { Outline, Unread } from './LoadingRows.tsx'
import { inSentence } from './direction.ts'

const money = (n: number, unit = 'USD') => (unit === 'USD' ? `$${n.toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: n < 100 || !Number.isInteger(n) ? 2 : 0 })}` : `${n} ${unit}`)
/** An amount that was typed: cents only where there are some. */
export const limitMoney = (n: number, unit = 'USD') => (unit === 'USD' && Number.isInteger(n) ? `$${n.toLocaleString('en-US')}` : money(n, unit))
/** Beside a bar, in the room of a percentage. */
const shortMoney = (n: number) => (n < 100 ? money(n) : n < 10_000 ? limitMoney(Math.round(n)) : `$${Math.round(n / 1000)}k`)
/** What a key has spent of its monthly limit, for a bar of the Usage page. */
export function capped(a: PlanAccount): { limit: PlanLimit; used: string; left: string } | null {
  if (capShare(a) === null) return null
  const used = a.spend!.month!, most = a.spend_limit!.month
  return { limit: { id: 'spent', label: 'Spent', used, limit: most }, used: `${money(used)} of ${limitMoney(most)}`, left: used > most ? `${money(used - most)} over` : `${money(most - used)} left` }
}

export const actionNeeded = (a: PlanAccount) => a.status === 'credit' || (a.status === 'login' && (a.active || a.threads.length > 0))
// Its bar's: full where something must be done or a key is past its monthly limit, close to it while limited or near a limit.
const toneOf = (a: PlanAccount) => (actionNeeded(a) || (capShare(a) ?? 0) >= 100 ? 'stopped' : (capShare(a) ?? 0) >= CLOSE ? 'close' : a.status === 'limited' || stateOf(a) === 'close' ? 'close' : 'ok')
/** How the words for it stand out, wherever it is listed (68-measures.css): `held` while it, or one model of it, cannot be used. How near a limit is, its bar says. */
export const stands = (a: PlanAccount) => (actionNeeded(a) ? 'wrong' : a.status === 'limited' || a.status === 'unreachable' ? 'held' : 'well')

/** A plan that does not tell them: not one without any. */
export const LIMITS_UNKNOWN = 'Limits not known'

const measured = (l: PlanLimit | null): l is PlanLimit => !!l && l.last_read === undefined && Number.isFinite(l.used)

/** The end of its line: what is wrong with it, else when its nearest limit starts again. `back` is that moment
 *  for one that cannot be used until then. */
function whenOf(a: PlanAccount, now: number, machine?: string): { text: string; back?: true } {
  if (a.status === 'credit') return { text: 'Out of credit' }
  if (a.status === 'login') return { text: actionNeeded(a) ? 'Sign in again' : 'Signed out' }
  if (a.status === 'unreachable') return { text: 'Not reachable' }
  if (a.status === 'ok' && atOwnLimit(a, machine)) return { text: AT_OWN_LIMIT }
  if (partly(a)) return { text: `${modelWord(a.limited_by!.model!)} limited` }
  if (a.status === 'limited') return a.until && a.until > now ? { text: shortMoment(a.until, now), back: true } : { text: 'Limited' }
  if (a.kind === 'key') return { text: a.spend_limit ? `${a.spend?.month === undefined ? 'limit' : 'of'} ${limitMoney(a.spend_limit.month)}` : a.spend?.month === undefined ? '' : 'this month' }
  const ends = endsText(a, now, machine), l = tightest(a)
  if (ends && !(l && share(l) >= 100)) return { text: ends.replace(/^(\S+ \D\S*) \d\d?[:.].*$/, '$1') }
  if (!l) return { text: a.balance ? balanceText(a.balance) : LIMITS_UNKNOWN }
  if (l.last_read !== undefined) return { text: 'Reset' }
  if (share(l) >= 100 && l.resets_at && l.resets_at > now) return { text: shortMoment(l.resets_at, now), back: true }
  return { text: resets(l, now)?.words.replace(/^resets in /, '').replace('not used yet', 'Unused') ?? '' }
}

const limitText = (l: PlanLimit, now: number) => {
  const r = resets(l, now)
  return l.last_read !== undefined ? `${l.label}: ${r!.words}` : !Number.isFinite(l.used) ? `${l.label}: unavailable` : [`${l.label} ${usedLeft(l).used.replace(/ used$/, '')}`, r?.words].filter(Boolean).join(', ')
}
/** What a key's agents have spent, by each machine's own count of its runs. */
export const spendText = (a: PlanAccount) => (a.spend?.month === undefined ? (a.spend_limit ? `Monthly limit ${limitMoney(a.spend_limit.month)}` : '') : `${money(a.spend.month)}${a.spend_limit ? ` of ${limitMoney(a.spend_limit.month)}` : ''} this month${a.spend.today === undefined ? '' : `, ${money(a.spend.today)} today`}`)
const stateWords = (a: PlanAccount, now: number, machine?: string) => (a.status !== 'ok' ? stateText(a, now) : atOwnLimit(a, machine) ? AT_OWN_LIMIT : !machine && a.at_own_limit?.length ? `${AT_OWN_LIMIT} on ${listed(a.at_own_limit)}` : '')
/** What he set, for a menu: "70%", "70%, Studio 50%". */
export const ownLimitText = ({ own_limit: own }: PlanAccount) => [own?.all !== undefined && `${own.all}%`, ...Object.entries(own?.on ?? {}).map(([m, most]) => `${machineName(m)} ${most}%`)].filter(Boolean).join(', ')

/** For a choice: what it is, its state, and its room or spend. */
function brief(a: PlanAccount, now: number, machine?: string) {
  const l = tightest(a)
  return [a.kind === 'key' ? [PAID_KEY, a.hint].filter(Boolean).join(' · ') : kindLine(a), stateWords(a, now, machine), a.kind === 'key' ? spendText(a) : l && limitText(l, now)].filter(Boolean).join(' · ')
}
/** Where a login or key is, in words. */
export const savedOn = (machines: string[], how = 'Saved') => `${how} on ${listed(machines)}`
const endWay = (e: NonNullable<PlanAccount['ends']>[number], a: PlanAccount, all: PlanAccount[], now: number) => {
  const then = all.find((b) => b.id === e.then)
  return [endWords(e, now), then ? `then ${named(then, all)}` : e.stays ? 'then sign in or choose another' : `the last ${a.provider} login there`] as const
}
/** On one computer, in a row of its own: "Ends Sun 14:20, then harbour@example.com". */
export const endThere = (a: PlanAccount, all: PlanAccount[], now: number, machine: string) => {
  const e = a.ends?.find((e) => e.machine === machine && e.at > now)
  return e && endWay(e, a, all, now).join(', ')
}
/** All of it, and what its machines go on with then: "Ends Sun 14:20 on Studio, then harbour@example.com". */
function endLines(a: PlanAccount, all: PlanAccount[], now: number, machine?: string): string[] {
  const on = new Map<string, string[]>()
  for (const e of a.ends ?? []) if (e.at > now && (!machine || e.machine === machine)) {
    const key = JSON.stringify(endWay(e, a, all, now))
    on.set(key, [...(on.get(key) ?? []), e.machine])
  }
  return [...on].map(([key, machines]) => { const [ends, then] = JSON.parse(key) as [string, string]; return `${ends} on ${listed(machines)}, ${then}` })
}
/** In its menu: all there is to know that its line leaves out, on `machine` with its state there. */
function details(a: PlanAccount, all: PlanAccount[], now: number, machine?: string) {
  const away = signedOutOn(a), also = a.machines.filter((m) => m !== machine && !away.includes(m))
  return [kindLine(a), stateWords(machine ? onMachine(a, machine) : a, now, machine), ...endLines(a, all, now, machine), ...(a.kind === 'key' ? [spendText(a)] : a.limits.map((l) => limitText(l, now))), also.length > 0 && savedOn(also, machine ? 'Also saved' : 'Saved')].filter(Boolean).join(' · ')
}

const FACES = 5
/** The machines something is on, by their pictures. However many they are, they take the room of five, of three beside a long name and of two on a phone:
 *  the last is then the number of the others (66-dashboard.css). Its line says all of them in words, in its menu and to a screen reader. */
export function MachineFaces({ machines }: { machines: string[] }) {
  const n = machines.length, wide = n > FACES ? FACES - 1 : n
  const more = (shown: number, room: string) => n > shown && <span className={`db-face db-more num ${room}`} title={listed(machines.slice(shown))}>+{n - shown}</span>
  return (
    <span className="db-faces" data-many={n > 2 || undefined} data-most={n > 3 || undefined}>
      {machines.slice(0, wide).map((m) => <MachineFace key={m} machine={m} />)}
      {more(wide, 'wide')}
      {n > 3 && more(2, 'some')}
      {n > 2 && more(1, 'narrow')}
    </span>
  )
}

/** Which plan it is, small and quiet, wherever a login stands in a list. */
export function PlanBadge({ a }: { a: PlanAccount }) {
  const word = planWord(a)
  return word ? <span className="plan-badge" dir="auto">{word}</span> : null
}

/** Which plan it is and where it is (`on`), how near its nearest limit or what stops it, and under them the thin bar of that limit. */
export function LoginMeasure({ a, now, machine, on }: { a: PlanAccount; now: number; machine?: string; on?: string[] }) {
  const l = a.kind === 'key' ? null : tightest(a), cap = capShare(a), used = measured(l) ? share(l) : cap, when = whenOf(a, now, machine)
  const amount = a.kind === 'key' ? (a.spend?.month === undefined ? '' : cap === null ? money(a.spend.month) : shortMoney(a.spend.month)) : measured(l) ? `${whole(share(l))}%` : ''
  const alone = a.status !== 'ok' || when.back
  return (
    <span className="of-limits">
      <span className="of-plan"><PlanBadge a={a} />{on && <MachineFaces machines={on} />}</span>
      <small className="num" data-stands={when.back ? 'held' : stands(a)}>{(alone || /^Ends/.test(when.text) ? [when.back ? `Back ${when.text}` : when.text] : [amount, when.text]).filter(Boolean).join(' · ')}</small>
      {used !== null && <UsageBar value={used} measure={l ? limitMeasure(l) : 'spend'} tone={toneOf(a)} marks={l && l === week(a) ? (machine ? [ownLimit(a, machine) ?? []].flat() : ownLimits(a)) : undefined} />}
    </span>
  )
}

/** One account on one line, the same wherever an account stands in a list. `on`: where it is saved. `onOpen` makes it a control. */
export function AccountLine({ a, name, label, now, open, machine, on, said, onOpen }: { a: PlanAccount; /** The one it is in use on here. */ machine?: string; name: string; label: string; now: number; open: 'down' | 'more'; on?: string[]; said?: string; onOpen?: (at: SheetAt) => void }) {
  const press = usePress((at) => onOpen?.(at))
  const l = a.kind === 'key' ? null : tightest(a)
  const when = whenOf(a, now, machine)
  const cap = capShare(a)
  const used = measured(l) ? share(l) : cap
  const amount = a.kind === 'key' ? (a.spend?.month === undefined ? '' : cap === null ? money(a.spend.month) : shortMoney(a.spend.month)) : measured(l) ? `${whole(share(l))}%` : ''
  const inner = (
    <>
      <span className="db-account-mark" aria-hidden="true"><ProviderMark model={{ id: a.provider.toLowerCase(), provider: a.provider.toLowerCase() }} size={16} /></span>
      <span className="db-account-name" dir="auto">{name}</span>
      <PlanBadge a={a} />
      {on && <MachineFaces machines={on} />}
      <UsageBar value={used} measure={l ? limitMeasure(l) : 'spend'} tone={toneOf(a)} marks={l && l === week(a) ? (machine ? [ownLimit(a, machine) ?? []].flat() : ownLimits(a)) : undefined} className="db-account-track" />
      {amount && <span className={`db-account-num num${used === null ? ' wide' : ''}`}>{amount}</span>}
      <span className={`db-account-when num${amount ? '' : ' wide'}`} data-stands={when.back ? 'held' : stands(a)}>{when.back && <span className="db-account-back">Back </span>}{when.text}</span>
      {onOpen && <Icon name={open} size={14} className="db-account-open" />}
    </>
  )
  const row = `db-account ${toneOf(a)}`
  return (
    <div className="db-account-row" data-said={said ? '' : undefined}>
      {onOpen
        ? <button className={row} aria-label={label} aria-description={[on && savedOn(on), brief(a, now, machine)].filter(Boolean).join(' · ')} aria-haspopup="menu" onClick={(e) => onOpen(below(e.currentTarget, 'start'))} {...press}>{inner}</button>
        : <div className={row} role="group" aria-label={label} title={brief(a, now, machine)}>{inner}</div>}
      {/* What a pick did takes the line's place for a moment, so nothing below it moves. */}
      {said && <span className="db-account-said" role="status">{said}</span>}
    </div>
  )
}

export function AccountsHead({ name, count, children }: { name: string; count: number; children?: ReactNode }) {
  return <h3 className="db-list-head">{name} <span className="num">{count}</span>{children && <span className="db-list-says num">{children}</span>}</h3>
}

// The page is there for the owner even before any machine has reported limits. `row`: under the lists, a row as theirs.
export function UsageLink({ onOpen, row }: { onOpen: (id: string) => void; row?: boolean }) {
  const owner = useStore((d) => d.state?.hub_owner === true)
  if (!owner) return null
  return row
    ? <div className="db-card"><button className="db-usage" onClick={() => onOpen('x:usage')}><Icon name="poll" size={18} /><span>Usage page</span><Icon name="chevron" size={14} /></button></div>
    : <button className="link-button" onClick={() => onOpen('x:usage')}>Usage page <Icon name="chevron" size={14} /></button>
}

export function Accounts({ accounts, now, onOpen }: { accounts: PlanAccount[] | null; now: number; onOpen: (id: string) => void }) {
  return accounts?.length ? <AccountList accounts={accounts} now={now} onOpen={onOpen} /> : null
}

/** In place of the accounts where no machine has one to report. `silent`: the machines that never told theirs. */
export function NoPlan({ silent = [], children }: { silent?: string[] | undefined; children?: ReactNode }) {
  const connect = useSignInAt(), fleet = useFleet().machines
  const action = connect && <button type="button" className="button success" onClick={connect}>Connect a plan</button>
  if (silent.length > 0) {
    const away = silent.filter((name) => fleet.find((m) => m.name === name)?.online === false), n = silent.length
    // The others said that they have none: these alone may have one.
    const some = fleet.some((m) => m.online !== null && !silent.includes(m.name))
    return <Empty icon="key" title={some ? 'No AI plan known' : away.length === n ? noneWhileAway('accounts', silent.map(howAway)) : noneSaidYet('accounts', n)} action={away.length < n && action}>
      {some && `${silent.map((name) => (away.includes(name) ? awayLine(name) : `${machineName(name)} has not told its own yet`)).join(', ')}.`}{children}
    </Empty>
  }
  return <Empty icon="key" title="No AI plan connected" action={action}>Until then your agents use a free model, which soon reaches its limit.{children}</Empty>
}

/** The accounts on their way, each line where it will be. */
export function AccountsUnread() {
  return (
    <Outline label="Loading accounts" className="db-accounts">
      <h3 className="db-list-head" aria-hidden="true"><Unread of="Accounts 12" /></h3>
      <div className="db-card" aria-hidden="true">
        {[['Claude Max', 'ChatGPT Pro'], ['Claude Max 20x', 'API key']].map((names) => (
          <div key={names[0]} className="db-runs"><span className="db-face"><span className="avatar inline shape-to-come" /></span><ul>
            {names.map((name) => (
              <li key={name} className="db-account-row"><div className="db-account">
                <span className="db-account-mark"><i className="shape-to-come" style={{ width: 16, height: 16 }} /></span>
                <span className="db-account-name"><Unread of={name} /></span>
                <span className="plan-badge"><Unread of="Max 20x" /></span>
                <span className="db-account-track"><MeasureBar part={null} /></span>
                <span className="db-account-num num"><Unread of="62%" /></span>
                <span className="db-account-when num"><Unread of="in 4 h" /></span>
              </div></li>
            ))}
          </ul></div>
        ))}
      </div>
    </Outline>
  )
}

function AccountList({ accounts, now, onOpen }: { accounts: PlanAccount[]; now: number; onOpen: (id: string) => void }) {
  const { acts, begin, menu, close, said } = useAccountActions(accounts)
  const fleet = useFleetOrder()
  const machines = useMemo(() => slots(accounts, fleet).map(({ machine, slots }) => ({ machine, slots: slots.filter((s) => s.active) })).filter((m) => m.slots.length), [accounts, fleet])
  const spare = byUse(accounts.filter((a) => !activeOn(a).length))
  // An answer about an account in use on two machines stands on the first of its lines.
  const told = new Set<string>()
  const answer = (row: string, a: PlanAccount) => {
    if (said[row]) return said[row]
    if (told.has(a.id)) return undefined
    told.add(a.id)
    return said[a.id]
  }
  const limits = useStore(canLimitKeys)
  // The key as it was when asked: what is being typed stays, also when a report leaves the key out for a moment.
  // Each ask has its own number: one that begins as the last dialog goes is a new dialog, not that one kept.
  const asks = useRef(0)
  const [limiting, setLimiting] = useState<{ a: PlanAccount; name: string; ask: number } | null>(null)
  const limit = (a: PlanAccount) => (a.kind === 'plan' ? a.own_limit_on && { label: 'Usage Limit', icon: 'pencil' as const, sub: ownLimitText(a) || undefined, run: () => setLimiting({ a, name: named(a, accounts), ask: ++asks.current }) } : limits ? { label: 'Monthly Limit', icon: 'pencil' as const, sub: a.spend_limit ? limitMoney(a.spend_limit.month) : undefined, run: () => setLimiting({ a, name: named(a, accounts), ask: ++asks.current }) } : undefined)
  // Read anew as the menu opens: a computer may have come or gone.
  const sign = (a: PlanAccount) => {
    const where = signInWhere(a, named(a, accounts))
    return where && { machines: where.missing, action: { label: where.label, icon: 'key' as const, sub: where.sub, disabled: !where.there.length, leads: true, run: where.run } }
  }
  const act = (a: PlanAccount, at: SheetAt) => accountGroups({ ...a, name: named(a, accounts) }, at, () => begin(a.id, accountScope(a.id)), limit(a), sign(a))
  // A key asks first (account-actions.ts activate); a login is made active at once.
  const use = (row: string, a: PlanAccount, machine: string, at?: SheetAt) => {
    const controls = begin(row, slotScope(machine, makerOfAccount(a), a.id))
    if (controls) activate({ ...a, name: title(a) }, [machine], at, controls)
  }
  const pick = (row: string, machine: string, s: Slot, a: PlanAccount, at: SheetAt) => {
    // The choices are this machine's; what can be done with the one in use is about every machine it is on.
    const whole = accounts.find((b) => b.id === a.id)!
    begin(row, pickerScope(machine, s.maker))?.ask({
      at,
      title: `${makerTitle(s.maker)} on ${machineName(machine)}`,
      groups: [
        s.choices.map((c) => ({
          label: title(c),
          radio: true,
          checked: s.using.includes(c),
          art: <ProviderMark model={{ id: c.provider.toLowerCase(), provider: c.provider.toLowerCase() }} size={18} />,
          // All there is to know of the one in use; of the others, what the choice needs.
          sub: c === a ? details(whole, accounts, now, machine) : brief(c, now, machine),
          subArt: <LoginMeasure a={onMachine(c, machine)} now={now} machine={machine} />,
          disabled: c.status === 'login',
          run: () => { if (!s.using.includes(c)) use(row, c, machine, at) },
        })),
        ...act(whole, at),
      ],
    })
  }
  const more = (a: PlanAccount, at: SheetAt) => {
    const controls = begin(a.id, accountScope(a.id))
    const name = named(a, accounts)
    controls?.ask({ at, title: name, lead: () => <p className="db-account-facts"><b dir="auto">{name}</b>{details(a, accounts, now)}</p>, groups: accountGroups({ ...a, name }, at, () => controls, limit(a), sign(a)) })
  }
  const room = withRoom(accounts), past = pastOwnLimits(accounts, machineName)
  return (
    <section className="db-accounts" aria-label="Accounts">
      <AccountsHead name="Accounts" count={accounts.length}>{room !== null && `${room} with room`}</AccountsHead>
      {past && <p className="db-accounts-past">{past}</p>}
      {machines.length > 0 && <div className="db-card">
        {machines.map(({ machine, slots }) => (
          <div key={machine} className="db-runs" role="group" aria-label={machineName(machine)}>
            <MachineFace machine={machine} taps />
            <ul>
              {slots.flatMap((s) => s.using.map((a, i) => {
                const row = `${machine}\n${s.maker}${i || ''}`
                const offer = i === 0 && acts ? s.switchTo : null
                return (
                  <li key={row}>
                    <AccountLine a={a} name={lineName(a, accounts)} label={`${makerTitle(s.maker)} on ${machineName(machine)}: ${title(a)}`} now={now} machine={machine} open="down" said={answer(row, a)} onOpen={acts ? (at) => pick(row, machine, s, a, at) : undefined} />
                    {offer && <button className="button success db-switch" onClick={() => use(row, offer, machine)}><span className="button-words">Switch {machineName(machine)} to {inSentence(title(offer))}</span></button>}
                  </li>
                )
              }))}
            </ul>
          </div>
        ))}
      </div>}
      {spare.length > 0 && <>
        {machines.length > 0 && <AccountsHead name="Not in use" count={spare.length} />}
        <ul className="db-card db-spare">
          {spare.map((a) => (
            <li key={a.id}>
              <AccountLine a={a} name={lineName(a, accounts)} label={`${makerTitle(makerOfAccount(a))}: ${title(a)}`} now={now} open="more" said={answer(a.id, a)}
                on={a.machines} onOpen={acts ? (at) => more(a, at) : undefined} />
            </li>
          ))}
        </ul>
      </>}
      <UsageLink row onOpen={onOpen} />
      {menu && <Sheet spec={menu} onClose={close} />}
      {limiting?.a.kind === 'plan' && <UsageLimit key={limiting.ask} account={limiting.a} name={limiting.name} onClose={() => setLimiting((now) => (now === limiting ? null : now))} />}
      {limiting?.a.kind === 'key' && <KeyLimit key={limiting.ask} account={limiting.a} name={limiting.name} limit={limiting.a.spend_limit?.month} onClose={() => setLimiting((now) => (now === limiting ? null : now))} />}
    </section>
  )
}
