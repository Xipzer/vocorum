// The agent's /login, run from the page as if typed (Chat.tsx).

import { createContext, useContext } from 'react'

/** Absent where he may not run it. */
export const LoginContext = createContext<(() => void) | undefined>(undefined)

/** `/login` in a message: an agent names it where signing in is the next step, so there it is one press. */
export function LoginCode() {
  const login = useContext(LoginContext)
  return login ? <button type="button" className="code-login" onClick={login}><code>/login</code></button> : <code>/login</code>
}
