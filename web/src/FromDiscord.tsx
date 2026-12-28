// "Move from Discord" for whoever never had Kimaki there: a bot of his own is made on Discord's page, its token goes into one
// covered field, and the hub does the rest with it (src/discord/bring.ts): who he is, what the bot may read, the link that adds
// it, and the server itself. With a Kimaki on the hub's computer that way is offered instead (MoveFromDiscord.tsx).
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { api, type Bring } from './api.ts'
import { copyText } from './clipboard.tsx'
import { Confirm } from './Confirm.tsx'
import { Dialog } from './Dialog.tsx'
import { inSentence, sideBySide } from './direction.ts'
import { failureText } from './failure.ts'
import { onlineHome } from './home-machine.ts'
import { goTo } from './layers.ts'
import { Icon } from './icons.tsx'
import { notCome, type Row as HealthRow } from './MoveFromDiscord.tsx'
import * as outbox from './outbox.ts'
import { PasteField } from './PasteField.tsx'
import { PressButton } from './PressButton.tsx'
import { initials } from './ServerRail.tsx'
import { sessionActions } from './Sheet.tsx'
import { store, useStore } from './store.ts'
import { numberText } from './time-format.ts'
import { E } from './emoji.tsx'
import { WaitLine } from './WaitRing.tsx'

const NEW_BOT = 'https://discord.com/developers/applications?new_application=true'
const count = (n: number, one: string, many = `${one}s`) => `${numberText(n)} ${n === 1 ? one : many}`
type Server = Bring['servers'][number]
type Tell = (ask: () => Promise<Bring>) => Promise<unknown>

let heard: { now: Bring; viewer: () => boolean } | null = null

/** Null: not offered here. `task`: what his own agent is told, where he leaves it to that. */
export function useBring(task?: string) {
  const offered = useStore((d) => d.state?.hub_owner === true && d.state.features?.includes('discord-bring') === true)
  const online = useStore((d) => d.online)
  const [now, setNow] = useState<Bring | null>(() => (heard?.viewer() ? heard.now : null)), [open, setOpen] = useState(false), [ending, setEnding] = useState(false)
  const tell = useCallback<Tell>((ask) => {
    const viewer = store.viewerGuard()
    return ask().then((next) => {
      if (!viewer()) return
      heard = { now: next, viewer }
      setNow(next)
    })
  }, [])
  const reading = now?.servers.some((g) => g.state === 'reading') === true, pace = open && (reading || now?.stage === 'server') ? 3_000 : reading ? 10_000 : 60_000
  useEffect(() => {
    if (!offered || !online) return
    const read = () => { if (document.visibilityState === 'visible') tell(api.bring).catch(() => {}) }
    read()
    const timer = setInterval(read, pace)
    // He was on Discord's page.
    document.addEventListener('visibilitychange', read)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', read) }
  }, [offered, online, pace, tell])
  if (!offered || now?.offered === false) return null
  const begun = (now?.servers ?? []).filter((g) => g.state !== 'found'), one = begun.find((g) => g.state === 'reading') ?? begun.find((g) => g.state === 'stopped') ?? begun.find(short)
  const press = () => {
    setOpen(true)
    // The first look at it failed, or is on its way.
    if (!now) tell(api.bring).catch((e) => { setOpen(false); store.fail(failureText(e)) })
  }
  return {
    line: one ? `${inSentence(one.name)}: ${said(one)}` : begun.length ? `${inSentence(sideBySide(begun.map((g) => g.name), ', '))} is here` : 'Bring your server over',
    press,
    now: one !== undefined,
    needs: begun.filter((g) => g.state === 'stopped').length,
    servers: begun.map((g) => g.id),
    // Skipped tips do not take it away.
    rows: !begun.length ? [{ id: 'discord-bring', title: 'Move from Discord', quiet: true, icon: 'download', state: 'done', line: 'Channels, messages and people come here', actions: <button className="button" onClick={press}>Bring your server over</button> } satisfies HealthRow] : begun.map((g): HealthRow => ({
      id: `discord-server ${g.id}`, title: g.name, quiet: g.state === 'here' && !short(g),
      icon: short(g) ? 'warn' : g.state === 'here' ? 'tick' : g.state === 'reading' ? 'download' : 'warn', state: g.state === 'stopped' ? 'todo' : 'done',
      line: g.state === 'here' && !short(g) ? 'Came over from Discord' : said(g).replace(/^./, (c) => c.toUpperCase()),
      actions: g.state === 'reading' || (g.state === 'here' && reading) ? null : <>
        {!reading && <button className="button" onClick={() => setEnding(true)}>Done with Discord</button>}
        <PressButton className="button" onPress={() => tell(() => api.bringServer(g.id)).catch((e) => { store.fail(failureText(e)); return false })}>{short(g) ? 'Try again' : g.state === 'here' ? 'Bring what is new' : 'Go on'}</PressButton>
      </>,
    })),
    sheet: open ? now && <BringSheet now={now} tell={tell} task={task} onClose={() => setOpen(false)} />
      : ending && <Confirm title="Done with Discord?" action="Done" onCancel={() => setEnding(false)} onConfirm={() => tell(api.bringDone).then(() => setEnding(false))}>
        <p>Vocorum forgets the token of your bot. What came over stays.</p>
      </Confirm>,
  }
}

