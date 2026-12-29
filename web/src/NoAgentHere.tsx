// A server without an agent, at the start of its channels and under what he writes there: where his answers, and the press
// that brings it in, as a new project of this server (its folder, its channel, src/channel-agent.ts). Once it is in, the channel the
// server came with still has none, and says which one has.

import { useState, type ReactNode } from 'react'
import type { Channel } from './api.ts'
import { inSentence } from './direction.ts'
import { answersBeside, answersElsewhere, comesInto } from './home-machine.ts'
import { Icon } from './icons.tsx'
import { goTo } from './layers.ts'
import { ProjectDialogs } from './NewProject.tsx'
import { useStore } from './store.ts'

/** `line` is null where an agent is, or somebody else who can answer. `dialog` stands outside of what shows the line: the agent
 *  is in the server a moment before its channel is, and the line goes with that. */
export function useNoAgent(channel: Channel | undefined): { line: ReactNode; button: ReactNode; dialog: ReactNode } {
  const guildId = channel?.guild_id, beside = useStore((d) => answersBeside(d, channel))
  const elsewhere = useStore((d) => answersElsewhere(d, guildId)), comes = useStore((d) => comesInto(d, guildId)), to = beside ?? elsewhere
  // A channel of this server by its own name, one of another by that server's.
  const place = useStore((d) => {
    const at = d.state?.channels.find((c) => c.id === to), guild = at && (at.guild_id ?? d.state!.guild.id)
    return at && (guild === guildId ? `#${at.name}` : d.state!.guilds?.find((g) => g.id === guild)?.name)
  })
  const [asks, setAsks] = useState<{ guildId: string; machine: string } | null>(null)
  return {
    line: to === null ? null : <>{beside ? 'No agent answers here.' : 'No agent is in this server.'}{place && <> Yours answers in <button className="link-button" onClick={() => goTo(`#/c/${to}`)}>{inSentence(place)}</button>.</>}</>,
    button: elsewhere !== null && comes && guildId && (
      <button className="button" onClick={() => setAsks({ guildId, machine: comes })}><Icon name="plus" size={16} /> <span>New project</span></button>
    ),
    dialog: asks && <ProjectDialogs {...asks} onClose={() => setAsks(null)} />,
  }
}
