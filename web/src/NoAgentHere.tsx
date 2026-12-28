// A server without an agent, at the start of its channels and under what he writes there: where his answers, and the press
// that brings it in, as a new project of this server (its folder, its channel, src/channel-agent.ts).

import { useState, type ReactNode } from 'react'
import { inSentence } from './direction.ts'
import { answersElsewhere, comesInto } from './home-machine.ts'
import { Icon } from './icons.tsx'
import { goTo } from './layers.ts'
import { ProjectDialogs } from './NewProject.tsx'
import { useStore } from './store.ts'

/** `line` is null where an agent is, or somebody else who can answer. `dialog` stands outside of what shows the line: the agent
 *  is in the server a moment before its channel is, and the line goes with that. */
export function useNoAgent(guildId: string | undefined): { line: ReactNode; button: ReactNode; dialog: ReactNode } {
  const elsewhere = useStore((d) => answersElsewhere(d, guildId)), comes = useStore((d) => comesInto(d, guildId))
  const server = useStore((d) => {
    const home = d.state?.channels.find((c) => c.id === elsewhere)
    return home && d.state!.guilds?.find((g) => g.id === (home.guild_id ?? d.state!.guild.id))?.name
  })
  const [asks, setAsks] = useState<{ guildId: string; machine: string } | null>(null)
  return {
    line: elsewhere === null ? null : <>No agent is in this server.{server && <> Yours answers in <button className="link-button" onClick={() => goTo(`#/c/${elsewhere}`)}>{inSentence(server)}</button>.</>}</>,
    button: elsewhere !== null && comes && guildId && (
      <button className="button" onClick={() => setAsks({ guildId, machine: comes })}><Icon name="plus" size={16} /> <span>New project</span></button>
    ),
    dialog: asks && <ProjectDialogs {...asks} onClose={() => setAsks(null)} />,
  }
}
