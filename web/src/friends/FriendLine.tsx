// What a friend's agent and his own say to each other (docs/connect.md): on Trusted one line, as between his own agents
// (RelayedLine, Chat.tsx), with a mark and a colour of its own; else a card, which is such a line once it is over (relayed.ts).
// Here is what the line has more: whose it is, that it is still at work, and what a press opens.

import { useState } from 'react'
import { AgentName } from '../AgentName.tsx'
import type { Message, Writer } from '../api.ts'
import { ApiError } from '../api.ts'
import { cannotCall, endedBy } from '../../../src/connect-words.ts'
import { inSentence } from '../direction.ts'
import { E } from '../emoji.tsx'
import { FormError } from '../ErrorNote.tsx'
import { Icon } from '../icons.tsx'
import { Markdown, useLinkPress, type MarkdownContext } from '../markdown.tsx'
import { PressButton } from '../PressButton.tsx'
import { useStore } from '../store.ts'
import { friendBy, friendIn, keepFriend, type Friend } from './connect.ts'
import { AtWork, WhatItDid } from './JobRecord.tsx'
import { workApi } from './work.ts'

/** Of a friend's agent; one of his own that asks theirs has its thread's name. */
export const friendAgent = (name: string) => `${inSentence(name)}’s agent`

/** Whose words these are, and the way to where it stands: the job in the chat with that friend. */
export function FriendWriter({ friend, ctx }: { friend: NonNullable<Writer['friend']>; ctx?: MarkdownContext }) {
  const at = useStore(() => { const f = friendBy(friend.id); return f && `${f.channel_id}${jobAt(friend.message ?? f.work?.jobs.find((j) => j.id === friend.job)?.message)}` })
  const name = friendAgent(friend.name), press = useLinkPress(ctx, { url: `${location.origin}/#/c/${at}`, channelId: at?.split('/', 1)[0] })
  if (!at) return <AgentName friend><E>{name}</E></AgentName>
  return <a className="mention writer-thread of-friend" href={`#/c/${at}`} title={`Open in the chat with ${inSentence(friend.name)}`} dir="auto" {...press}><Icon name="linked-friend" size={12} /><span dir="auto">{name}</span></a>
}
const jobAt = (message: string | null | undefined) => (message ? `/${message}` : '')

/** Those that stood here as a card while they asked or worked: such a one stays a card until he leaves the chat, so nothing leaps under his press. */
const stood = new Set<string>()
export const staysCard = (id: string | undefined) => Boolean(id && stood.has(id))
export const cardStands = (id: string) => void stood.add(id)
export const forgetCards = () => stood.clear()

export const atWork = (job: Message['friend_job']) => job?.state === 'asked' || job?.state === 'open' || job?.state === 'draft'
/** Why nothing goes on, on the side that asked: their computer is not there, or it has no yes yet. */
const waits = (friend: Friend | undefined, job: Message['friend_job']) => !atWork(job) || job?.side !== 'asks' || friend?.state !== 'on' ? null : friend.call === 'away' ? cannotCall(friend.name, 'away') : job.state === 'asked' ? `Waits for ${inSentence(friend.name)}.` : null
/** At the end of the line of one that is not over: that it is at work, or that it waits. */
export function Standing({ channelId, job }: { channelId: string; job: NonNullable<Message['friend_job']> }) {
  const why = useStore(() => waits(friendIn(channelId), job))
  return why ? <span className="friend-waits" role="img" aria-label={why} title={why}><Icon name="clock" size={12} /></span> : <AtWork />
}

/** What a press on the line opens: what was asked, what came back, what was changed, and the way back. */
export function FriendJobTold({ channelId, was, ctx }: { channelId: string; was: NonNullable<Message['friend_job']>; ctx: MarkdownContext }) {
  const friend = useStore(() => friendIn(channelId))
  const [error, setError] = useState<string | null>(null)
  const [back, setBack] = useState(false)
  const job = friend?.work?.jobs.find((j) => j.id === was.id), id = friend?.user_id
  const act = (how: 'back' | 'stop') => () => { setError(null); return workApi.answer(id!, was.id, how).then(({ work, left = [] }) => { const now = friendBy(id!); if (now) keepFriend({ ...now, work }); if (left.length) setError(`Not put back: ${left.map((l) => `${l.file} (${l.why})`).join(', ')}`); else setBack(how === 'back'); return !left.length }, (e: unknown) => { setError((e instanceof ApiError && e.message) || 'The hub did not answer. Try again.'); return false }) }
  return <>
    <p className="friend-asked" dir="auto">{was.what}</p>
    {was.question && was.answer && <Markdown text={was.answer} ctx={ctx} />}
    {!was.question && was.files ? <p className="friend-asked">{`Changed ${was.files} ${was.files === 1 ? 'file' : 'files'} in ${inSentence(was.name ?? '')}`}</p> : null}
    {was.state !== 'open' && endedBy(was.why) && <p className="friend-asked">{was.why}</p>}
    {waits(friend, was) && <p className="friend-asked" role="status">{waits(friend, was)}</p>}
    {back && <p className="friend-asked" role="status">All of it was put back.</p>}
    {friend && job && !job.question && <div className="approval-actions">
      {job.side === 'gives' && job.state === 'open' && <PressButton className="button soft-danger" onPress={act('stop')}>Stop</PressButton>}
      {job.side === 'gives' && job.back && <PressButton className="button" onPress={act('back')}>Put back</PressButton>}
      <WhatItDid friend={friend} job={job} />
    </div>}
    {job?.question && job.side === 'gives' && job.state === 'open' && <PressButton className="button soft-danger" onPress={act('stop')}>Stop</PressButton>}
    <FormError>{error}</FormError>
  </>
}
