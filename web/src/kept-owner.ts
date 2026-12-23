// Whose words this device keeps, and for how long. Apart from the stores that keep them, as the hub's calls (api.ts)
// ask it too, and those run without a page.

export const KEEP_DAYS = 14

// Whose pages this device holds, so they are read as the app loads, beside the hub's first
// answer, not after it: a chat opened at once then still finds its page.
const OWNER = 'messagesOwner'
/** Who was signed in here last, as `bot:person`; nobody after a sign-out. */
export const lastOwner = () => { try { return localStorage.getItem(OWNER) } catch { return null } }
export const setLastOwner = (who: string) => localStorage.setItem(OWNER, who)
export const forgetLastOwner = () => localStorage.removeItem(OWNER)
