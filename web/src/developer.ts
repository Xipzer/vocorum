// Developer Mode, as Discord's (Settings, Advanced): off by default, kept on this device. It shows the
// menu items only people writing bots need, such as Copy Message ID.
const KEY = 'developer-mode'
export const developerMode = () => localStorage.getItem(KEY) === '1'
export function setDeveloperMode(on: boolean) {
  if (on) localStorage.setItem(KEY, '1')
  else localStorage.removeItem(KEY)
}
// A menu item that copies an id (channel, server, category, message, user, role): Discord lists it only
// in Developer Mode, so every menu takes it through here.
export const idItems = <T,>(item: T): T[] => (developerMode() ? [item] : [])
