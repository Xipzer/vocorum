// What a hub's owner does first, as Discord's welcome checklist: on a server with no channel,
// at the start of a channel while no machine has connected yet, and of Home #general until a second device has signed in. In a browser the app comes
// first (Native app first): Get the app opens Add a device, which has this computer's download and
// Open in app. For the hub's owner, the machines and Discord steps open Setup and health where that has
// something for them; what it cannot do is a step that copies the instructions for an AI agent, never a command
// for him to type. Each step does one thing, so there is no second way under them.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useBringBack } from './BringBack.tsx'
import { useCopyMark } from './clipboard.tsx'
import { connectOffered, noAgentYet, useConnectComputer } from './ConnectComputer.tsx'
import { useGrows } from './card-grows.ts'
import { ExtrasCard } from './Extras.tsx'
import { Fold } from './Fold.tsx'
import { AwakeStep } from './KeepAwake.tsx'
import { endKept } from './follow.ts'
import { useFleet } from './fleet.ts'
import { offersProjects, onlineHome } from './home-machine.ts'
import { ProjectDialogs } from './NewProject.tsx'
import { useBring } from './FromDiscord.tsx'
import { useMove } from './MoveFromDiscord.tsx'
import { native } from './native.ts'
import { navigationViewer } from './navigation-viewer.ts'
import { goTo } from './layers.ts'
import { useOpens } from './opens.ts'
import { store, unnamed, userById, useStore } from './store.ts'
import { Icon, type IconName } from './icons.tsx'
import { Feedback, useFeedback } from './SettingsKit.tsx'
import { sessionActions } from './Sheet.tsx'
import { tipsOn } from './tips.tsx'
import { isPhone } from './viewport.ts'

const MACHINE = 'On the computer running my Vocorum hub, check whether Kimaki is installed and already set up. If it is missing, offline or still starting, explain what to do next. Ask me before installing anything, registering a machine or changing a service. Only for a new machine, after I confirm its name, use vocorum kimaki setup in the Vocorum folder. Check the connection and the Home #general assignment before reporting success.'
const DISCORD = 'Move my Discord history into my Vocorum hub. In the Vocorum folder, follow docs/migrate-from-discord.md step by step. Ask me before each step that reads or changes my Discord, and check each step with vocorum doctor. Leave the copy of conversations to Discord off unless I turn it on.'

// An empty server can still have a working Home in another server.
export function AskInGeneral() {
  const general = useStore(d => onlineHome(d)?.channel_id)
  // Where the first step is Connect an agent, that says it.
  const offered = useStore((d) => connectOffered(d) && noAgentYet(d))
  if (!general) return offered ? null : <p>Once an agent is connected, ask it in #general.</p>
  return (
    <p>
      Ask your agent in <button className="link-button" onClick={() => goTo(`#/c/${general}`)}>#general</button>.
    </p>
  )
}

// For who knows his way around. The way back is Settings, Accessibility. Its place stays when it goes: the steps over it do not move.
function SkipTips() {
  const on = useStore((d) => !!d.state?.tips && tipsOn(d.state))
  const feedback = useFeedback()
  const offered = useRef(false)
  offered.current ||= on
  if (!offered.current) return null
  return (
    <>
      <button className="link-button welcome-skip" data-gone={!on || undefined} onClick={() => void feedback.run(() => store.setTips(false))}>Skip the tips</button>
      <Feedback text={feedback.text} />
    </>
  )
}

/** `connected`: in Home #general, whose agent is there: nothing more to do about the machine. `folds`: at a channel's start, over
 *  its first message, the later ones are one line until he wants them, so that all of it is seen at once. `home`: his agent's
 *  computer, for a project there. */
