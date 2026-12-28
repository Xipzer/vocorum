// View as (R170): whether this page is a look at what a guest sees. The page's own first script has then already put a
// memory that is thrown away and one reading door to the hub in place of the real ones (public/view.js).

type View = { who: string; native: boolean; readonly over: boolean; onOver: (f: () => void) => () => void; done: () => void }
export const view = typeof window === 'undefined' ? undefined : (window as { vocorumView?: View }).vocorumView

// Without that script the rest would run with his own rights and his own memory under this address.
if (typeof location !== 'undefined' && !view && /^\/view-as\/|[?&]view=\d/.test(location.pathname + location.search)) {
  location.replace('/')
  throw new Error('View as did not start.')
}

/** Leaves his page for it. Done brings him back to where he is now. It begins in the chat he comes from, where they read that one.
 *  It takes his page's place: one that only stepped back is put aside whole, and holds what this device keeps of him open. */
export const viewAs = (id: string, chat: string | null) => location.replace(`${'__TAURI_INTERNALS__' in window ? `/?view=${id}&` : `/view-as/${id}?`}at=${encodeURIComponent(location.hash)}${chat ? `#/c/${chat}` : ''}`)

/** What the app's shell may be asked from there: about its window, and nothing of the hub, his alerts or his files. */
const SHELL = new Set(['window_control', 'window_title', 'haptic', 'haptic_prepare'])
export const lets = (command: string) => !view || SHELL.has(command)
