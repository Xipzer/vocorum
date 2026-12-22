// The app's own pages (#/x/<id>), beside those an edition adds (extensions.tsx).

import { extensions, type ClientExtension } from './extensions.tsx'
import { TerminalPage } from './TerminalPage.tsx'

const OWN: ClientExtension[] = [{ id: 'terminal', title: 'Terminal', ownerOnly: true, Page: TerminalPage }]

/** The page a route (`x:<id>`) opens, if this person may see it. */
export const pageAt = (route: string | null, owner: boolean) =>
  route?.startsWith('x:') ? [...OWN, ...extensions].find((e) => e.id === route.slice(2) && e.Page && (!e.ownerOnly || owner)) : undefined
