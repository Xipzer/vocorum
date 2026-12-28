// The top of a channel or thread, as Discord's welcome: its glyph in a disc (a lock on the # of a
// private channel), "Welcome to #name!", what it is, Add members or roles and Edit Channel for who
// may manage it, and for a private channel who can see it: its members' pictures and its roles.
// A DM's start is its own (Chat.tsx). Sizes: 20-chat-start-thread-cards.css, channel-start.css.

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { Channel } from './api.ts'
import { Avatar } from './Avatar.tsx'
import { AnswersAtHome } from './ConnectComputer.tsx'
import { AskInGeneral, FirstSteps } from './FirstSteps.tsx'
import { ExtrasCard } from './Extras.tsx'
import { useFleet } from './fleet.ts'
import { Folds } from './Fold.tsx'
import { endKept } from './follow.ts'
import { homeFromAlone, onlineHome, offersProjects, visibleHome } from './home-machine.ts'
import { useAwaySaid } from './hub-away.ts'
import { ProjectDialogs } from './NewProject.tsx'
import { Icon } from './icons.tsx'
import { navigationViewer } from './navigation-viewer.ts'
import { bits, can, channelIcon, isPrivate, P } from './perms.ts'
import { sessionActions } from './Sheet.tsx'
import { THREAD_TYPES, useStore } from './store.ts'
import { displayName } from './text.ts'
import { PHONE, useMediaQuery } from './viewport.ts'
import { inSentence } from './direction.ts'

