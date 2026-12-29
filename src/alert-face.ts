// The picture beside an alert: the one the app shows beside the same message (AuthorAvatar, web/src/Avatar.tsx). An agent has
// that of its computer, a person their own. Only the hub's address of it goes with the alert, and only to who may see it there:
// the app fetches it as that person. Whoever has none has the colour the app gives them, with its sign.
// Where the title does not say who wrote it ("Another agent"), there is no picture either.
import type { Hub } from './hub.ts'
import { ownNumber } from './own-colour.ts'
import { PLAIN_FACES } from './plain-faces.ts'
import { machineLabel } from './shown-name.ts'
import { imageHash } from './settings.ts'
import type { Writer } from './writer-in.ts'

const versions = PLAIN_FACES.map(imageHash)
const plain = (of: string) => `/client/plain-faces/${ownNumber(of)}?v=${versions[ownNumber(of)]}`
const chosen = (user: { id: string; avatar: string | null } | null) => (user?.avatar ? `/client/avatars/${user.id}?v=${encodeURIComponent(user.avatar)}` : null)
const own = (user: { id: string; avatar: string | null } | null) => chosen(user) ?? (user && plain(user.id))

/** A computer's: the one set for it, else that of its own bot, else the colour of its name. */
export async function machineFace(hub: Hub, userId: string, machine: string | null | undefined): Promise<string | null> {
  if (!machine || !(await hub.visibleMachines(userId)).has(machine.toLowerCase())) return null
  const named = <T>(all: Record<string, T>) => Object.entries(all).find(([name]) => name.toLowerCase() === machine.toLowerCase())
  const icon = named(await hub.machineIcons.list())
  if (icon?.[1].avatar) return `/client/machine-icons/${encodeURIComponent(icon[0])}/avatar?v=${icon[1].avatar}`
  const bot = named(await hub.mirror.machineBots())
  return (bot && chosen(await hub.twin.prisma.user.findUnique({ where: { id: bot[1].discord_user_id }, select: { id: true, avatar: true } }))) || plain(machine)
}

/** What the app calls it; null for whoever may not know of it. */
export async function machineTitle(hub: Hub, userId: string, machine: string | null | undefined): Promise<string | null> {
  return machine && (hub.access.isHubOwner(userId) || (await hub.visibleMachines(userId)).has(machine.toLowerCase())) ? machineTitleOf(hub, machine) : null
}
export const machineTitleOf = async (hub: Hub, machine: string) =>
  Object.entries(await hub.mirror.machineBots()).find(([name]) => name.toLowerCase() === machine.toLowerCase())?.[1].name ?? machineLabel(machine)

/** Of who wrote a message in a chat of `machine`. */
export async function writerFace(hub: Hub, userId: string, authorId: string | undefined, writer: Writer | undefined, machine: string | null): Promise<string | null> {
  const user = authorId ? await hub.twin.prisma.user.findUnique({ where: { id: authorId }, select: { id: true, avatar: true, bot: true } }) : null
  if (!user?.bot) return own(user)
  if (writer) return machineFace(hub, userId, (await hub.writers.known(userId, writer)).machine)
  return (await machineFace(hub, userId, machine)) ?? own(user)
}
