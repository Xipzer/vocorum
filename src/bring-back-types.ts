// What the first steps show of a backup that can be brought back (bring-back.ts, web/src/BringBack.tsx).

export type BackFound = { name: string; folder: string; /** When its last night was made, where that can be told without its key. */ at?: number }
export type BackView = {
  /** Only on a new hub, for its owner at its own computer. */
  offered: boolean
  found: BackFound[]
  looking: boolean
  /** saving: the one on `beside` saves once more, and that night comes here. opening: the night is taken out of the backup. asks: whether that one shall come back. starting: this hub ends, and the other comes in its place. */
  stage?: 'opening' | 'asks' | 'saving' | 'starting'
  /** The night that comes back. */
  at?: number
  /** The hub still runs there, and stops once it runs here. */
  beside?: string
  /** It can save once more before that. false: it could not, though it runs. */
  saves?: boolean
  /** Its devices sign in, so this browser does too. */
  signIn?: true
  /** Where the page finds the hub afterwards, if not at this port. */
  port?: number
  failed?: string
}
