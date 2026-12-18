import type { HubState } from './api.ts'

// Channel, guild and user IDs can all be reused on a different hub.
export const navigationViewer = (state: HubState | null) => state
  ? `${state.bot.id}:${state.device.id}:${state.me.id}` : ''
