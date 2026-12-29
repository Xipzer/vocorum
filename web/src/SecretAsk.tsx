// An agent asks for keys (src/secret-asks.ts): a row for each, with its name and a covered field, and one Save for all.
// The values go from here into his vault and nowhere else; saved or dismissed, the card folds to one line.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from 'react'
import type { SecretAsk } from '../../src/secret-ask-types.ts'
import { api, ApiError, type SecretInfo } from './api.ts'
import { useConfirmers } from './elsewhere.tsx'
import { ErrorRow } from './ErrorRow.tsx'
import { failureText } from './failure.ts'
import { useGuest } from './guests/frames.ts'
import { Icon } from './icons.tsx'
import { PasteField } from './PasteField.tsx'
import { NO_FILL } from './save-key.ts'
import { knownSecrets, useKnown } from './known.ts'
import { askedAgain, askForms, broughtOver, freshForm, onAskedAgain, linesIn, nameOf, pasted, SECRET_NAME, type AskForm, type AskRow } from './secret-ask.ts'
import { confirmSecret } from './secret-confirm.ts'
import { displayName } from './text.ts'
import { store, useMachineName, useStore } from './store.ts'
import { unfold } from './unfold.ts'
import { Waits } from './WaitRing.tsx'
import { inSentence } from './direction.ts'
import { AS_TYPED } from './keyboard-asks.ts'

const keys = (n: number) => (n === 1 ? '1 key' : `${n} keys`)
const purpose = (why: string | null) => (!why ? '' : /^(?:for|to)\b/i.test(why) ? ` ${inSentence(why)}` : ` for ${inSentence(why)}`)

const Names = ({ names }: { names: string[] }) => <span className="secret-ask-names">{names.map((name) => <code key={name}>{name}</code>)}</span>

// One line, whatever the number: up to two names stand in it where they fit, the rest come out from under it at a press.
function Outcome({ ask, names, open, onOpen }: { ask: SecretAsk; names: string[]; open: boolean; onOpen: () => void }) {
  const [cut, setCut] = useState(false)
  const line = useRef<HTMLSpanElement>(null)
  const few = names.length <= 2
  useLayoutEffect(() => {
    const el = line.current
    if (!el) return
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1 || [...el.children].some((c) => c.scrollWidth > c.clientWidth + 1))
    measure()
    const seen = new ResizeObserver(measure)
    seen.observe(el)
    return () => seen.disconnect()
  }, [few])
  return <>
    <Icon name={ask.state === 'saved' ? 'check' : 'key'} size={16} />
    <b>{ask.state === 'saved' ? `${keys(names.length)} saved` : ask.state === 'replaced' ? 'Asked again below' : 'Dismissed'}</b>
    {few && <span className="secret-ask-names in-line" ref={line}>{names.map((name) => <code key={name}>{name}</code>)}</span>}
    {(!few || cut || open) && <button type="button" className="secret-ask-more" aria-label={open ? 'Hide names' : 'Show names'} aria-expanded={open} onClick={onOpen}><Icon name="chevron" size={14} /></button>}
  </>
}