export function FirstSteps({ connected = false, folds = false, home = null }: { connected?: boolean; folds?: boolean; home?: string | null }) {
  const { machines } = useFleet(), projects = offersProjects(machines.find((m) => m.name === home))
  // For whom and where he pressed it: never handed to another computer or account.
  const here = `${navigationViewer(store.data.state)}:${home}`, [project, setProject] = useState('')
  const { copied, copy } = useCopyMark()
  const state = useStore(d => d.state)
  // The live machine list doesn't carry the assignment of Home #general.
  // Read it once when the first machine appears on an open welcome screen.
  const joined = useStore(d => d.state?.hub_owner === true && !d.state.machines.length && d.machines.some(m => m.online))
  useEffect(() => {
    if (joined) void store.loadState().catch(() => {})
  }, [joined])
  const owner = state?.hub_owner === true
  const health = owner && state.features?.includes('setup-health') === true
  // An empty server of a hub that has an agent needs no other.
  const none = useStore(noAgentYet)
  const back = useBringBack(), found = back?.found
  const computer = useConnectComputer(!!found)
  const connect = none ? computer : null
  // Its line and its bar change as it goes on: what stands around it goes along.
  const connects = useGrows<HTMLDivElement>(endKept)
  const nameless = useStore((d) => !!d.state && unnamed(d.state) && !userById(d.state.users, d.state.me.id)?.avatar)
  const move = useMove(), bring = useBring(DISCORD)
  const openHealth = () => sessionActions.settings?.('health')
  // Nothing answers before this is done, so it is first where the app can do it. Where it cannot, Setup and
  // health only says what is missing: the first machine is an agent's work there.
  const machine = [
    ...(health ? [{ icon: 'server' as const, title: 'Machine setup', note: 'Check status and see what you need', run: openHealth }] : []),
    ...(!health || none ? [{ icon: 'server' as const, title: 'Copy setup instructions', note: 'For an agent on the hub computer. Requires Kimaki.', copies: MACHINE, run: () => copy(MACHINE) }] : []),
  ]
  const steps: { icon: IconName; title: string; note: ReactNode; short?: string; run: () => void; copies?: string }[] = [
    // A phone in its browser has it all already.
    ...(native || isPhone() ? [] : [{ icon: 'monitor' as const, title: 'Get the Vocorum app', note: 'For this computer and your phone', run: () => sessionActions.settings?.('add-device') }]),
    ...(owner && !connect && !connected ? machine : []),
    ...(isPhone()
      ? [{ icon: 'handset' as const, title: 'Add a device', note: 'Sign in to this hub on another device', run: () => sessionActions.settings?.('add-device') }]
      : !native ? [] : [{ icon: 'handset' as const, title: 'Add your phone', note: 'Use Vocorum on another device too', run: () => sessionActions.settings?.('add-device') }]),
    ...(projects ? [{ icon: 'folder' as const, title: 'New project', short: 'a project', note: 'For lasting work, a channel of its own', run: () => setProject(here) }] : []),
    // The hub reads his server list with a Discord app; without one Setup and health has nothing of Discord.
    ...(!owner ? [] : move ? [{ icon: 'download' as const, title: 'Move from Discord', short: 'Discord', note: move.line, run: move.press ?? openHealth }]
      : bring ? [{ icon: 'download' as const, title: 'Move from Discord', short: 'Discord', note: bring.line, run: bring.press }]
      : health && state.features?.includes('discord-servers')
      ? [{ icon: 'download' as const, title: 'Move from Discord', short: 'Discord', note: 'Bring your servers over', run: openHealth }]
      : [{ icon: 'download' as const, title: 'Move from Discord', short: 'Discord', note: 'Copy instructions for your AI agent', copies: DISCORD, run: () => copy(DISCORD) }]),
    ...(back && !found ? [{ icon: 'archive' as const, title: 'Bring back a backup', short: 'a backup', note: 'If you had Vocorum before', run: back.press }] : []),
    ...(nameless ? [{ icon: 'user' as const, title: 'Your name and picture', short: 'your name', note: 'You show as "owner"', run: () => sessionActions.settings?.('account') }] : []),
    { icon: 'invite', title: 'Invite people', short: 'invites', note: 'They get their own account', run: () => sessionActions.settings?.('invite') },
  ]
  const { head, all, open } = useOpens('steps')
  const step = (s: (typeof steps)[number]) => (
    <button key={s.title} className="welcome-step" onClick={s.run}>
      <span className="welcome-icon">
        <Icon name={s.icon} size={20} />
      </span>
      <span className="welcome-text">
        <b>{s.title}</b>
        <span role={s.copies && 'status'}>{s.copies && copied === s.copies ? 'Copied' : s.note}</span>
      </span>
      <Icon name={!s.copies ? 'chevron' : copied === s.copies ? 'check' : 'copy'} size={16} />
    </button>
  )
  // What makes an agent answer is never folded away, nor that his Kimaki was found: with it he came.
  const kimaki = move ? steps.find((s) => s.icon === 'download') : undefined
  const now = steps.filter((s, n) => n === 0 || !s.short), rest = steps.filter((s) => s !== kimaki && !now.includes(s))
  const [first, ...others] = now, line = folds && rest.length > 1
  // The computers are read after the chat: what they can do comes in one move.
  const made = rest.find((s) => s.icon === 'folder')
  const later = <><Fold open={!!made} onGrows={endKept}>{made && step(made)}</Fold>{rest.filter((s) => s !== made).map(step)}</>
  return (
    <div className="welcome-steps">
      <Fold open={!!found} onGrows={endKept}>{found && back && (
        <div className="welcome-step welcome-connect">
          <span className="welcome-icon">
            <Icon name="archive" size={20} />
          </span>
          <button className="welcome-text" onClick={back.press}>
            <b>{found.title}</b>
            <span>{found.line}</span>
          </button>
          <button type="button" className="button success" onClick={back.press}>Bring it back</button>
        </div>
      )}</Fold>
      {back?.question}
      {connect && (
        <div ref={connects} className="welcome-step welcome-connect">
          <span className="welcome-icon">
            <Icon name="server" size={20} />
          </span>
          <button className="welcome-text" onClick={openHealth}>
            <b>Connect an agent</b>
            <span role="status">{connect.line}</span>
            {connect.bar}
          </button>
          {connect.button}
          <Icon name="chevron" size={16} />
          {connect.question}
        </div>
      )}
      {/* The app or a phone comes first, then a voice for it. */}
      {first && step(first)}
      {connected && owner && <ExtrasCard second={!!found} />}
      <AwakeStep />
      {others.map(step)}
      <Fold open={!!kimaki} onGrows={endKept}>{kimaki && step(kimaki)}</Fold>
      {!line ? later : <>
        <button ref={head} type="button" className="welcome-step welcome-more" aria-expanded={all} onClick={() => open(!all)}>
          <span className="welcome-icon"><Icon name="more" size={20} /></span>
          <span className="welcome-text">
            <b>{rest.length} more steps</b>
            <span>{!move && bring?.now ? bring.line : rest.map((s) => s.short).join(', ').replace(/^./, (c) => c.toUpperCase())}</span>
          </span>
          <Icon name="chevron" size={16} />
        </button>
        {all && <div className="unfolds"><div className="welcome-rest">{later}<SkipTips /></div></div>}
      </>}
      {!line && <SkipTips />}
      {home && project === here && <ProjectDialogs machine={home} onClose={() => setProject('')} />}
      {move?.question}
      {!move && bring?.sheet}
    </div>
  )
}
