// Limits on the Usage page: each login or API key the agents work through, as a ledger on the
// page's own ground. One row group per account in three fixed columns: who it is and what uses
// it; a bar per limit with how much is used and left, every bar on the same two edges down the
// page; when each limit resets. Its state is plain coloured text at the end of its first line.
// What cannot be used comes first, then the nearest to a limit. No cards.

import { useEffect, useRef, useState } from 'react'
import { call } from '../api.ts'
import { actionNeeded, LoginMeasure, capped, endThere, limitMoney, LIMITS_UNKNOWN, NoPlan, ownLimitText, spendText, stands } from '../Accounts.tsx'
import { signIns } from '../account-actions.ts'
import { useStanding } from '../dashboard-reports.ts'
import { hubNow } from '../hub-clock.ts'
import { every } from '../seconds.ts'
import { whileSeen } from '../while-seen.ts'
import { UsageLimit } from '../KeyLimit.tsx'
import { signInAt } from '../login.tsx'
import { signInWhere } from '../SignInAll.tsx'
import { NotLoaded } from '../NotLoaded.tsx'
import { known, refused, useWhenBack } from '../known.ts'
import { Outlines } from '../Outlines.tsx'
import { couldNotRead } from '../failure.ts'
import { useTimes } from '../day-turn.ts'
import { openOutside } from '../outside.ts'
import { ProviderMark } from '../providers.tsx'
import { below, Sheet, type SheetSpec } from '../Sheet.tsx'
import { store, useMachineName, useStore } from '../store.ts'
import { UsageBar } from '../UsageBar.tsx'
import { activeOn, balanceText, creditPage, device as deviceOf, elapsed, headline, inOrder, kindLine, lastLimited, limitMeasure, limitState, moment, named, ownLimits, pastOwnLimits, resets, rolling, runsOutAt, share, signedOutOn, stateOf, stateText, usedLeft, week, type PlanAccount, type PlanLimit } from '../plans.ts'
import { InRows, noteThere, SideBySide, threadCount } from './computers.tsx'
import { whole, withRoom } from '../plans.ts'
import { Behind, Group, Item, Thing } from '../SettingsKit.tsx'
import { Cards } from '../PushesHere.tsx'
import { MachineFace } from '../MachineFace.tsx'
import { PHONE, useMediaQuery } from '../viewport.ts'

type Answer = { accounts: PlanAccount[]; silent?: string[] }

const kept = known<PlanAccount[]>()

/** `wrong`: he has to see to its login, however little of it is used. */
type Wrong = { wrong: boolean }
function Limit({ limit, own, now, runs, wrong }: Wrong & { limit: PlanLimit; /** His own limits on it, in per cent. */ own?: number[]; now: number; runs: boolean }) {
  const used = share(limit)
  const state = limitState(limit)
  const text = usedLeft(limit)
  const when = resets(limit, now)
  // Used faster than its window passes: when it runs out, where the clock time would be. What nothing runs on is not being used.
  const out = state === 'stopped' || !runs ? null : runsOutAt(limit, now)
  // On the bar itself: how much is used against how much of its window has passed.
  const gone = rolling(limit) ? null : elapsed(limit, now)
  const pace = gone === null || !text.used ? text.used : `${text.used}, ${Math.round(gone * 100)}% of the window gone`
  return (
    <div className={`pl-limit ${state}`} role="listitem">
      <span className="pl-label" title={limit.label}>
        {limit.label}
      </span>
      <UsageBar className="pl-track" value={used} measure={limitMeasure(limit)} tone={wrong ? 'stopped' : undefined} marks={own} label={`${limit.label} used`} said={text.used ? `${text.used}, ${text.left}` : when!.words} title={pace || undefined} />
      <span className="pl-numbers num">
        {text.used && <><b>{text.used}</b><span className="pl-left"> · {text.left}</span></>}
      </span>
      <span className="pl-when">
        <span className="pl-reset" data-used={!text.used ? undefined : limit.limit ? text.used : `${whole(used)}%`}>
          {when?.words}
        </span>
        {out ? <span className="pl-at ahead">runs out about {moment(out, now)}</span> : when?.at ? <span className="pl-at num">{when.at}</span> : null}
      </span>
    </div>
  )
}

