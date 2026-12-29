// A friend's agents (docs/connect.md): what they may do here and in which folders, set on the friend's profile, and the card
// of one job in the chat: a question, then Stop while it works, then what was changed and Take. Over and done, it is one line
// (FriendLine.tsx).

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { api, ApiError, type MachineSummary, type Message } from '../api.ts'
import { endedBy } from '../../../src/connect-words.ts'
import { inSentence } from '../direction.ts'
import { DestinationPicker } from '../DestinationPicker.tsx'
import { Confirm } from '../Confirm.tsx'
import { Dialog } from '../Dialog.tsx'
import { FormError } from '../ErrorNote.tsx'
import { bringIntoView } from '../follow.ts'
import { highlight } from '../highlight.tsx'
import { hubNow } from '../hub-clock.ts'
import { Icon } from '../icons.tsx'
import { bytes } from '../Media.tsx'
import { useRan } from '../message-age.ts'
import { Check } from '../Check.tsx'
import { PressButton } from '../PressButton.tsx'
import { relayed } from '../relayed.ts'
import { Radios } from '../SettingsKit.tsx'
import { store, useStore } from '../store.ts'
import { clock, machineLabel } from '../text.ts'
import { WaitLine } from '../WaitRing.tsx'
import { PageWaits } from '../LoadingRows.tsx'
import { Outlines } from '../Outlines.tsx'
import { friendBy, friendIn, keepFriend, openAgents, type Friend } from './connect.ts'
import { cardStands } from './FriendLine.tsx'
import { Record, WhatItDid } from './JobRecord.tsx'
import { lineDiff } from './line-diff.ts'
import { workApi, type Change, type Folder, type FriendJob, type Left, type Level, type SharedChat, type Work } from './work.ts'

