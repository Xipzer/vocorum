// The app's own pages (#/x/<id>), beside those an edition adds (extensions.tsx).

import { extensions, type ClientExtension } from './extensions.tsx'
import { DockPage } from './dock/DockPage.tsx'
import { HelpPage } from './help/HelpPage.tsx'
import { TerminalPage } from './TerminalPage.tsx'
import { UsagePage } from './usage/page.tsx'

const OWN: ClientExtension[] = [
  { id: 'help', title: 'Help', Page: HelpPage },
  { id: 'terminal', title: 'Terminal', ownerOnly: true, Page: TerminalPage },
  { id: 'docked', title: 'Docked chats', ownerOnly: true, Page: DockPage },
  { id: 'usage', title: 'Usage', ownerOnly: true, Page: UsagePage },
]

/** The page a route (`x:<id>`) opens, if this person may see it. */
export const pageAt = (route: string | null, owner: boolean) =>
  route?.startsWith('x:') ? [...OWN, ...extensions].find((e) => e.id === route.slice(2) && e.Page && (!e.ownerOnly || owner)) : undefined
