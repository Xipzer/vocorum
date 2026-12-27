// The agent of a new text channel: one line under the name says which computer it works on and in which folder.
// A press opens it to choose others, or none. What he types only looks for a folder; the line, and so Create,
// keeps the one it shows until he presses a row.

import { awayState } from './computer-away.ts'
import { useEffect, useRef, useState } from 'react'
import { asTyped } from '../../src/letters.ts'
import { otherLetters, projectSlug } from '../../src/project-slug.ts'
import { Avatar } from './Avatar.tsx'
import { folderName, shares, shortPath, taken, useFolders, type AgentPlan, type ChannelAgentPlan } from './channel-agent.ts'
import { Icon } from './icons.tsx'
import { machineName, nameOfChannel } from './store.ts'

const HITS = 4
export const STEPS = ['Folder', 'Kimaki', 'Channel'] as const

const Path = ({ children }: { children: string }) => <span className="channel-agent-path"><bdi>{children}</bdi></span>

export function ChannelAgent({ agent, guildId, onChange, done }: { agent: ChannelAgentPlan; guildId: string; onChange: (plan: AgentPlan) => void; /** How many of its steps are done, while it is made. */ done: number | null }) {
  const [open, setOpen] = useState(false)
  const [find, setFind] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const folders = useFolders(agent.target, open)
  const line = agent.machines.length > 0
  // On a phone the keyboard leaves little of the dialog. What he types and what comes of it stay in sight: the line
  // under the channel's name, or the rows under the folder's.
  useEffect(() => {
    const body = box.current?.closest('.modal-body')
    if (!line || !body) return
    const show = () => {
      const field = document.activeElement
      if (!(field instanceof HTMLInputElement) || field.type !== 'text' || !body.contains(field)) return
      if (box.current?.contains(field)) field.closest('.field')?.scrollIntoView({ block: 'start' })
      else box.current?.scrollIntoView({ block: 'nearest' })
    }
    const sized = new ResizeObserver(show)
    sized.observe(body)
    body.addEventListener('focusin', show)
    return () => { sized.disconnect(); body.removeEventListener('focusin', show) }
  }, [line])
  const { machine, machines, folder, directory, look, refused } = agent
  useEffect(() => { if (open) box.current?.scrollIntoView({ block: 'nearest' }) }, [open])
  if (!machines.length) return null
  const face = (name: string, size: 'panel' | 'inline') => <Avatar id={name} name={machineName(name)} size={size} machine={name} immediate />

  if (done !== null && machine && directory) return (
    <div className="channel-agent" role="status">
      <div className="channel-agent-head">
        {face(machine.name, 'panel')}
        <span className="channel-agent-text"><b>{machineName(machine.name)}</b><Path>{shortPath(directory)}</Path></span>
      </div>
      <ul className="channel-agent-steps">
        {STEPS.map((step, i) => <li key={step} data-at={i < done ? 'done' : i === done ? 'now' : 'next'}>{i < done ? <Icon name="tick" size={16} /> : <i aria-hidden="true" />}{step}</li>)}
      </ul>
    </div>
  )

  // A new folder has plain letters; one that is there is found by its own, whatever they are.
  const wanted = projectSlug(find ?? ''), typed = otherLetters(find ?? '') ? asTyped(find!.trim()) : ''
  const known = folders.filter((f) => (wanted && f.name.toLowerCase().includes(wanted)) || (typed && asTyped(f.name).includes(typed)))
  const it = (f: { name: string } | undefined) => !!f && (typed ? asTyped(f.name) === typed : f.name === wanted)
  const hits = known.sort((a, b) => Number(it(b)) - Number(it(a))).slice(0, HITS)
  const fresh = wanted && !folders.some((f) => f.name === wanted) ? wanted : null
  const pick = (to: { new: string } | { path: string }) => {
    onChange({ machine: machine!.name, folder: to })
    setFind(null)
  }
  const isTaken = taken(folder, look)
  const under = refused === 'offline' ? awayState(machines.find((m) => m.name === machine?.name)) : refused === 'silent' ? 'Did not answer' : isTaken ? null : shares(folder, look, guildId, agent.hidden)
  const root = directory && folderName(directory.replace(/[\\/][^\\/]*$/, ''))
  return (
    <div className="field" ref={box}>
      <span className="field-label">Agent</span>
      <div className={`channel-agent${open ? ' open' : ''}`}>
        <button type="button" className="channel-agent-head" aria-expanded={open} onClick={() => { setOpen(!open); setFind(null) }}>
          {machine ? face(machine.name, 'panel') : <span className="channel-agent-none"><Icon name={open ? 'close' : 'plus'} size={18} /></span>}
          <span className="channel-agent-text">
            <b>{machine ? machineName(machine.name) : open ? 'No agent' : 'Add an agent'}</b>
            {machine && directory && <Path>{shortPath(directory)}</Path>}
            {under && <small role="status">{under}</small>}
          </span>
          <Icon name="down" size={18} />
        </button>
        {machine && isTaken && !open && 'new' in folder! && (
          <div className="channel-agent-taken">
            <span role="status">This folder is there already.</span>
            <span>
              {look!.state === 'there' && <button type="button" className="button" onClick={() => pick({ path: look!.directory })}>Use it</button>}
              {look!.free && <button type="button" className="button" onClick={() => pick({ new: look!.free! })}>Use {look!.free}</button>}
            </span>
          </div>
        )}
        {open && (
          <div className="channel-agent-body">
            {machine && (
              <label className="field">
                <span className="field-label">Folder</span>
                <span className="channel-agent-folder">
                  <span>{root}/</span>
                  <input
                    dir="auto"
                    value={find ?? (directory ? folderName(directory) : '')} maxLength={64} spellCheck={false} autoCapitalize="none" autoCorrect="off"
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => setFind(e.target.value)}
                    onKeyDown={(e) => {
                      // Enter takes the first row; it never creates the channel with a folder he is still typing.
                      if (e.key !== 'Enter') return
                      e.preventDefault()
                      if (hits[0] && (it(hits[0]) || !fresh)) pick({ path: hits[0].path })
                      else if (fresh) pick({ new: fresh })
                    }}
                  />
                </span>
              </label>
            )}
            {machine && (wanted || hits.length > 0) && (
              <div className="channel-agent-hits">
                {fresh && <button type="button" onClick={() => pick({ new: fresh })}><Icon name="plus" size={18} /><span>{fresh}</span><small>New folder</small></button>}
                {hits.map((f) => (
                  <button type="button" key={f.path} title={f.path} onClick={() => pick({ path: f.path })}>
                    <Icon name="folder" size={18} /><span dir="auto">{f.name}</span>{f.channel && nameOfChannel(f.channel) && <small>#<bdi>{nameOfChannel(f.channel)}</bdi></small>}
                  </button>
                ))}
              </div>
            )}
            <div role="radiogroup" aria-label="Computer">
              {[...machines, null].map((m) => {
                const chosen = (m?.name ?? null) === (machine?.name ?? null)
                const off = m?.online === false
                return (
                  <label key={m?.name ?? ''} className={`settings-radio${chosen ? ' on' : ''}${off ? ' disabled' : ''}`}>
                    <input type="radio" name="channel-agent" checked={chosen} disabled={off} onChange={() => { onChange({ machine: m?.name ?? null, folder: null }); setFind(null) }} />
                    <i className="settings-dot" aria-hidden="true" />
                    {m && face(m.name, 'inline')}
                    <span className="settings-radio-text"><span>{m ? machineName(m.name) : 'No agent'}</span></span>
                    {off && <small className="channel-agent-off">Offline</small>}
                  </label>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