export function SecretAskCard({ threadId, ask }: { threadId: string; ask: SecretAsk }) {
  // As it is drawn: it follows the hub's word with the fold in between.
  const [shown, setShown] = useState(ask)
  const head = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState<string | null>(null)
  const me = useStore((d) => d.state?.me?.id), owner = useStore((d) => d.state?.hub_owner === true), guest = useGuest()
  const asked = useStore((d) => d.state?.users.find((u) => u.id === ask.user_id))
  // The answer to his press and the hub's word to every window both say it: a second fold would cut the first one short.
  const over = useRef(ask.state !== 'open')
  const settle = (next: SecretAsk) => {
    if (next.state === 'replaced') askedAgain(threadId, next)
    askForms.drop(next.id)
    if (over.current) return
    over.current = true
    // He may have gone to another chat meanwhile: there is nothing left to fold.
    if (head.current) unfold(head.current, () => setShown(next))
  }
  // Also when it ended while he was elsewhere, and nothing folds here any more.
  useEffect(() => {
    if (ask.state === 'open') return
    if (ask.state === 'replaced') askedAgain(threadId, ask)
    askForms.drop(ask.id)
  }, [ask])
  useEffect(() => {
    if (ask.state === shown.state) return
    if (ask.state === 'open') return
    // Outside React's own commit: the fold draws at once to see where everything goes.
    let on = true
    queueMicrotask(() => { if (on && head.current) settle(ask) })
    return () => { on = false }
  }, [ask, shown.state])
  const act = async (what: 'save' | 'dismiss', job: () => Promise<SecretAsk>, taken?: () => Promise<unknown>) => {
    if (busy) return
    const viewer = store.viewerGuard()
    setBusy(what)
    setError(null)
    try {
      const done = await job()
      if (viewer()) settle(done)
    } catch (e) {
      if (!viewer()) return
      const body = e instanceof ApiError ? (e.body as { ask?: SecretAsk } | null) : null
      // Another of his devices was first.
      if (e instanceof ApiError && e.reason === 'settled' && body?.ask) return settle(body.ask)
      // Its row says so, as soon as his vault is read again.
      if (e instanceof ApiError && e.reason === 'taken' && (await taken?.())) return
      setError(failureText(e, what === 'save' ? 'Not saved.' : 'Not dismissed.'))
    } finally {
      if (viewer()) setBusy(null)
    }
  }
  const [listed, setListed] = useState(false)
  const names = shown.state === 'saved' ? (shown.saved?.map((s) => s.name) ?? []) : shown.names
  const open = shown.state === 'open', mine = !guest && (owner || me === ask.user_id)
  return (
    <div className={`secret-ask fold-frame ${shown.state}`} data-edge={open ? 'waiting' : undefined} data-row-action="">
      <div className="secret-ask-head" ref={head}>
        {open ? <><Icon name="key" size={16} /><b>{keys(ask.names.length)}{purpose(ask.why)}</b>
          {mine && <button type="button" className="icon-button secret-ask-close" aria-label="Dismiss" title="Dismiss" disabled={Boolean(busy)} onClick={() => void act('dismiss', async () => (await api.dismissSecretAsk(threadId, ask.id)).ask)}><Icon name="close" /></button>}
        </> : <Outcome ask={shown} names={names} open={listed} onOpen={() => unfold(head.current!, () => setListed(!listed))} />}
      </div>
      {open && (mine ? <Form threadId={threadId} ask={ask} busy={busy} error={error} onError={setError} act={act} /> : (
        <div className="unfolds"><div className="secret-ask-body">
          <Names names={ask.names} />
          <p className="secret-ask-note">{asked ? `Waits for ${inSentence(displayName(asked))}` : 'Waits for the owner'}</p>
        </div></div>
      ))}
      {!open && listed && <div className="unfolds"><div className="secret-ask-body"><Names names={names} /></div></div>}
    </div>
  )
}

type Busy = 'save' | 'dismiss' | null
type Act = (what: 'save' | 'dismiss', job: () => Promise<SecretAsk>, taken?: () => Promise<unknown>) => Promise<void>

