// Move from Discord: the hub found a Kimaki on its computer that talks to Discord (src/discord/move.ts). Two
// presses and one choice, and the same agents answer in both places. A row of Setup and health and one of the
// first steps; afterwards a row for each server, with what is wrong and its one button.

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { api, type Lacks, type Move } from './api.ts'
import { Confirm } from './Confirm.tsx'
import { Dialog } from './Dialog.tsx'
import type { IconName } from './icons.tsx'
import { PressButton } from './PressButton.tsx'
import { initials } from './ServerRail.tsx'
import { DoesButtons, Radios, type Does } from './SettingsKit.tsx'
import { sessionActions } from './Sheet.tsx'
import { StateSign } from './state-sign.tsx'
import { machineName, store, useStore } from './store.ts'
import { numberText } from './time-format.ts'
import { E } from './emoji.tsx'
import { sideBySide } from './direction.ts'

const WORKING = new Set(['look', 'switch', 'history', 'back'])
const STAGE = {
  look: 'Getting ready.',
  switch: 'Starting Discord and Vocorum together.',
  history: 'Starting Discord and Vocorum together.',
  back: 'Starting your own Kimaki on Discord again.',
}
const count = (n: number, one: string) => `${numberText(n)} ${one}${n === 1 ? '' : 's'}`

const some = (all: string[]) => (all.length > 4 ? `${sideBySide(all.slice(0, 3), ', ')} and ${all.length - 3} more` : sideBySide(all, ', '))

/** What another run may still get. */
export const notCome = ({ messages, files }: Lacks) => `${[messages && count(messages, 'message'), files && count(files, 'file')].filter(Boolean).join(' and ')} did not come over`

export type Row = { id: string; title: string; line: string; icon: IconName; state: 'done' | 'todo' | 'problem'; /** Nothing to see to: among the fine ones. */ quiet?: boolean; does: Does[] }
export type Moving = { /** For the first steps. */ line: string; /** Under way, or stopped half-way. */ now: boolean; press: (() => void) | null; rows: Row[]; needs: number; servers: string[]; question: ReactNode }

let heard: { move: Move; viewer: () => boolean } | null = null

/** Null: not offered here, or there is no Kimaki on Discord on the hub's computer. */
export function useMove(): Moving | null {
  const offered = useStore((d) => d.state?.hub_owner === true && d.state.features?.includes('discord-move') === true)
  const online = useStore((d) => d.online)
  const [move, setMove] = useState<Move | null>(() => (heard?.viewer() ? heard.move : null))
  // No other device has signed in yet: the first steps went with the hub's own server.
  const alone = useStore((d) => d.state?.first_steps === true)
  const [asking, setAsking] = useState<'move' | 'stop' | null>(null)
  const hear = useCallback((next: Move, viewer: () => boolean) => {
    if (!viewer()) return
    heard = { move: next, viewer }
    setMove(next)
  }, [])
  const tell = useCallback((request: () => Promise<Move>) => {
    const viewer = store.viewerGuard()
    return request().then((next) => hear(next, viewer))
  }, [hear])
  const working = move?.stage != null && WORKING.has(move.stage)
  const reading = move?.servers.some((g) => g.state === 'reading') === true
  useEffect(() => {
    if (!offered || !online) return
    const read = () => { if (document.visibilityState === 'visible') tell(api.move).catch(() => {}) }
    read()
    const timer = setInterval(read, working ? 2_000 : reading ? 10_000 : 60_000)
    return () => clearInterval(timer)
  }, [offered, online, working, reading, tell])
  if (!offered || !move || (!move.found && !move.on && !move.stage)) return null

  const press = move.found && move.here && !working ? () => setAsking('move') : null
  const failed = move.stage === 'failed'
  const elsewhere = `Open Vocorum on ${machineName(move.computer)} to move.`
  const whole = move.found ? [count(move.found.servers.length, 'server'), count(move.found.threads, 'thread')].join(', ') : ''
  const line = working ? STAGE[move.stage as keyof typeof STAGE]
    : failed ? (move.failed ?? 'It stopped half-way.')
    : move.on ? 'Discord and Vocorum work together.'
    : move.here ? `${whole} on this computer.` : `${elsewhere} ${whole} there.`
  const rows: Row[] = move.on && !working
    ? move.servers.map((g): Row => ({
        id: `discord-side ${g.id}`,
        title: g.name,
        quiet: g.state === 'step',
        icon: g.state === 'step' ? 'tick' : g.state === 'reading' ? 'download' : 'warn',
        state: g.state === 'step' || g.state === 'reading' ? 'done' : g.state === 'off' ? 'problem' : 'todo',
        line: { step: 'In step with Discord', off: 'Discord side is not running', reading: g.left ? `Bringing its history over, about ${count(g.left, 'minute')} left` : g.of ? `Bringing its history over: ${g.read} of ${count(g.of, 'channel')}` : 'Bringing its history over', behind: g.lacks ? notCome(g.lacks) : 'Discord has newer messages', unknown: 'Discord did not answer' }[g.state],
        does: [
          { label: 'Stop', icon: 'stop', last: true, press: () => setAsking('stop') },
          ...(g.state === 'off' || g.state === 'behind' ? [{ label: g.state === 'off' ? 'Start' : 'Catch up', icon: 'retry' as const, press: () => tell(api.mendMove) }] : []),
        ],
      })).concat(alone ? [{ id: 'discord-phone', title: 'Add your phone', icon: 'handset' as const, state: 'done' as const, line: 'Use Vocorum on another device too', does: [{ label: 'Add', icon: 'plus' as const, press: () => sessionActions.settings?.('add-device') }] }] : [])
    : [{ id: 'discord-move', title: 'Move from Discord', icon: failed ? 'warn' : 'download', state: failed ? 'todo' : 'done', line: press && !failed ? whole : line, does: press ? [{ label: failed ? 'Try again' : 'Move', icon: 'download', main: true, press }] : [] }]
  return {
    line, press, rows, now: working || failed,
    needs: rows.filter((r) => r.state !== 'done').length,
    servers: move.on ? move.servers.map((g) => g.id) : [],
    question: asking === 'move' && move.found ? <MoveSheet found={move.found} onClose={() => setAsking(null)} onMove={(copy) => tell(() => api.moveFromDiscord(copy)).then(() => setAsking(null))} />
      : asking === 'stop' && <Confirm title="Stop working with Discord?" line="Your own Kimaki runs on Discord again. Nothing is deleted, here or there." action="Stop" icon="stop" danger onClose={() => setAsking(null)} onConfirm={() => tell(api.stopMove)} />,
  }
}

