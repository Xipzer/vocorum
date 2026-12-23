// A state that says anything of a guest is a guest's, and one the page does not fully understand shows him nothing:
// a word that is missing or new must never end in the ordinary window (R170).

/** The hub's switch for all of it, the owner's half and the guest's. */
export const GUESTS = 'guests-v1'

/** What guestOrNothing made empty: an address opens nothing either. */
export const unclear = (state: { guest?: unknown; features?: string[] } | null | undefined) => Boolean(state && state.guest !== undefined && state.guest !== false && !(state.guest === true && state.features?.includes(GUESTS)))

type Said = { guest?: unknown; features?: string[]; me: { id: string }; users: { id: string }[] }

export function guestOrNothing<T extends Said>(state: T): T {
  if (!unclear(state)) return state
  return { ...state, guest: true, hub_owner: false, features: [], channels: [], threads: [], frames: [], guilds: [], users: state.users.filter((u) => u.id === state.me.id), members: {}, roles: {}, machines: [], sessionThreads: {}, favourites: [], private_channels: [], commands: [], guildCommands: {} }
}
