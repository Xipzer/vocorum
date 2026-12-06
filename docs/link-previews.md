# Link previews

The hub makes the card under a message with a link, the way Discord does, so devices never contact
the site: the hub fetches the page once and keeps its image as one of its own files.

- **Which messages:** a message (or an edited one) with an http(s) link and no embeds; the first of
  its first three links that gives a preview. Messages mirrored from Discord keep Discord's cards.
- **What the site learns:** that this hub fetched the link (its address and the user agent
  "Vocorum link preview"); no cookies, no account, nothing about who sent it.
- **What it can never reach:** the fetch goes only to public addresses. Loopback, private ranges,
  link-local, the tailnet (100.64.0.0/10, fd7a:115c:a1e0::/48), unique local, multicast, IPv4 hidden
  in IPv6 forms and the hub's own addresses are refused, checked again on each of at most 3
  redirects, and the checked address is the one connected to. Ports 80 and 443 only.
- **Limits** (a guard against a slow or huge site): 5 seconds in all, the first 512 KB of a page,
  images up to 5 MB and image types only. A failure leaves the message as it was. A page is read
  once a day at most.
- **Setting:** one for the hub, on by default; only the owner changes it
  (`PUT /client/link-previews {on}`; `/client/state` carries `link_previews` and the feature
  `link-previews`). Off: nothing new is fetched; cards already made stay.

The card is a Discord embed on the message: `{ type: 'link' | 'article' | 'image', url, title,
description, provider: { name }, thumbnail: { url, proxy_url, width, height } }`, with the thumbnail
on the hub's `/attachments/`, readable by whoever can read the channel.
