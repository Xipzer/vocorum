// Giving the hub's own computer an agent, from the app: the first step of a new hub, the Machines
// row of Setup and health, and the line under a first message nobody can answer yet. The hub does
// the work (src/connect-machine.ts) and says how far it is; only the owner, sitting at that
// computer, starts it, and he is asked first.

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { oldOpencodeWords } from '../../src/opencode-old.ts'
import { api, type LocalMachine } from './api.ts'
import { useGrows } from './card-grows.ts'
import { Confirm } from './Confirm.tsx'
import { PressButton } from './PressButton.tsx'
import { Empty } from './Empty.tsx'
import { endKept } from './follow.ts'
import type { IconName } from './icons.tsx'
import { goTo } from './layers.ts'
import { machineName, store, useStore } from './store.ts'

const WORKING = new Set(['install', 'setup', 'start'])
const LINE: Record<string, string> = {
  install: 'Downloading Kimaki, the program that runs your agent.',
  setup: 'Starting your agent.',
  start: 'Your agent is starting for the first time.',
}
const ANSWERED = 'Your message is answered once an agent is connected.'
const FAILED: Record<string, string> = {
  install: 'Kimaki could not be downloaded.',
  setup: 'Your agent could not be started.',
  start: 'Your agent did not finish its first start.',
}

/** `mends`: this computer's own agent needs it (a try goes on or stopped, or it does not run). `under`: the line under a message of Home #general the first agent will get; null while none is promised. */
export type Connecting = { /** The hub's own computer, once it has an agent. */ machine: string | null; /** Its agent does not run, and no try to start it has said more. */ rests: boolean; line: string; /** The line for a place that says itself that there is no agent. */ way: string; mends: boolean; under: string | null; general: string | null; /** The longest line under a message before anything is started. */ longest: string; bar: ReactNode; button: ReactNode; question: ReactNode }

// The hub says it (its computers.ts): nobody here takes "none is online" for it.
export const agentless = (d: typeof store.data) => d.state?.agent === undefined ? d.state?.hub_owner === true && d.state.machines.length === 0 : d.state.agent === 'none' || d.state.agent === 'setup'

/** To the hub's owner: it never had an agent, or the first one is not there yet. */
export const noAgentYet = (d: typeof store.data) => d.state?.hub_owner === true && agentless(d)

/** Why nobody answers is said under a first message in this channel: to the owner anywhere, to others in Home, where the agent will be. */
export const nobodyAnswers = (guildId?: string) => (d: typeof store.data) => agentless(d) && (d.state?.hub_owner === true || guildId === d.state?.input_guild_id)

/** The app can connect the hub's computer: its owner, on a hub that has it. */
export const connectOffered = (d: typeof store.data) => d.state?.hub_owner === true && d.state.features?.includes('machine-setup') === true

// What the hub said last, to this viewer: the line under a first message starts with what the welcome
// card above it was told already, and is read again.
type Heard = { local: LocalMachine; viewer: () => boolean } | null
let heard: Heard = null
// The card above and the line under a message stand on one page: what one of them hears, the other says too.
const hearing = new Set<(next: LocalMachine) => void>()
// And what came with the state last. A later state is without it when the hub was slow to look (it waits half
// a second), which takes nothing back while there is no agent.
let came: Heard = null

/** The computer whose agent is being set up for this channel: what it writes before the hub names it as the one there has its name already. */
export function useComing(channelId: string): string | null {
  const [said, setLocal] = useState(() => heard?.viewer() ? heard.local : null)
  const first = useStore((d) => d.state?.local_machine ?? null)
  useEffect(() => { hearing.add(setLocal); return () => { hearing.delete(setLocal) } }, [])
  const local = said ?? first
  return local?.general === channelId ? local.machine : null
}