function MoveSheet({ found, onClose, onMove }: { found: NonNullable<Move['found']>; onClose: () => void; onMove: (copy: boolean) => Promise<unknown> }) {
  // Where only one of the two can be had it is no question.
  const [copy, setCopy] = useState<'yes' | 'no' | null>(found.without ? null : 'yes')
  return (
    <Dialog title="Move from Discord" sub={[found.you && `You are ${found.you}`, count(found.threads, 'thread')].filter(Boolean).join(' · ')} className="move-sheet" onClose={onClose} footer={(close) => <>
      <button className="button" onClick={close}>Cancel</button>
      <PressButton className="button success" disabled={!copy} onPress={() => onMove(copy === 'yes')}>Move</PressButton>
    </>}>
      <ul className="move-servers">
        {found.servers.map((g) => (
          <li key={g.id}>
            <span className="move-server-icon" dir="auto" aria-hidden="true">{g.icon ? <img src={g.icon} alt="" /> : <E>{initials(g.name)}</E>}</span>
            <span dir="auto">{g.name}</span>
          </li>
        ))}
      </ul>
      {!found.without ? <p className="move-theirs">What you write in Vocorum goes to Discord too, pasted passwords included.</p> : <>
      <h3>Also send what you write in Vocorum to Discord?</h3>
      <Radios name="move-copy" label="Also send what you write in Vocorum to Discord?" value={copy} onChange={setCopy} options={[
        { id: 'yes', label: 'Yes, both show the same', note: 'Discord then stores your messages, pasted passwords included.' },
        { id: 'no', label: 'No, only bring Discord here' },
      ]} />
      </>}
      <p className="move-theirs">Your Discord bot will run on Vocorum's Kimaki. Stop gives you yours back.</p>
      {found.keys?.length ? <p className="move-theirs">Your agents keep what your Terminal gave them: {some(found.keys)}.</p> : null}
    </Dialog>
  )
}

export const MoveRows = ({ rows }: { rows: Row[] }) => rows.map((r) => (
  <div key={r.id} className={`settings-list-row settings-health-row ${r.state}`} data-check={r.id}>
    <StateSign state={r.state} icon={r.icon} />
    <div className="settings-item-text">
      <div className="settings-label">{r.title}</div>
      <div className="settings-item-note" role="status">{r.line}</div>
    </div>
    <div className="settings-actions"><DoesButtons of={r.does} /></div>
  </div>
))
