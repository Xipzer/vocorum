// The picture beside an alert: the one the app shows beside the same message (AuthorAvatar, web/src/Avatar.tsx). An agent has
// that of its computer, a person their own. Only the hub's address of it goes with the alert, and only to who may see it there:
// the app fetches it as that person. Where the title does not say who wrote it ("Another agent"), there is none.
import type { Hub } from './hub.ts'
import type { Writer } from './writer-in.ts'

const own = (user: { id: string; avatar: string | null } | null) => (user?.avatar ? `/client/avatars/${user.id}?v=${encodeURIComponent(user.avatar)}` : null)

/** A computer's: the one set for it, else that of its own bot. */
export async function machineFace(hub: Hub, userId: string, machine: string | null | undefined): Promise<string | null> {
  if (!machine || !(await hub.visibleMachines(userId)).has(machine.toLowerCase())) return null
  const named = <T>(all: Record<string, T>) => Object.entries(all).find(([name]) => name.toLowerCase() === machine.toLowerCase())
  const icon = named(await hub.machineIcons.list())
  if (icon?.[1].avatar) return `/client/machine-icons/${encodeURIComponent(icon[0])}/avatar?v=${icon[1].avatar}`
  const bot = named(await hub.mirror.machineBots())
  return bot ? own(await hub.twin.prisma.user.findUnique({ where: { id: bot[1].discord_user_id }, select: { id: true, avatar: true } })) : null
}

/** Of who wrote a message in a chat of `machine`. */
export async function writerFace(hub: Hub, userId: string, authorId: string | undefined, writer: Writer | undefined, machine: string | null): Promise<string | null> {
  const user = authorId ? await hub.twin.prisma.user.findUnique({ where: { id: authorId }, select: { id: true, avatar: true, bot: true } }) : null
  if (!user?.bot) return own(user)
  if (writer) return machineFace(hub, userId, (await hub.writers.known(userId, writer)).machine)
  return (await machineFace(hub, userId, machine)) ?? own(user)
}