/** Null: not offered (connectOffered). */
export function useConnectComputer(): Connecting | null {
  const offered = useStore(connectOffered)
  const online = useStore((d) => d.online)
  const [said, setLocal] = useState(() => heard?.viewer() ? heard.local : null)
  // Before it is asked, as it came with the state: the line stands in its place from the first frame.
  const first = useStore((d) => d.state?.local_machine ?? null)
  const agentless = useStore(noAgentYet)
  if (first && came?.local !== first) came = { local: first, viewer: store.viewerGuard() }
  const local = said ?? first ?? (agentless && came?.viewer() ? came.local : null)
  const hear = useCallback((next: LocalMachine, viewer: () => boolean) => {
    if (!viewer()) return
    heard = { local: next, viewer }
    for (const tell of hearing) tell(next)
  }, [])
  useEffect(() => { hearing.add(setLocal); return () => { hearing.delete(setLocal) } }, [])
  const [failed, setFailed] = useState(false)
  const [asking, setAsking] = useState(false)
  const working = local?.stage != null && WORKING.has(local.stage)
  const read = useCallback(() => {
    const viewer = store.viewerGuard()
    return api.localMachine().then((next) => hear(next, viewer), () => {})
  }, [hear])
  // Read again when this computer's agent, or the hub's first one, comes or goes.
  const change = useStore((d) => `${d.state?.agent} ${d.machines.find((m) => m.name === local?.machine)?.online}`)
  useEffect(() => { if (offered && online) void read() }, [offered, online, change, read])
  // What failed too: the hub may go on with it by itself (src/goes-on.ts), and somebody may press on another device.
  const every = working ? 2_000 : local?.stage === 'failed' ? 5_000 : null
  useEffect(() => {
    if (!every || !online) return
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void read() }, every)
    return () => clearInterval(timer)
  }, [every, online, read])
  if (!offered) return null
  // An older hub, or one that could not say it.
  if (!local) return { machine: null, rests: false, line: 'Checking the hub computer.', way: '', mends: false, under: null, general: null, longest: `${ANSWERED} Open Vocorum on your-computer to connect it.`, bar: null, button: null, question: null }
  const again = local.stage === 'failed'
  // It was connected before and is not running: the same press starts it.
  const stopped = !working && !again && local.state === 'away'
  // Set up by hand: the hub does not know how to start it.
  const theirs = local.byHand
  const tell = (request: () => Promise<LocalMachine>) => {
    const viewer = store.viewerGuard()
    setFailed(false)
    return request().then((next) => hear(next, viewer), () => { if (viewer()) setFailed(true); return false })
  }
  const cancel = () => {
    const viewer = store.viewerGuard()
    return api.cancelConnect().then((next) => hear(next, viewer), (error) => { store.failed(error); return false })
  }
  const mayPress = local.here || local.starts === true
  const named = machineName(local.machine ?? local.computer)
  const there = theirs ? ' Start Kimaki the way you set it up there.' : mayPress ? '' : ` Open Vocorum on ${named} to ${again ? 'try again' : `${stopped ? 'start' : 'connect'} it`}.`
  const line = failed && !working ? 'The hub could not start this. Try again.'
      : working && local.saved != null ? `Kimaki is downloaded. Saving it on this computer: ${Math.floor(100 * local.saved)}%.`
      : working && local.ran && local.stage !== 'install' ? 'Your agent is starting again.'
      : working ? `${LINE[local.stage!]!}${local.stage === 'install' ? ` ${local.gotMb ?? 0} of ${local.ofMb} MB.` : ''}`
      : local.short && !stopped && (!again || local.failed === 'install') ? `There is not enough space on ${named}: your agent needs ${local.short.needMb} MB, and ${local.short.freeMb} MB are free.`
      : again && local.waits === 'net' ? 'Waits for the internet, then goes on by itself.'
      : again && local.old ? oldOpencodeWords(local.old, named)
      : again ? `${FAILED[local.failed ?? 'setup']!}${there || (local.failed === 'install' ? ' Check the internet connection, then try again.' : '')}`
      : `${stopped ? `The agent on ${named} is not running.` : 'No agent is connected yet.'}${there}`
  return {
    machine: local.machine,
    rests: stopped && !failed && !there,
    mends: working || again || stopped,
    line,
    way: working || again || stopped || failed ? line : there.trim(),
    // The row above it says that there is none; here it is what becomes of the message.
    under: working ? `${line} Then it answers your message.` : again || failed || stopped ? null : ANSWERED + there,
    general: local.general,
    longest: ANSWERED + there,
    // The line above it says the same in words.
    bar: working && local.stage === 'install' && <span className="connect-progress" aria-hidden="true"><i style={{ width: `${100 * (local.saved ?? (local.gotMb ?? 0) / local.ofMb)}%` }} /></span>,
    // Only the download is taken back; what comes after it is quick, and is his to stop in Setup and health.
    button: local.here && (working ? local.stage === 'install' : again && local.waits) ? (
      <PressButton className="button" onPress={cancel}>Cancel</PressButton>
    ) : working || !mayPress || theirs ? null : (
      <button type="button" className="button success" onClick={() => setAsking(true)}>
        {again || failed ? 'Try again' : stopped ? 'Start it' : 'Connect this computer'}
      </button>
    ),
    question: asking && (
      <Confirm title={`${stopped ? 'Start' : 'Connect'} ${named}?`} action={stopped ? 'Start' : 'Connect'} onCancel={() => setAsking(false)} onConfirm={() => tell(api.connectComputer).finally(() => setAsking(false))}>
        <p>Your agent runs here, can use this computer's files and programs, and starts with it.</p>
        {local.needs && <p>It needs Kimaki, a free program: {local.needs.downloadMb} MB to download, {local.needs.diskMb} MB on disk.</p>}
      </Confirm>
    ),
  }
}