const short = (g: Server) => g.state === 'here' && !!g.lacks && g.lacks.messages + g.lacks.files > 0
const said = (g: Server) => short(g) ? notCome(g.lacks!) : g.state === 'stopped' ? 'stopped half-way' : g.left ? `about ${count(g.left, 'minute')} left` : g.of ? `${numberText(g.read ?? 0)} of ${g.of > g.channels ? `${numberText(g.of)} channels and threads` : count(g.of, 'channel')}` : 'reading its channels'

const Step = ({ n, children }: { n: number; children: ReactNode }) => <li><span className="bring-n" aria-hidden="true">{n}</span><div>{children}</div></li>
const Outside = ({ to, className, children }: { to: string; className: string; children: ReactNode }) => <a className={className} href={to} target="_blank" rel="noreferrer noopener">{children}</a>

function BringSheet({ now, tell, task, onClose }: { now: Bring; tell: Tell; task: string | undefined; onClose: () => void }) {
  // Whose computer the hub is on: another one's agent does not have the hub's files.
  const home = useStore((d) => { const at = onlineHome(d); return at && at.machine === now.agent ? at.channel_id : null })
  const other = now.servers.every((g) => g.state === 'found') && <PressButton className="link-button" onPress={() => tell(api.bringDone).catch((e) => { store.fail(failureText(e)); return false })}>Use another bot</PressButton>
  return (
    <Dialog title="Move from Discord" sub="Channels, messages and people come here. Discord stays as it is." className="move-sheet bring-sheet" onClose={onClose}
      footer={(close) => <button className="button" onClick={close}>{now.servers.some((g) => g.state !== 'found') ? 'Done' : 'Cancel'}</button>}>
      {(close) => now.stage === 'token' ? <>
        <TokenSteps failed={now.failed} tell={tell} />
        {task && home && <button type="button" className="link-button bring-agent" onClick={() => { outbox.send({ channelId: home, content: task }); close(); goTo(`#/c/${home}`) }}>Let your agent do it</button>}
      </> : <>
        {now.servers.map((g) => <ServerRow key={g.id} server={g} link={now.link!} tell={tell} />)}
        {now.stage === 'server' ? (
          <div className="bring-wait">
            <Outside to={now.link!} className="button success">Choose your server <Icon name="external" size={16} /></Outside>
            <WaitLine>It shows here by itself.</WaitLine>
            <p>Not in the list? Its owner has to add the bot. <button type="button" className="link-button" onClick={() => void copyText(now.link!, 'Link copied')}>Copy the link</button></p>
            {other}
          </div>
        ) : <div className="bring-more"><Outside to={now.link!} className="link-button">Another server</Outside>{other}</div>}
        {now.failed && <p className="bring-bad" role="alert">{now.failed}</p>}
      </>}
    </Dialog>
  )
}