// Paid use beyond the plan: off, on, or on with this month's use against its cap as a bar like the limits'.
function Extra({ extra, wrong }: Wrong & { extra: NonNullable<PlanAccount['extra']> }) {
  const capped = extra.enabled && extra.limit && extra.used !== undefined
  if (!capped)
    return (
      <div className="pl-limit pl-plain" role="listitem">
        <span className="pl-label">Extra usage</span>
        <span className="pl-wide">{extra.enabled ? (extra.used !== undefined ? <><b className="num">{extra.used}</b> used this month</> : 'on') : 'off'}</span>
      </div>
    )
  const limit: PlanLimit = { id: 'extra', label: 'Extra usage', used: extra.used!, limit: extra.limit! }
  return <Month label="Extra usage" limit={limit} wrong={wrong} {...usedLeft(limit)} />
}

// A month's use against its cap, as a bar like the limits'.
function Month({ label, limit, used, left, title, wrong }: Wrong & { label: string; limit: PlanLimit; used: string; left: string; title?: string }) {
  return (
    <div className={`pl-limit ${limitState(limit)}`} role="listitem">
      <span className="pl-label" title={title}>{label}</span>
      <UsageBar className="pl-track" value={share(limit)} measure="spend" tone={wrong ? 'stopped' : undefined} label={`${label} used`} said={`${used}, ${left}`} title={used} />
      <span className="pl-numbers num">
        <b>{used}</b>
        <span className="pl-left"> · {left}</span>
      </span>
      <span className="pl-when">
        <span className="pl-reset" data-used={used}>
          this month
        </span>
      </span>
    </div>
  )
}