/** On the card of the hub's own computer while its agent does not run, which the card says above: the press that starts it, and how that goes. `children`: what stands there otherwise. */
export function StartsHere({ machine, children }: { machine: string; children: ReactNode }) {
  const connect = useConnectComputer()
  if (!connect?.mends || connect.machine?.toLowerCase() !== machine.toLowerCase()) return children
  return (
    <>
      <div className="db-starts"><span>{connect.rests ? 'Nothing is answered until it runs.' : connect.line}</span>{connect.button}</div>
      {connect.question}
    </>
  )
}

/** In place of what only an agent fills (Agents, Machines), on a hub that never had one: the way to get one. */
export function NoAgents({ icon, title = 'No agents yet', children }: { icon: IconName; title?: string; children?: ReactNode }) {
  const connect = useConnectComputer()
  const owner = useStore((d) => d.state?.hub_owner === true)
  return (
    <>
      <Empty icon={icon} title={title} action={connect?.button}>{connect?.way || (!owner && 'The owner of this hub can connect one.')}{children}</Empty>
      {connect?.question}
    </>
  )
}

/** In a server without an agent: where his answers. */
export const AnswersAtHome = ({ home }: { home: string }) => <>No agent is in this server. Yours answers in <button className="link-button" onClick={() => goTo(`#/c/${home}`)}>Home</button>.</>

/** Under a first message on a hub with no agent: why nothing answers, and the way on. */
export function NobodyAnswers({ channel, message }: { channel: string; /** Null while it is on its way to the hub. */ message: string | null }) {
  const connect = useConnectComputer()
  const grows = useGrows<HTMLDivElement>(endKept)
  // An answer is promised only once the hub has noted the message for the first agent: it takes none
  // of another channel, and none of long ago.
  const [promised, setPromised] = useState<string | null>(null)
  const ask = message !== null && connect?.under != null && connect.general === channel && promised !== message ? message : null
  useEffect(() => {
    if (!ask) return
    let current = true
    api.promiseAnswer(ask).then((r) => { if (current && r.promised) setPromised(ask) }, () => {})
    return () => { current = false }
  }, [ask])
  const told = useStore((d) => d.state?.hub_owner !== true)
  if (told) return <div className="nobody-answers" role="status">No agent is connected yet. The owner can connect one.</div>
  if (!connect) return null
  return (
    <div ref={grows} className="nobody-answers" role="status">
      {/* It has the place of its longest line from the start, however many rows that takes here, so
          the chat above does not move when the hub answers. */}
      <span className="nobody-says" data-longest={connect.longest}>
        <span>{promised !== null && promised === message && connect.under ? connect.under : connect.line}</span>
      </span>
      {connect.button}
      {connect.bar}
      {connect.question}
    </div>
  )
}