export function ChannelStart({ channel, title, topic, startedBy, started, parentName, firstRun }: { channel: Channel; title: string; topic?: string | null; startedBy?: ReactNode; started?: string; parentName?: string; firstRun: boolean }) {
  const thread = THREAD_TYPES.has(channel.type)
  const locked = !thread && isPrivate(channel)
  // A voice channel's chat, beside its call: a # is a text channel's.
  const name = `${channel.type === 2 ? '' : '#'}${title}`
  const manage = !thread && can(P.MANAGE_CHANNELS, channel)
  // #general, where the first machine's agent answers: for lasting work, a project on that machine.
  const machine = useStore((d) => {
    const general = visibleHome(d.state)
    if (thread || general?.channel_id !== channel.id) return null
    return general.machine
  })
  // The hub's first steps stay in Home #general after the first agent, until he has a second device.
  // That his first agent is there is told before the state that names it, and the place it answers in: until that one has come
  // they stand on, and with them a window opened from one of them.
  const told = useStore((d) => d.state?.machines.length === 0), stood = useRef(false)
  const steps = useStore((d) => firstRun || (d.state?.first_steps === true && (machine !== null || (stood.current && told))))
  useLayoutEffect(() => { stood.current = steps }, [steps])
  // Then what is not on yet stays alone, for the hub's first days.
  const days = useStore((d) => !steps && machine !== null && d.state?.first_days === true)
  const alone = useStore((d) => (thread || firstRun ? null : homeFromAlone(d, channel.guild_id)))
  const finger = useMediaQuery('(pointer: coarse)')
  // A phone and an iPad, as Discord's iPhone app: a small link worded "Edit channel" (24-metrics-phone.css).
  const link = useMediaQuery(`${PHONE}, (pointer: coarse)`)
  const viewer = useStore(d => machine ? navigationViewer(d.state) : '')
  return (
    <div className={`channel-start${thread ? ' thread-start' : locked ? ' private' : ''}`}>
      <span className="start-icon">
        <Icon name={thread ? 'threadCrumb' : channelIcon(channel)} size={thread ? 38 : 28} />
      </span>
      <h2 dir={thread ? 'auto' : undefined}>{thread ? title : <>Welcome to {inSentence(name)}!</>}</h2>
      <p>
        {startedBy ? <>Started by {startedBy}</> : thread ? <>Started{started && ` ${started}`}{parentName && <> in #{inSentence(parentName)}</>}.</> : locked ? <>This is the start of the {inSentence(name)} <b>private</b> channel.</> : <>This is the start of the {inSentence(name)} channel.</>}
        {!thread && topic && <> {inSentence(topic)}</>}
      </p>
      {manage && (
        <div className="start-actions">
          {/* Discord's: who can see it is changed in its Permissions, where members and roles are added. */}
          {can(P.MANAGE_ROLES, channel) && <button className="button start-add" onClick={() => sessionActions.channelSettings?.(channel.id, 'permissions')}>
            <Icon name="invite" size={16} /> <span>Add members or roles</span>
          </button>}
          {/* Discord's "Edit Channel". */}
          <button className={`${link ? '' : 'button '}start-edit`} onClick={() => sessionActions.channelSettings?.(channel.id)}>
            <Icon name="pencil" size={finger ? 18 : 14} full={finger} /> <span className="wide-words">Edit Channel</span><span className="phone-words">Edit channel</span>
          </button>
        </div>
      )}
      {locked && <WhoCanSee channel={channel} />}
      {/* Among the first steps it is one of them. */}
      {machine && !firstRun && !steps && <GeneralProjects key={`${viewer}:${channel.id}:${machine}`} machine={machine} />}
      {!thread && !firstRun && (
        <Folds onGrows={endKept}>{alone && (
          <div className="start-project">
            <p><AnswersAtHome home={alone} /></p>
          </div>
        )}</Folds>
      )}
      {days && !thread && <div className="start-steps"><ExtrasCard alone /></div>}
      {steps && !thread && (
        <div className="start-steps">
          {firstRun && <AskInGeneral />}
          <FirstSteps folds connected={!firstRun} home={firstRun ? null : machine} />
        </div>
      )}
    </div>
  )
}

// Losing the connection removes the entry point, but the owner can still
// cancel or retry an open form. Never transfer it to a different machine.
function GeneralProjects({ machine }: { machine: string }) {
  const { machines, read } = useFleet(), its = machines.find(m => m.name === machine), away = useAwaySaid()
  // The computers are read a moment after the chat: until then it is as this device saw it last, so that the start opens at its height.
  const connected = useStore(d => d.sessionsRead ? onlineHome(d)?.machine === machine : !away && read !== 'not yet' && its?.online === true)
  const available = offersProjects(its)
  const [project, setProject] = useState(false)
  return (
    <>
      <Folds onGrows={endKept}>{connected && (
        <div className="start-project">
          <p>Ask your agent here for one-off tasks. For lasting work, {available ? 'start a new project.' : 'ask your agent to help you set up a project.'}</p>
          {available && (
            <button className="button" onClick={() => setProject(true)}>
              <Icon name="plus" size={16} /> <span>New project</span>
            </button>
          )}
        </div>
      )}</Folds>
      {project && <ProjectDialogs machine={machine} onClose={() => setProject(false)} />}
    </>
  )
}

type Seer = { kind: 'member'; id: string; name: string; avatar?: string | null } | { kind: 'role'; id: string; name: string; color: string | null; implicit: boolean }

// Who may see a private channel, as Discord's row under its start: the members let in (and the
// server's owner) as overlapping pictures, then each role let in as a pill in its colour.
function WhoCanSee({ channel }: { channel: Channel }) {
  const seers = useStore((d): Seer[] => {
    const state = d.state
    if (!state) return []
    const guildId = channel.guild_id ?? state.guild.id
    const allowed = (channel.permission_overwrites ?? []).filter((o) => bits(o.allow) & P.VIEW_CHANNEL)
    const owner = state.guilds?.find((g) => g.id === guildId)?.owner_id
    const invited = allowed.filter((o) => o.type === 1).map((o) => o.id)
    const direct = allowed.filter((o) => o.type === 0 && o.id !== guildId).map((o) => o.id)
    const roleIds = new Set(direct)
    const members = state.members?.[guildId] ?? []
    const roles = state.roles?.[guildId] ?? []
    const pictures = [...new Set(owner ? [owner, ...invited] : invited)].map((id): Seer => {
      const user = state.users.find((u) => u.id === id)
      const member = members.find((m) => m.user_id === id)
      // Discord pairs an invited bot with its own managed role. Imports keep membership but not
      // tags.bot_id, so only use an unambiguous role held by this bot alone. Administrator gives
      // that role sight of the channel without a role overwrite. This is just the welcome row.
      if (user?.bot && member && invited.includes(id)) {
        const held = roles.filter((r) => r.managed && member.roles.includes(r.id))
        const role = held.length === 1 ? held[0] : undefined
        if (role && (bits(role.permissions) & P.ADMINISTRATOR) && !members.some((m) => m !== member && m.roles.includes(role.id))) roleIds.add(role.id)
      }
      return { kind: 'member', id, name: member?.nick ?? displayName(user), avatar: user?.avatar }
    })
    return [
      ...pictures,
      ...[...roleIds].flatMap((id): Seer[] => {
        const role = roles.find((r) => r.id === id)
        return role ? [{ kind: 'role', id, name: role.name, color: role.color ? `#${role.color.toString(16).padStart(6, '0')}` : null, implicit: !direct.includes(id) }] : []
      }),
    ]
  }, sameSeers)
  const row = useRef<HTMLDivElement>(null)
  // As many as fit on one line, then "+N" for the rest: each one's right edge is measured with all
  // of them drawn, then the row keeps those that end before its width (less the count's room).
  const [fit, setFit] = useState<number | null>(null)
  const ends = useRef<number[]>([])
  const key = seers.map((s) => `${s.id}:${s.name}`).join()
  useLayoutEffect(() => setFit(null), [key])
  useLayoutEffect(() => {
    const el = row.current
    if (!el) return
    if (fit === null) {
      const left = el.getBoundingClientRect().left
      ends.current = [...el.querySelectorAll<HTMLElement>('[data-seer]')].map((s) => s.getBoundingClientRect().right - left)
    }
    const place = () => {
      const all = ends.current
      const width = el.clientWidth
      if (!all.length || all.at(-1)! <= width) return setFit(all.length)
      let n = all.length - 1
      while (n > 0 && all[n - 1]! + MORE_ROOM > width) n--
      setFit(n)
    }
    place()
    const watch = new ResizeObserver(place)
    watch.observe(el)
    return () => watch.disconnect()
  }, [fit === null, key])
  if (!seers.length) return null
  const shown = fit === null ? seers : seers.slice(0, fit)
  const members = shown.filter((s) => s.kind === 'member')
  const roles = shown.filter((s) => s.kind === 'role')
  return (
    <div className="start-who" ref={row} aria-label="Who can see this channel" role="group">
      {members.length > 0 && (
        <span className="start-who-members">
          {members.map((m) => (
            <span key={m.id} className="start-who-member" data-seer="" tabIndex={0} role="img" aria-label={m.name}>
              <Avatar id={m.id} name={m.name} size="inline" version={m.avatar} />
            </span>
          ))}
        </span>
      )}
      {roles.map((r) => (
        <span key={r.id} className="start-who-role" data-seer="" title={r.implicit ? 'Can see this channel through Administrator on the server' : undefined} style={r.color ? ({ '--role': r.color } as CSSProperties) : undefined}>
          <i aria-hidden="true" />
          <span dir="auto">{r.name}</span>
        </span>
      ))}
      {fit !== null && fit < seers.length && <span className="start-who-more">+{seers.length - fit}</span>}
    </div>
  )
}

// The room "+N" takes at the end of the row.
const MORE_ROOM = 44

const sameSeers = (a: Seer[], b: Seer[]) => a.length === b.length && a.every((s, i) => JSON.stringify(s) === JSON.stringify(b[i]))