const why = (e: unknown) => (e instanceof ApiError && e.message) || 'The hub did not answer. Try again.'
/** What the hub answers with is how it stands now. */
const keep = (id: string, { work }: { work: Work }) => { const now = friendBy(id); if (now) keepFriend({ ...now, work }) }
const isChat = (s: Folder | SharedChat): s is SharedChat => 'chat' in s
const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`

const LEVELS: Array<{ id: Level; label: string; note: string }> = [
  { id: 'off', label: 'Off', note: 'No agent works on the other’s computer.' },
  { id: 'normal', label: 'Normal', note: 'For colleagues or somebody you hire. You are asked before each job and each answer.' },
  { id: 'trusted', label: 'Trusted', note: 'For a close friend. Jobs, answers and ordinary changes go without you.' },
]

/** On a friend's profile, while the two are connected and the hub offers it. The profile goes before the page comes (Connect.tsx, ConnectHost). */
export function AgentsButton({ friendId, wide, finish }: { friendId: string; wide: boolean; finish: (run: () => void) => void }) {
  const friend = useStore(() => friendBy(friendId))
  if (friend?.state !== 'on' || !friend.work) return null
  return <button type="button" className={`button${wide ? ' wide' : ''}`} aria-haspopup="dialog" onClick={() => finish(() => openAgents(friendId))}><Icon name="robot" size={16} />Agents: {LEVELS.find((l) => l.id === friend.work!.level)!.label}</button>
}

export function FriendAgents({ friendId, onClose }: { friendId: string; onClose: () => void }) {
  const friend = useStore(() => friendBy(friendId))
  const [page, setPage] = useState<'main' | 'add' | 'chat' | 'record' | Folder>('main')
  const [error, setError] = useState<string | null>(null)
  /** Their agent is at work in it: that is asked first, as nothing brings it back. */
  const [ending, setEnding] = useState<Folder | SharedChat | null>(null)
  const work = friend?.work
  if (!friend || !work) return null
  const run = (act: () => Promise<{ work: Work }>) => { setError(null); return act().then((now) => { keep(friendId, now); return true }, (e: unknown) => { setError(why(e)); return false }) }
  const remove = (f: Folder | SharedChat) => {
    setError(null)
    return workApi.unshare(friendId, f.id, false).then((now) => {
      keep(friendId, now)
      const what = isChat(f) ? 'chat' : 'folder'
      store.offerBack(isChat(f) ? 'Chat removed' : 'Folder removed', () => workApi.shareAgain(friendId, f.id).then((now) => keep(friendId, now)), `The ${what} is not back.`)
      return true
    }, (e: unknown) => {
      if (e instanceof ApiError && e.status === 409) setEnding(f); else setError(why(e))
      return false
    })
  }
  if (page === 'record') return <Record friend={friend} onClose={() => setPage('main')} />
  if (page === 'add') return <AddFolder friend={friend} onAdded={(f) => setPage(f ?? 'main')} onClose={() => setPage('main')} />
  if (page === 'chat') return <AddChat friend={friend} onClose={() => setPage('main')} />
  if (typeof page === 'object') return <Hidden friend={friend} folder={page} onClose={() => setPage('main')} />
  return (
    <Dialog title={`${inSentence(friend.name)}’s agents`} className="friend-agents" onClose={onClose}>
      <p>They work in a closed room: one folder or chat, and nothing else of your computer.</p>
      <Radios name="friend-level" label="What they may do" value={work.level} options={LEVELS} sure onChange={(level) => run(() => workApi.level(friendId, level))} />
      {work.level !== 'off' && <>
        <h3>Folders and chats</h3>
        {work.folders.map((f) => (
          <div key={f.id} className="friend-folder">
            <div><b dir="auto">{f.name}</b><small>{isChat(f) ? 'Chat, to read' : `${f.machine ? `${machineLabel(f.machine)} · ` : ''}${f.folder}`}</small></div>
            {!isChat(f) && <button type="button" className="button" aria-label={`Hidden files of ${f.name}`} onClick={() => setPage(f)}>Hidden</button>}
            <PressButton className="button" aria-label={`Remove ${f.name}`} onPress={() => remove(f)}>Remove</PressButton>
          </div>
        ))}
        {work.folders.length === 0 && <p>None yet. Without one they can do nothing here.</p>}
        <div className="friend-adds">
          <button type="button" className="button" onClick={() => setPage('add')}><Icon name="plus" size={16} />Add a folder</button>
          <button type="button" className="button" onClick={() => setPage('chat')}><Icon name="plus" size={16} />Add a chat</button>
        </div>
      </>}
      <button type="button" className="button" onClick={() => setPage('record')}>What was done</button>
      {ending && <Confirm title={`Remove “${inSentence(ending.name)}”?`} line={`What ${inSentence(friend.name)}’s agent does or asks there ends at once.`} action="Remove" icon="trash" danger onClose={() => setEnding(null)} onConfirm={() => run(() => workApi.unshare(friendId, ending.id, true))} />}
      <FormError>{error}</FormError>
    </Dialog>
  )
}

/** His projects on each computer that can make a room. */
const roomy = (m: MachineSummary) => m.features?.includes('friend-rooms') && m.features.includes('projects')
function AddFolder({ friend, onAdded, onClose }: { friend: Friend; onAdded: (look: Folder | null) => void; onClose: () => void }) {
  const machines = useStore((d) => d.machines).filter(roomy)
  const [error, setError] = useState<string | null>(null)
  // His Kimaki says ~ for his home, the hub the whole path.
  const shared = (machine: string, folder: string) => friend.work?.folders.some((f) => !isChat(f) && f.machine?.toLowerCase() === machine.toLowerCase() && (folder.startsWith('~/') ? f.folder.endsWith(folder.slice(1)) : f.folder === folder))
  const add = (machine: string, folder: string, name: string) => {
    setError(null)
    const had = new Set(friend.work?.folders.map((f) => f.id))
    return workApi.share(friend.user_id, { machine, folder, name }).then((now) => { keep(friend.user_id, now); onAdded(now.hidden.length + now.keys.length ? now.work.folders.find((f): f is Folder => !isChat(f) && !had.has(f.id)) ?? null : null); return true }, (e: unknown) => { setError(why(e)); return false })
  }
  return (
    <Dialog title="Add a folder" sub={`for ${inSentence(friend.name)}’s agents`} className="friend-agents" onClose={onClose}>
      {machines.length === 0 && <p>None of your computers that are on can make a closed room yet.</p>}
      {machines.map((m) => <Projects key={m.name} machine={m} titled={machines.length > 1} row={(p) => (
        <div key={p.channel_id} className="friend-folder">
          <div><b dir="auto">{p.name}</b><small>{p.directory}</small></div>
          {shared(m.name, p.directory) ? <span>Added</span> : <PressButton className="button" aria-label={`Add ${p.name}`} onPress={() => add(m.name, p.directory, p.name)}>Add</PressButton>}
        </div>
      )} />)}
      <FormError>{error}</FormError>
    </Dialog>
  )
}
/** One of his threads, found as Forward finds a place. */
function AddChat({ friend, onClose }: { friend: Friend; onClose: () => void }) {
  const [picked, setPicked] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const add = () => { setError(null); return workApi.shareChat(friend.user_id, picked!).then((now) => { keep(friend.user_id, now); onClose(); return true }, (e: unknown) => { setError(why(e)); return false }) }
  return (
    <Dialog title="Add a chat" sub={`for ${inSentence(friend.name)}’s agents`} className="friend-agents" onClose={onClose} footer={<PressButton className="button success" disabled={!picked} onPress={add}>Add</PressButton>}>
      <p>In each job they read its words as they are then. Keys are covered.</p>
      <DestinationPicker one label="Your chats" threadsBut={(friend.work?.folders ?? []).filter(isChat).map((c) => c.chat).join()} picked={picked ? [picked] : []} onPick={setPicked} onGone={() => setPicked(null)} />
      <FormError>{error}</FormError>
    </Dialog>
  )
}

/** What a room keeps from their agents in a folder: files that look like a secret, by name or by what is in them. */
function Hidden({ friend, folder, onClose }: { friend: Friend; folder: Folder; onClose: () => void }) {
  const now = friend.work?.folders.find((f) => f.id === folder.id), show = now && !isChat(now) ? now.show : folder.show
  const [found, setFound] = useState<{ hidden: string[]; keys: string[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const say = (next?: string[]) => { setError(null); return workApi.share(friend.user_id, { machine: folder.machine, folder: folder.folder, name: folder.name, ...(next && { show: next }) }).then((now) => { keep(friend.user_id, now); setFound(now); return true }, (e: unknown) => { setError(why(e)); return false }) }
  useEffect(() => { void say() }, [])
  const row = (file: string) => <Check key={file} label={file} checked={!show.includes(file)} onChange={() => void say(show.includes(file) ? show.filter((f) => f !== file) : [...show, file])} />
  const rows = (files: string[], label: string) => files.length > 0 && <div className="settings-radios" role="group" aria-label={label}>{files.map(row)}</div>
  return (
    <Dialog title={`Hidden in ${inSentence(folder.name)}`} className="friend-agents" onClose={onClose}>
      {!found && !error && <PageWaits label="Looking for secrets" />}
      {found && (show.length + found.hidden.length + found.keys.length ? <p>They look like secrets. Those with a tick are empty for <bdi>{friend.name}</bdi>’s agents.</p> : <p>Nothing in it looks like a secret.</p>)}
      {found && rows([...new Set([...show, ...found.hidden])].filter((f) => !found.keys.includes(f)), 'By name')}
      {found && found.keys.length > 0 && <><h3>With a key in the text</h3>{rows(found.keys, 'With a key in the text')}</>}
      <FormError>{error}</FormError>
    </Dialog>
  )
}

type Project = { channel_id: string; name: string; directory: string }
function Projects({ machine, titled, row }: { machine: MachineSummary; titled: boolean; row: (p: Project) => ReactNode }) {
  const [list, setList] = useState<Project[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    api.machineProjects({ machine: machine.name, registration: machine.registration_id }).then((r) => { if (live) setList(r.projects) }, () => { if (live) setFailed(true) })
    return () => { live = false }
  }, [machine.name, machine.registration_id])
  return <>
    {titled && <h3>{machineLabel(machine.name)}</h3>}
    {failed ? <p>{machineLabel(machine.name)} did not answer.</p> : !list ? <Outlines of="folder" label="Looking for your projects" /> : list.length ? list.map(row) : <p>No projects on it.</p>}
  </>
}

const minutes = (from: number, to: number) => { const n = Math.round((to - from) / 60_000); return n < 1 ? 'under a minute' : n === 1 ? '1 minute' : `${n} minutes` }
const commands = (n: number) => `${n} ${n === 1 ? 'command' : 'commands'}`

/** One job in the chat. `was`: what the message itself says of it, for one the hub no longer keeps. */
export function FriendJobCard({ channelId, was }: { channelId: string; was: Pick<FriendJob, 'id'> & Partial<FriendJob> }) {
  const friend = useStore(() => friendIn(channelId))
  const job = friend?.work?.jobs.find((j) => j.id === was.id), folder = friend?.work?.folders.find((f): f is Folder => !isChat(f) && f.name === (job ?? was).name)
  const live = !relayed({ friend_job: was } as Message)
  useEffect(() => { if (live) cardStands(was.id) }, [live, was.id])
  if (was.question) return <Question friend={friend} job={job ?? { ...was, state: was.state === 'ended' ? 'ended' : 'refused', why: was.why ?? 'It is over' }} />
  if (!friend || !job) return <div className="approval"><div className="approval-head"><Icon name="terminal" size={16} /><b dir="auto">{was.what ?? 'A job of their agent'}</b></div><p className="approval-note">{was.why ?? 'It is over.'}</p></div>
  return job.state === 'ended' ? <Ended key={job.id} friend={friend} job={job} /> : <Live friend={friend} job={job} folder={folder} />
}

/** What it wants, does or did, and where: the first line of a job's card. */
const jobTitle = (job: FriendJob) => `${job.state === 'asked' ? (job.chat ? 'Wants to read' : 'Wants to work in') : job.state === 'open' ? (job.chat ? 'Reads' : 'Works in') : job.state === 'refused' ? (job.chat ? 'Wanted to read' : 'Wanted to work in') : job.chat ? 'Read' : 'Worked in'} “${inSentence(job.name)}”`

function Live({ friend, job, folder }: { friend: Friend; job: FriendJob; folder: Folder | undefined }) {
  const ran = useRan(job.opened ?? undefined).text
  const [error, setError] = useState<string | null>(null)
  const answer = (how: 'yes' | 'no' | 'stop') => () => { setError(null); return workApi.answer(friend.user_id, job.id, how).then((r) => { keep(friend.user_id, r); return true }, (e: unknown) => { setError(why(e)); return false }) }
  return (
    <div className={`approval${job.state === 'asked' ? ' open' : ''}`} data-edge={job.state === 'asked' ? 'waiting' : undefined}>
      <div className="approval-head"><Icon name="terminal" size={16} /><b>{jobTitle(job)}</b></div>
      <p className="friend-words" dir="auto">{job.what}</p>
      {job.state === 'asked' && <p className="approval-note">{job.chat ? 'An hour at most' : `${folder?.machine ? `On ${machineLabel(folder.machine)}` : 'On your computer'}, an hour at most`}</p>}
      {job.state === 'open' && <p className="approval-note num">{[ran, commands(job.commands), `until ${clock(job.ends ?? hubNow())} at the latest`].filter(Boolean).join(', ')}</p>}
      {job.state === 'refused' && <div className="approval-outcome"><Icon name="close" size={14} />{job.why ?? 'It is over'}</div>}
      {job.state === 'asked' && <div className="approval-actions">
        <PressButton className="button success" onPress={answer('yes')}>Yes, this once</PressButton>
        <PressButton className="button" onPress={answer('no')}>No</PressButton>
      </div>}
      {job.state === 'open' && <div className="approval-actions">
        <PressButton className="button soft-danger" onPress={answer('stop')}>Stop</PressButton>
        <WhatItDid friend={friend} job={job} />
      </div>}
      <FormError>{error}</FormError>
    </div>
  )
}

/** What he has begun to write to a question, by its id: kept while the chat is out of sight, in this window alone. */
const written = new Map<string, string>()
/** A question of their agent's. Nothing is done and nothing taken: words go back, once he sends them. */
function Question({ friend, job }: { friend: Friend | undefined; job: Partial<FriendJob> & Pick<FriendJob, 'id'> }) {
  const [text, setText] = useState<string | null>(() => written.get(job.id) ?? null)
  const [error, setError] = useState<string | null>(null)
  const card = useRef<HTMLDivElement>(null), pressed = useRef(false)
  const live = Boolean(friend) && (job.state === 'asked' || job.state === 'draft'), draft = live ? text ?? (job.state === 'draft' ? job.answer ?? '' : null) : null
  const who = friend?.name ?? 'Your friend', about = job.name ? ` about “${inSentence(job.name)}”` : ''
  const write = (next: string | null) => { if (next === null) written.delete(job.id); else written.set(job.id, next); setText(next) }
  const act = (go: () => Promise<{ work: Work }>) => () => { setError(null); return go().then((r) => { keep(friend!.user_id, r); write(null); return true }, (e: unknown) => { setError(why(e)); return false }) }
  // His own answer: the box takes the keys, and it and its Send stand whole over the message box.
  const own = text !== null
  useLayoutEffect(() => {
    if (!own || !pressed.current) return
    pressed.current = false
    card.current!.querySelector('textarea')!.focus({ preventScroll: true })
    bringIntoView(card.current!)
  }, [own])
  return (
    <div ref={card} className={`approval friend-question${live ? ' open' : ''}`} data-edge={live ? 'waiting' : undefined}>
      <div className="approval-head"><Icon name="chat" size={16} /><b>{job.state === 'ended' || job.state === 'refused' ? 'Asked' : 'Asks'}{about}</b></div>
      <p className="friend-words" dir="auto">{job.what}</p>
      {job.state === 'asked' && draft === null && friend?.work?.answers && <p className="approval-note">Your agent would see only “<bdi>{job.name}</bdi>”.</p>}
      {job.state === 'open' && <><p className="approval-note" role="status"><WaitLine>Your agent is looking, for five minutes at most</WaitLine></p><p className="approval-note">It sees only “<bdi>{job.name}</bdi>”.</p></>}
      {job.held && job.state === 'asked' && live && <p className="approval-note">{job.held}</p>}
      {draft !== null && <>
        <textarea className="settings-input" aria-label={`Your answer to ${who}’s agent`} dir="auto" rows={4} maxLength={2000} value={draft} onChange={(e) => write(e.target.value)} />
        {job.state === 'draft' && <p className="approval-note">{job.answer ? `Your agent wrote this. ${inSentence(who)} has not seen it yet.` : `Your agent has no answer${job.why ? `: ${job.why}` : ''}.`}</p>}
      </>}
      {job.state === 'ended' && job.answer && <><p className="approval-note">Answered</p><p className="friend-words" dir="auto">{job.answer}</p></>}
      {(job.state === 'refused' || (job.state === 'ended' && !job.answer)) && <div className="approval-outcome"><Icon name="close" size={14} />{job.why ?? 'It is over'}</div>}
      {live && <div className="approval-actions">
        {draft !== null
          ? <PressButton key="send" className="button success" disabled={!draft.trim()} onPress={act(() => workApi.reply(friend!.user_id, job.id, draft))}>{`Send to ${inSentence(who)}`}</PressButton>
          : <>
            {friend!.work?.answers && <PressButton key="agent" className="button success" onPress={act(() => workApi.answer(friend!.user_id, job.id, 'yes'))}>Let my agent answer</PressButton>}
            <button type="button" className="button" onClick={() => { pressed.current = true; write(written.get(job.id) ?? '') }}>Answer</button>
          </>}
        {own && job.state === 'asked'
          ? <button type="button" className="button" onClick={() => setText(null)}>Back</button>
          : <PressButton key="no" className="button" onPress={act(() => workApi.answer(friend!.user_id, job.id, 'no'))}>No</PressButton>}
      </div>}
      {friend && job.state === 'open' && <div className="approval-actions"><PressButton className="button soft-danger" onPress={act(() => workApi.answer(friend.user_id, job.id, 'stop'))}>Stop</PressButton></div>}
      <FormError>{error}</FormError>
    </div>
  )
}

const HOW = { new: 'New', changed: 'Changed', gone: 'Deleted' }
const lines = (c: Change) => [c.added && `+${c.added}`, c.removed && `-${c.removed}`].filter(Boolean).join(' ')
const notDone = (what: string, left: Left[]) => (left.length ? `${what}: ${left.map((l) => `${l.file} (${l.why})`).join(', ')}` : null)
function Ended({ friend, job }: { friend: Friend; job: FriendJob }) {
  const [changes, setChanges] = useState<Change[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [looks, setLooks] = useState(false)
  const open = !job.taken, id = friend.user_id
  const refuse = (e: unknown) => { setError(why(e)); return false }
  const read = () => workApi.changes(id, job.id).then((c) => { setChanges(c); return true }, refuse)
  useEffect(() => { if (open) void read() }, [open, job.id])
  const some = changes?.filter((c) => !c.hidden) ?? [], plain = some.filter((c) => !c.care && !c.yours), rest = (changes?.length ?? 0) - plain.length
  const done = async (act: Promise<{ work: Work; left?: Left[] }>, what: string) => {
    setError(null)
    try {
      const now = await act, not = notDone(what, now.left ?? [])
      keep(id, now)
      setError(not)
      if (now.work.jobs.some((j) => j.id === job.id && !j.taken)) await read()
      return !not
    } catch (e) { return refuse(e) }
  }
  const take = (which: Change[]) => done(workApi.take(id, job.id, which.map((c) => c.file), which.length === some.length, which.filter((c) => c.yours).map((c) => c.file)), 'Not taken')
  const long = minutes(job.opened ?? job.asked, job.ended ?? job.asked)
  const left = open && changes ? changes.length : 0
  const stand = !open ? (job.back ? 'What you took is in your folder.' : 'The room is closed and empty.') : job.back ? `Part of it is in your folder, ${files(left)} left.` : !changes ? '' : left ? `Changed ${files(left)}. Your folder is as it was.` : 'Nothing was changed.'
  // Something of it waits for his hand, as one that asks does: known before its files are read, so its edge comes with it.
  const waits = open && (job.held || !changes || changes.length > 0)
  return (
    <div className={`approval${waits ? ' open' : ''}`} data-edge={waits ? 'waiting' : undefined}>
      <div className="approval-head"><Icon name="terminal" size={16} /><b>{jobTitle(job)}</b></div>
      <p className="friend-words" dir="auto">{job.what}</p>
      <p className="approval-note">{`${endedBy(job.why) ? `${job.why}. ` : ''}${long[0]!.toUpperCase()}${long.slice(1)}, ${commands(job.commands)}.`}</p>
      {(job.held || stand) && <p className="approval-note">{job.held ?? stand}</p>}
      {open && changes && changes.length > 0 && <ul className="approval-code friend-files">
        {changes.slice(0, 6).map((c) => <li key={c.file}><span>{c.file}</span><i>{c.how !== 'changed' && `${HOW[c.how]} `}{c.added ? <b className="diff-add">+{c.added}</b> : null}{c.removed ? <b className="diff-del">-{c.removed}</b> : null}</i></li>)}
        {changes.length > 6 && <li><span>and {changes.length - 6} more</span></li>}
      </ul>}
      <div className="approval-actions">
        {open && plain.length > 0 && <PressButton className="button success" onPress={() => take(plain)}>{rest ? `Take ${files(plain.length)}` : 'Take'}</PressButton>}
        {open && changes && changes.length > 0 && <button type="button" className="button" onClick={() => setLooks(true)}>Look</button>}
        {job.back && <PressButton className="button" onPress={() => done(workApi.answer(id, job.id, 'back'), 'Not put back')}>Put back</PressButton>}
        <WhatItDid friend={friend} job={job} />
      </div>
      {looks && changes && <Look friendId={id} jobId={job.id} changes={changes} onTake={take} onLeave={() => done(workApi.answer(id, job.id, 'leave'), '')} onClose={() => setLooks(false)} />}
      <FormError>{error}</FormError>
    </div>
  )
}

/** Every file of a job, to read, and to take or not. What starts something, tells an agent what to do, or was changed by him as well is never ticked for him. */
function Look({ friendId, jobId, changes, onTake, onLeave, onClose }: { friendId: string; jobId: string; changes: Change[]; onTake: (which: Change[]) => Promise<boolean>; onLeave: () => Promise<boolean>; onClose: () => void }) {
  const [on, setOn] = useState(() => new Set(changes.filter((c) => !c.care && !c.yours).map((c) => c.file)))
  const picked = changes.filter((c) => on.has(c.file))
  const row = (c: Change) => <ChangedFile key={c.file} friendId={friendId} jobId={jobId} change={c} on={on.has(c.file)} onTick={() => setOn((was) => { const next = new Set(was); if (!next.delete(c.file)) next.add(c.file); return next })} />
  const yours = changes.filter((c) => c.yours && !c.hidden), hidden = changes.filter((c) => c.hidden), care = changes.filter((c) => c.care && !c.yours && !c.hidden)
  const and = (act: () => Promise<boolean>, close: () => void) => () => act().then((ok) => { if (ok) close(); return ok })
  return (
    <Dialog title="What was changed" className="friend-agents friend-look" onClose={onClose} footer={(close) => <>
      <PressButton className="button" onPress={and(onLeave, close)}>Throw all away</PressButton>
      <PressButton className="button success" disabled={!picked.length} onPress={and(() => onTake(picked), close)}>{picked.length ? `Take ${files(picked.length)}` : 'Take'}</PressButton>
    </>}>
      {changes.filter((c) => !c.care && !c.yours).map(row)}
      {care.length > 0 && <><h3>Look at these first</h3><p>They start something by themselves, or tell an agent what to do.</p>{care.map(row)}</>}
      {yours.length > 0 && <><h3>You changed it too</h3><p>If you take one, theirs stands in place of yours.</p>{yours.map(row)}</>}
      {hidden.length > 0 && <><h3>Hidden from them</h3><p>Yours hold a key, so theirs began empty. Yours stay as they are.</p>{hidden.map((c) => <div key={c.file} className="friend-change"><span>{c.file}</span></div>)}</>}
    </Dialog>
  )
}

function ChangedFile({ friendId, jobId, change: c, on, onTick }: { friendId: string; jobId: string; change: Change; on: boolean; onTick: () => void }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState<string | null>(null)
  const show = async () => {
    if (text === null) {
      try {
        const { before, after } = await workApi.file(friendId, jobId, c.file)
        setText(before === null && after === null ? 'It is no text, too long, or hidden.' : lineDiff(before, after))
      } catch (e) { setText(why(e)) }
    }
    setOpen(!open)
    return null
  }
  return <>
    <div className="friend-change">
      <Check label={c.file} note={[HOW[c.how], lines(c) || (c.how !== 'gone' && bytes(c.size)), c.program && 'Program'].filter(Boolean).join(' · ')} checked={on} onChange={onTick} />
      <PressButton className="button" aria-expanded={open} aria-label={`${open ? 'Close' : 'Read'} ${c.file}`} onPress={show}>{open ? 'Close' : 'Read'}</PressButton>
    </div>
    {open && <pre className="friend-diff"><code>{highlight('diff', text ?? '')}</code></pre>}
  </>
}