// `away`: opened under "Signed out", where its line has said its name and its computers.
function Account({ account, all, now, away, onOpen, onLimit }: { account: PlanAccount; all: PlanAccount[]; now: number; away?: boolean; onOpen: (id: string) => void; onLimit: (a: PlanAccount) => void }) {
  const [menu, setMenu] = useState<SheetSpec | null>(null)
  const name = named(account, all), device = deviceOf(account, all), machineName = useMachineName()
  const state = stateOf(account), wrong = actionNeeded(account)
  const more = creditPage(account)
  const spent = account.kind === 'key' && account.spend?.month !== undefined ? spendText(account) : '', cap = capped(account)
  const on = account.machines.map(machineName).join(', ')
  // Each computer's row has its own; what an older hub does not place stands with what the account is.
  const threads = !away ? account.threads.filter((t) => !t.machine || !account.machines.includes(t.machine)) : account.threads
  const signs = () => signInWhere(account, name)
  // Else a computer's own row says it.
  const again = useStore(() => (!away ? [] : account.status === 'login' ? account.machines : signedOutOn(account)).filter((m) => signs()?.there.includes(m) || signInAt(m)).join('\n')).split('\n').filter(Boolean)
  // Of one computer the title names it; of several each thread does.
  const list = (at: Element, of: PlanAccount['threads'], where?: string) => setMenu({ title: where ? `In use on ${where}` : 'In use by', at: below(at, 'start'), groups: [of.map((t) => {
    const sub = [!where && t.machine && machineName(t.machine), t.working && 'working'].filter(Boolean).join(' · ')
    return { label: t.name, ...(sub && { sub }), icon: 'thread' as const, run: () => onOpen(t.id) }
  })] })
  return (
    <li className={`pl-account ${state}`} data-action={wrong || undefined}>
      <div className="pl-head">
        <span className="pl-mark" aria-hidden="true">
          <ProviderMark model={{ id: account.provider.toLowerCase(), provider: account.provider.toLowerCase() }} size={18} />
        </span>
        {!away && <h3 className="pl-name" dir="auto" title={name}>
          {name}
        </h3>}
        <span className={`pl-state ${state}`} data-stands={stands(account)}>{stateText(account, now)}</span>
      </div>
      <div className="pl-who">
        {more ? <span className="pl-with"><span className="pl-kind">{kindLine(account)}</span><button className="pl-uses" onClick={() => openOutside(more)}>Add credit</button></span> : <span className="pl-kind">{kindLine(account)}</span>}
        {threads.length > 0 ? (
          <button className="pl-uses" aria-haspopup="menu" onClick={(e) => list(e.currentTarget, threads)}>
            {threadCount(threads.length)}
          </button>
        ) : (
          away && <span className="pl-uses none">{account.active ? 'in use' : 'not in use'}</span>
        )}
        {account.own_limit_on && <button className="pl-uses" onClick={() => onLimit(account)}>{account.own_limit ? `Limit ${ownLimitText(account)}` : 'Set limit'}</button>}
        {account.last_limited && state !== 'stopped' && <span className="pl-last">{lastLimited(account, now)}</span>}
        {!away && <InRows account={account} all={all} now={now} onThreads={list} />}
        {again.length > 0 && <span className="pl-where"><button type="button" className="pl-uses" aria-haspopup={again.length > 1 && !signs()?.there.length ? 'menu' : undefined} onClick={(e) => (signs()?.there.length ? signs()!.run() : again.length > 1 ? setMenu({ title: name, at: below(e.currentTarget, 'start'), groups: [signIns(again)] }) : signInAt(again[0])?.())}>Sign in again</button></span>}
      </div>
      <div className="pl-limits" role="list" aria-label={`${name}${device ? ` on ${on}` : ''} limits`}>
        {account.limits.map((l) => (
          <Limit key={l.id} limit={l} own={l === week(account) ? ownLimits(account) : undefined} now={now} wrong={wrong} runs={account.threads.length > 0 || account.active === true || activeOn(account).length > 0} />
        ))}
        {account.extra && <Extra extra={account.extra} wrong={wrong} />}
        {account.balance && (
          <div className="pl-limit pl-plain" role="listitem">
            <span className="pl-label">Credit</span>
            <span className="pl-wide">
              <b className="num">{balanceText(account.balance)}</b>
            </span>
          </div>
        )}
        {cap && <Month label="Spent" title="Counted from your agents' own runs" limit={cap.limit} used={cap.used} left={cap.left} wrong={wrong} />}
        {spent && !cap && (
          <div className="pl-limit pl-plain" role="listitem">
            <span className="pl-label">Spent</span>
            <span className="pl-wide" title="Counted from your agents' own runs">
              <b className="num">{spent}</b>
            </span>
          </div>
        )}
        {account.spend_limit && !cap && (
          <div className="pl-limit pl-plain" role="listitem">
            <span className="pl-label">Monthly limit</span>
            <span className="pl-wide">
              <b className="num">{limitMoney(account.spend_limit.month)}</b>
            </span>
          </div>
        )}
        {account.limits.length === 0 && !account.extra && !account.balance && !spent && !account.spend_limit && <p className="pl-nothing">{account.kind === 'key' ? 'A key reports no limits' : LIMITS_UNKNOWN}</p>}
      </div>
      {menu && <Sheet spec={menu} onClose={() => setMenu(null)} />}
    </li>
  )
}

const Mark = ({ of, size }: { of: PlanAccount; size: number }) => <span className="db-account-mark" aria-hidden="true"><ProviderMark model={{ id: of.provider.toLowerCase(), provider: of.provider.toLowerCase() }} size={size} /></span>