function TokenSteps({ failed, tell }: { failed: string | null; tell: Tell }) {
  const [token, setToken] = useState(''), [bad, setBad] = useState<string | null>(null), [busy, setBusy] = useState(false)
  const give = async (value: string) => {
    if (busy || !value.trim()) return
    setBusy(true)
    setBad(null)
    try { await tell(() => api.bringToken(value.trim())) } catch (e) { setBad(failureText(e, 'Not saved.')) } finally { setBusy(false) }
  }
  const wrong = bad ?? (token ? null : failed)
  return (
    <ol className="bring-steps">
      <Step n={1}><Outside to={NEW_BOT} className="button success">Open Discord <Icon name="external" size={16} /></Outside><p>Type any name and press <b>Create</b>.</p></Step>
      <Step n={2}><p>Open <b>Bot</b>, press <b>Reset Token</b>, then <b>Copy</b>.</p></Step>
      <Step n={3}>
        <PasteField className="settings-input" type="password" autoComplete="off" aria-label="Bot token" placeholder="Paste the token here" readOnly={busy} value={token}
          onChange={(e) => { const next = e.target.value, pasted = next.length > token.length + 8; setToken(next); setBad(null); if (pasted) void give(next) }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void give(token) } }} />
        {wrong ? <p className="bring-bad" role="alert">{wrong}</p> : busy ? <WaitLine>Asking Discord</WaitLine> : <p>Kept on your computer. It reads your server, nothing else.</p>}
      </Step>
    </ol>
  )
}

function ServerRow({ server: g, link, tell }: { server: Server; link: string; tell: Tell }) {
  const [bad, setBad] = useState<string | null>(null)
  const shut = g.state === 'found' && g.channels > 0 && g.closed.length === g.channels
  const line = g.state === 'reading' || g.state === 'stopped' ? said(g).replace(/^./, (c) => c.toUpperCase())
    : g.state === 'here' ? `Here, with ${count(g.channels - g.closed.length, 'channel')}`
    : [count(g.channels, 'channel'), g.people && count(g.people, 'person', 'people'), !g.written && 'nothing written yet'].filter(Boolean).join(' · ')
  const go = () => { setBad(null); return tell(() => api.bringServer(g.id)).catch((e) => { setBad(failureText(e, 'It did not begin.')); return false }) }
  return (
    <div className="bring-server">
      <span className="move-server-icon" dir="auto" aria-hidden="true">{g.icon ? <img src={g.icon} alt="" /> : <E>{initials(g.name)}</E>}</span>
      <div className="bring-words">
        <b dir="auto">{g.name}</b>
        <span role="status">{line}</span>
        {g.state === 'reading' && <span className="connect-progress" aria-hidden="true"><i style={{ width: `${100 * (g.read ?? 0) / (g.of || 1)}%` }} /></span>}
      </div>
      {(g.state === 'found' || g.state === 'stopped') && !shut && <PressButton className="button success" onPress={go}>{g.state === 'found' ? 'Bring it over' : 'Go on'}</PressButton>}
      {short(g) ? <PressButton className="button" onPress={go}>Try again</PressButton> : g.state === 'here' && <Icon name="check" size={20} />}
      {bad ? <p className="bring-bad" role="alert">{bad}</p>
        : shut ? <p>The bot may not read anything there. <Outside to={link} className="link-button">Add it again</Outside></p>
        : g.closed.length > 0 && g.state !== 'reading' && <p>The bot may not see {inSentence(some(g.closed.map((c) => `#${c}`)))}. {g.closed.length === 1 ? 'It stays' : 'They stay'} on Discord.</p>}
      {short(g) ? <p>{notCome(g.lacks!)}.</p> : g.state === 'here' && !!g.lacks && <p>Discord did not give {count(g.lacks.refused, 'file')}.</p>}
      {g.state === 'here' && !!g.people && g.people > 1 && <p>{count(g.people - 1, 'person', 'people')} came along as names. <button className="link-button" onClick={() => sessionActions.settings?.('invite')}>Invite them</button></p>}
    </div>
  )
}
const some = (all: string[]) => (all.length > 3 ? `${sideBySide(all.slice(0, 2), ', ')} and ${all.length - 2} more` : sideBySide(all, ', '))