function Form({ threadId, ask, busy, error, onError, act }: { threadId: string; ask: SecretAsk; busy: Busy; error: string | null; onError: (error: string | null) => void; act: Act }) {
  const [form, setFormState] = useState<AskForm>(() => askForms.get(ask.id) ?? freshForm(ask))
  const [own, setOwn] = useState<SecretInfo[] | null>(() => knownSecrets.get('') ?? null)
  useKnown(knownSecrets, '', own)
  const [seen, setSeen] = useState<number | null>(null)
  const [who, setWho] = useState(false)
  const box = useRef<HTMLFormElement>(null)
  const machines = useStore((d) => d.state?.machines ?? []), machineName = useMachineName()
  const { here } = useConfirmers()
  const id = useId()
  const here1 = ask.machine.toLowerCase()
  const setForm = (next: AskForm) => { askForms.set(ask.id, next, threadId); setFormState(next); onError(null) }
  const latest = useRef(form)
  latest.current = form
  useEffect(() => {
    const take = () => { const next = broughtOver(threadId, ask, latest.current); if (next !== latest.current) setForm(next) }
    take()
    return onAskedAgain(take)
  }, [ask.id])
  const setRow = (at: number, change: Partial<AskRow>) => setForm({ ...form, rows: form.rows.map((r, i) => (i === at ? { ...r, ...change } : r)) })
  const load = () => api.secrets().then((r) => (setOwn(r.secrets), r.secrets), () => null)
  useEffect(() => { void load() }, [])
  // Shown only while he is in its field: covered again when he leaves it, or the app.
  useEffect(() => {
    if (seen === null) return
    const cover = () => setSeen(null)
    document.addEventListener('visibilitychange', cover)
    window.addEventListener('blur', cover)
    return () => { document.removeEventListener('visibilitychange', cover); window.removeEventListener('blur', cover) }
  }, [seen])

  const held = (r: AskRow) => own?.find((s) => s.name === r.name)
  const given = form.rows.filter((r) => r.kept || r.value.trim())
  const twice = (r: AskRow) => given.includes(r) && given.some((o) => o !== r && o.name === r.name)
  const wrong = (r: AskRow) => (given.includes(r) && !SECRET_NAME.test(r.name) ? 'A name starts with a letter' : twice(r) ? 'Two keys have this name' : null)
  // His vault opens a key to another machine, or changes one, only with his passkey.
  const passkey = (r: AskRow) => { const had = held(r); return Boolean(had && (r.kept ? !had.machines.includes(here1) : r.value.trim())) }
  const ready = given.length > 0 && !given.some((r) => wrong(r) || (passkey(r) && !here))

  const save = () => act('save', async () => {
    let rows = form.rows
    for (const r of given) if (passkey(r)) {
      const had = held(r)!, value = r.value.trim() ? r.value : undefined
      const changed = await confirmSecret<SecretInfo>(r.name, 'change', { ...(value && !r.kept && { value: tidy(value) }), machines: [...new Set([...had.machines, ...form.machines])] })
      setOwn((list) => list?.map((s) => (s.name === changed.name ? changed : s)) ?? null)
      // It is done: a second try does not ask for it again.
      rows = rows.map((o) => (o.name === r.name ? { ...o, value: '', kept: true } : o))
      setForm({ ...form, rows })
    }
    const sent = rows.filter((r) => r.kept || r.value.trim()).map((r) => ({ asked: r.asked, name: r.name, ...(r.kept ? { kept: true as const } : { value: tidy(r.value) }) }))
    return (await api.saveSecretAsk(threadId, ask.id, { rows: sent, machines: form.machines })).ask
  }, load)
  const fields = () => [...box.current!.querySelectorAll<HTMLInputElement>('input.secret-ask-value')]
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    e.preventDefault()
    const all = fields(), next = all[all.indexOf(e.currentTarget) + 1]
    if (next && e.currentTarget.classList.contains('secret-ask-value')) next.focus()
    else if (e.currentTarget.classList.contains('secret-ask-name')) (e.currentTarget.closest('.secret-ask-row')!.querySelector<HTMLInputElement>('.secret-ask-value') ?? next)?.focus()
    else if (ready) void save()
  }
  const onPaste = (at: number) => (e: ClipboardEvent<HTMLInputElement>) => {
    const rows = pasted(form.rows, at, e.clipboardData.getData('text/plain'))
    if (!rows) return
    e.preventDefault()
    setForm({ ...form, rows })
  }
  const others = machines.filter((m) => m.toLowerCase() !== here1)
  return (
    <form ref={box} className="unfolds" autoComplete="off" onSubmit={(e: FormEvent) => { e.preventDefault(); if (ready) void save() }}>
      <div className="secret-ask-body">
        <div className="secret-ask-rows">
          {form.rows.map((r, i) => {
            const had = held(r), said = wrong(r), long = r.value.includes('\n')
            const note = said ?? (r.kept || !had ? null : !r.value.trim() ? 'You already have this one.' : here ? 'You already have this one. Save replaces it, with your passkey.' : 'You already have this one. Give it another name.')
            return (
              <div className="secret-ask-row" key={r.asked ?? `+${i}`} role="group" aria-label={r.asked ?? r.name}>
                <label className="secret-ask-named"><input {...AS_TYPED} dir="auto" className="settings-input secret-ask-name" aria-label={`Name of key ${i + 1}`} value={r.name} autoCapitalize="characters" autoComplete="off" enterKeyHint="next" disabled={Boolean(busy)}
                  onChange={(e) => setRow(i, { name: nameOf(e.target.value), kept: undefined })} onKeyDown={onKey} /><Icon name="pencil" size={12} /></label>
                {r.kept || long ? (
                  <div className="settings-input secret-ask-set">
                    <span>{r.kept ? 'Uses the one you have' : `${linesIn(r.value)} lines`}</span>
                    <button type="button" className="icon-button" aria-label={`Clear ${r.name}`} disabled={Boolean(busy)} onClick={() => setRow(i, { value: '', kept: undefined })}><Icon name="close" /></button>
                  </div>
                ) : (
                  <PasteField className="settings-input secret-ask-value" type={seen === i ? 'text' : 'password'} aria-label={`Key for ${r.name}`} aria-describedby={note ? `${id}-${i}` : undefined} placeholder="Paste the key" value={r.value} spellCheck={false}
                    autoComplete={NO_FILL} autoCorrect="off" autoCapitalize="off" data-1p-ignore="" data-lpignore="true" data-bwignore="" enterKeyHint={i === form.rows.length - 1 ? 'done' : 'next'} disabled={Boolean(busy)}
                    onChange={(e) => setRow(i, { value: e.target.value })} onPaste={onPaste(i)} onKeyDown={onKey} onBlur={() => setSeen(null)}>
                    <button type="button" className="icon-button secret-ask-eye" aria-label={seen === i ? 'Hide' : 'Show'} aria-pressed={seen === i} title={seen === i ? 'Hide' : 'Show'}
                      onMouseDown={(e) => e.preventDefault()} onClick={(e) => { e.currentTarget.parentElement!.querySelector('input')!.focus(); setSeen(seen === i ? null : i) }}><Icon name={seen === i ? 'eyeOff' : 'eye'} /></button>
                  </PasteField>
                )}
                {note && <p className={`secret-ask-note${said ? ' bad' : ''}`} id={`${id}-${i}`}>{note}{had && !r.kept && !r.value.trim() && (had.machines.includes(here1) || here) && <> <button type="button" className="link-button" onClick={() => setRow(i, { kept: true })}>Use it</button></>}</p>}
              </div>
            )
          })}
        </div>
        {error && <ErrorRow className="secret-ask-error" retry={ready ? () => void save() : undefined} busy={Boolean(busy)}>{error}</ErrorRow>}
        <div className="secret-ask-foot">
          {others.length ? (
            <button type="button" className="secret-ask-who" aria-expanded={who} onClick={() => setWho(!who)}>
              <Icon name="server" size={14} /><span>For agents on {form.machines.length > 1 ? `${form.machines.length} computers` : machineName(ask.machine)}</span><Icon name="chevron" size={12} />
            </button>
          ) : <span className="secret-ask-who"><Icon name="server" size={14} /><span>For agents on {machineName(ask.machine)}</span></span>}
          <button type="submit" className="button success secret-ask-save" disabled={!ready || Boolean(busy)}><Waits on={busy === 'save'} failed={!!error}>Save</Waits></button>
        </div>
        {who && (
          <div className="secret-ask-machines" role="group" aria-label="Whose agents may use them">
            {[ask.machine, ...others].map((m) => {
              const low = m.toLowerCase(), on = form.machines.includes(low)
              return <button key={low} type="button" className="secret-ask-machine" role="checkbox" aria-checked={on} disabled={low === here1 || Boolean(busy)} onClick={() => setForm({ ...form, machines: on ? form.machines.filter((x) => x !== low) : [...form.machines, low] })}>
                {on && <Icon name="check" size={12} />}{machineName(m)}
              </button>
            })}
          </div>
        )}
      </div>
    </form>
  )
}

// Spaces that came along with a copy are not part of a key; a key of several lines keeps its last line's end.
const tidy = (value: string) => (value.includes('\n') ? value : value.trim())