/** A login where there is no room for all of it: its line, and the page behind it. */
function Login({ account, all, now, onOpen, onLimit }: { account: PlanAccount; all: PlanAccount[]; now: number; onOpen: (id: string) => void; onLimit: (a: PlanAccount) => void }) {
  const [open, setOpen] = useState(false), [menu, setMenu] = useState<SheetSpec | null>(null)
  const name = named(account, all), machineName = useMachineName(), using = activeOn(account), cap = capped(account), more = creditPage(account), out = signedOutOn(account)
  const state = account.status === 'ok' ? '' : stateText(account, now), loose = account.threads.filter((t) => !t.machine || !account.machines.includes(t.machine))
  const list = (machine: string, of: PlanAccount['threads']) => setMenu({ title: machine ? `In use on ${machineName(machine)}` : 'In use by', groups: [of.map((t) => ({ label: t.name, icon: 'thread' as const, run: () => onOpen(t.id) }))] })
  const limit = (label: string, l: PlanLimit, value: string, own?: number[]) => <Item key={label} label={label} line value={value} note={<UsageBar value={share(l)} measure={limitMeasure(l)} tone={actionNeeded(account) ? 'stopped' : undefined} marks={own} />} />
  return <>
    <Item lead={<Mark of={account} size={22} />} label={name} note={<LoginMeasure a={account} now={now} on={account.machines} />} opens={() => setOpen(true)} />
    {open && (
      <Behind title="Limits" onBack={() => setOpen(false)}>
        <Thing picture={<Mark of={account} size={34} />} name={name}>{kindLine(account)}</Thing>
        {state && <Group><Item label={state.replace(/ until .*| since .*/, '')} line edge="warn" value={account.until ? `until ${moment(account.until, now)}` : account.since ? moment(account.since, now) : undefined} />{more && <Item label="Add credit" opens={() => openOutside(more)} outside />}</Group>}
        {(account.limits.length > 0 || cap || account.balance) && <Group>
          {account.limits.map((l) => limit(l.label, l, [l.last_read !== undefined ? '' : l.limit ? usedLeft(l).used : `${whole(share(l))}%`, resets(l, now)?.words.replace(/^resets in /, '')].filter(Boolean).join(' · '), l === week(account) ? ownLimits(account) : undefined))}
          {cap && limit('Spent', cap.limit, cap.used)}
          {account.balance && <Item label="Credit" line value={balanceText(account.balance)} />}
        </Group>}
        <Group title="Computers">
          {account.machines.map((m) => {
            const threads = account.threads.filter((t) => t.machine === m), away = account.status === 'login' || out.includes(m), again = away ? signInAt(m) : undefined, ends = endThere(account, all, now, m)
            return threads.length && !away
              ? <Item key={m} lead={<MachineFace machine={m} named />} label={machineName(m)} note={noteThere(account, m, ends)} value={threadCount(threads.length)} opens={() => list(m, threads)} />
              : <Item key={m} lead={<MachineFace machine={m} named />} label={machineName(m)} note={noteThere(account, m, ends)} line value={again ? undefined : away ? 'Signed out' : ends ? undefined : using.includes(m) ? 'In use' : 'Saved'}>{again && <button type="button" className="button" onClick={() => again()}>Sign in</button>}</Item>
          })}
        </Group>
        {(loose.length > 0 || account.own_limit_on) && <Group>
          {loose.length > 0 && <Item label="Threads" value={loose.length} opens={() => list('', loose)} />}
          {account.own_limit_on && <Item label="Your limit" value={account.own_limit ? ownLimitText(account) : 'Not set'} opens={() => onLimit(account)} />}
        </Group>}
      </Behind>
    )}
    {menu && <Sheet spec={menu} onClose={() => setMenu(null)} />}
  </>
}

// Its account is drawn as it opens, so what stands under it glides (rows-glide.ts).
function Away({ account, all, ...rest }: Parameters<typeof Account>[0]) {
  const [open, setOpen] = useState(false)
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary onClick={(e) => { e.preventDefault(); setOpen(!open) }}><span><b>{named(account, all)}</b><SideBySide account={account} /></span><small>{account.provider}</small></summary>
      {open && <ul className="pl-list"><Account account={account} all={all} away {...rest} /></ul>}
    </details>
  )
}

export function Plans({ onOpen }: { onOpen: (id: string) => void }) {
  const [report, setReport] = useState<PlanAccount[] | null>(() => kept.get('') ?? null), accounts = useStanding(report)
  const nameOf = useMachineName(), phone = useMediaQuery(PHONE)
  const [error, setError] = useState<string | null>(null)
  const [again, setAgain] = useState(0)
  // Its times go on also while nothing is heard, by the hub's clock, as they do on Machines.
  const [now, setNow] = useState(hubNow), times = useTimes()
  useEffect(() => setNow(hubNow()), [times, accounts])
  useEffect(() => every(30_000, () => setNow(hubNow())), [])
  // The login as it was when asked, and not with its line: that one is another as soon as another machine reads the login,
  // and what is being typed went with it.
  const [limiting, setLimiting] = useState<{ a: PlanAccount; ask: number } | null>(null)
  const silent = useRef<string[]>(undefined)
  const asks = useRef(0), limit = (a: PlanAccount) => setLimiting({ a, ask: ++asks.current })
  useEffect(() => {
    let live = true
    const read = () =>
      // A hub from before it kept plans and keys (no plan-usage in its features) is not asked.
      store.data.state?.features?.includes('plan-usage')
        ? void call<Answer>('/client/usage/plans').then(
            (a) => {
              kept.set('', a.accounts)
              silent.current = a.silent
              if (live) (setReport(a.accounts), setError(null))
            },
            (e: Error) => {
              if (refused(e)) kept.drop('')
              if (live) (refused(e) && setReport(null), setError(couldNotRead('Couldn’t load the limits.', e)))
            },
          )
        : setReport([])
    // Limits move while agents work: read again each minute the page is in front, and on a reconnect.
    const unwatch = whileSeen(read, 60_000)
    const off = store.onEvent((type) => void ((type === 'RESYNC' || type === 'USAGE_PLANS') && read()))
    return () => {
      live = false
      unwatch()
      off()
    }
  }, [again])
  useWhenBack(error !== null, () => setAgain((n) => n + 1))
  // What was read stays while a later look fails: only the line above it says so.
  const failed = error && <NotLoaded line={Boolean(accounts)} retry={() => setAgain((n) => n + 1)} meanwhile={accounts ? null : <Outlines of={phone ? 'plan line' : 'plan'} label="Loading the limits" />}>{error}</NotLoaded>
  if (!accounts) return error ? failed : <Outlines of={phone ? 'plan line' : 'plan'} label="Loading the limits" />
  if (accounts.length === 0)
    return <NoPlan silent={silent.current} />
  const all = accounts, ordered = inOrder(all), past = pastOwnLimits(all, nameOf)
  // One he has to sign in to again stands with the others, first of them; what nothing runs on is folded away.
  const signedOut = ordered.filter((a) => a.status === 'login' && !actionNeeded(a))
  if (phone) return (
    <div className="pl">
      {failed}
      <Cards>
        <Group title={withRoom(accounts) === null ? headline(accounts, now).split('.')[0]! : `${withRoom(accounts)} of ${accounts.length} have room`} note={past || undefined}>
          {[...ordered.filter((a) => !signedOut.includes(a)), ...signedOut].map((a) => <Login key={a.id} account={a} all={all} now={now} onOpen={onOpen} onLimit={limit} />)}
        </Group>
      </Cards>
      {limiting && <UsageLimit key={limiting.ask} account={limiting.a} name={named(limiting.a, accounts)} onClose={() => setLimiting((now) => (now === limiting ? null : now))} />}
    </div>
  )
  return (
    <div className="pl">
      {failed}
      <p className="pl-headline" role="status">
        {accounts.length === 1 && past ? past : `${headline(accounts, now)} ${past}`}
      </p>
      <ul className="pl-list" aria-label="Limits">
        {ordered.filter((a) => !signedOut.includes(a)).map((a) => (
          <Account key={a.id} account={a} all={all} now={now} onOpen={onOpen} onLimit={limit} />
        ))}
      </ul>
      {limiting && <UsageLimit key={limiting.ask} account={limiting.a} name={named(limiting.a, accounts)} onClose={() => setLimiting((now) => (now === limiting ? null : now))} />}
      {signedOut.length > 0 && <section className="pl-away">
        <h3>Signed out · {signedOut.length}</h3>
        {signedOut.map((a) => <Away key={a.id} account={a} all={all} now={now} onOpen={onOpen} onLimit={limit} />)}
      </section>}
    </div>
  )
}
