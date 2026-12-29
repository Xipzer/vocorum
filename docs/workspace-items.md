# Workspace items

What an agent puts beside a thread for its reader to open: a page it wrote, or a document. A thread
holds any number of items; each has a stable id, a kind and every version it has had. There is no
limit on size, on versions or on items: a file is streamed to disk like any upload.

`GET /client/state` lists `workspace-items` in `features` on a hub that has them.

## Publishing (a machine's hub bot)

```http
PUT /hub/workspace/{thread}/items/{id}
Authorization: Bot <the machine's hub bot credential>
Content-Type: text/html
x-ws-kind: html
x-ws-title: Deploy%20dashboard
x-ws-show: 1

<the file>
```

- `id`: 1 to 32 of `a-z 0-9 -`, stable for the item; a PUT to the same id is its next version.
- `x-ws-kind`: `html` (one self-contained page, sent as `text/html`) or `doc` (Markdown, plain text,
  CSV, JSON, PDF, PNG, JPEG, GIF, WebP, audio or video, by its `Content-Type`). Needed on the first
  version only; an item keeps its kind. `briefing` with `application/json` publishes a
  Briefing, kept as the page that draws it (kind `html`; [briefing.md](briefing.md)).
- `x-ws-title`: URI-encoded; kept from the last version when left out.
- `x-ws-show: 1`: asks the reader to look. It never opens anything by itself: the hub posts one
  card in the chat for that version, a message of the agent's with `workspace: {item, v, kind,
  title}` (its text, `Page: <title>` or `Document: <title>`, reads on its own where the card is not
  drawn). Without it nothing is posted and the thread does not become unread.
- Answer: `{id, v, url, note?}`. `note` is one line for the agent when its page names an older starter kit, or
  none: which one to name. The page is taken as it was sent.

`DELETE` the same path closes the item and removes its files.

`POST /hub/workspace/{thread}/items/{id}/show` asks the reader to look at the version that is there,
with no new version: the event again with `show`, and the card if that version has none yet (one
card per version). It answers `{id, v, card}`.

Refused: a thread outside the machine's servers (404), another machine's session or item (403), an
archived thread (409), a type the kind does not take (400), an empty file (400), and text (the file
or its title) that holds what looks like a secret (422): it is refused whole, never masked, so a
page never silently differs from what was sent. The refusal names each line and the name beside the
value, never the value. In a page's scripts a name alone is no secret (`mapPass = null`, `cacheKey`,
`seed: 1337`): a value counts when it is a literal string that looks like a key or a password, or a
key's bytes (`src/page-secrets.ts`).

## Reading (a device)

- `GET /client/threads/{id}/workspace` gives `{thread_id, items}`, newest change first. An item:
  `{id, kind, title, v, machine, updated_at, seen_v, versions: [{v, at, size, content_type,
  filename, url, page_url?}], answers?}`; `answers` lists what was sent from the page's
  Briefings ([briefing.md](briefing.md)). `url` is the file itself on the hub's own origin: fetch it to draw
  Markdown, CSV, JSON, a PDF or a page's source, use it as an image's source, or link it as the
  download. It is signed (30 days), so it needs no session; a page is never shown from it (it is
  sent as a download, `nosniff`, under a sandbox policy).
- A page's version also has `page_url`: the page shown live. Put `workspace_origin` from
  `/client/state` before it (an empty string is the hub's own origin) and frame it with
  `sandbox="allow-scripts allow-forms allow-modals"`. Every read signs the links afresh: keep the
  address a version was first framed with while it is shown, or the page reloads and loses what
  the person was doing in it.
- `POST /client/threads/{id}/workspace/{item}/seen {v}`: the newest version this device looked at.
- Events to the thread's readers: `WORKSPACE_ITEM {thread_id, id, kind, title, v, machine,
  updated_at, show?}` on each version, `WORKSPACE_ITEM_CLOSED {thread_id, id}`.

Deleting a thread removes its items and their files.

## A page asks its agent

A page cannot reach the hub. It posts a message to the app that frames it, and the app sends:

`POST /client/threads/{id}/workspace/{item}/actions {v, name, data?}` (`name`: 1 to 32 of
`a-z 0-9 - _`; `data`: any JSON). Only the item's newest version can ask (409 otherwise), and not in
an archived thread. The hub clicks a button with custom_id `ws:{item}:{v}:{action}` to the bot of the
machine that published the item, and to no other bot. That bot reads what was asked with

```http
GET /hub/workspace/{thread}/actions/{action}
Authorization: Bot <the machine's hub bot credential>
```

which answers `{item, v, name, data, user: {id, name}}` for ten minutes, and acknowledges the
interaction as any button click. The device gets `{custom_id, result}`: `done` when the bot
acknowledged, `unanswered` when it did not in time (the action is then dropped and cannot be acted on
later).

The action `briefing` is a Briefing's Send: `data` is `{briefing, picks, answers, text}`
([briefing.md](briefing.md)). The hub keeps it once the bot acknowledged it (answered with
`sent: {v, briefing, picks, answers, text, user_id, at}` beside `result`), lists it in the item's
`answers`, and refuses a second from the same version and Briefing (409).

An earlier version cannot ask. The app says so over the page ("An earlier version (v2 of 4).
Answers go from the newest version.", with Open the newest), and tells the page in its host
context, `workspace: {v, newest}`, so a page drawn with the kit turns its buttons off.

## Forms that wait for an answer

`GET /client/state` lists `workspace-forms` in `features` on a hub that has this. A page with a Briefing that asks
something is a form, whether published as `briefing` or as a page of the agent's own with the kit's `data-vk-briefing` in it.

- `forms` in `/client/state`: the forms that wait for this person, oldest first, `{thread_id, id, title, machine, v, asks,
  owed, at}`. `asks` is how many questions the newest version has, `owed` how many of them no earlier send of it answered
  or skipped. A form with nothing owed, one that was sent, and one in an archived thread or where they may not answer do not wait.
- The event `WORKSPACE_FORM` `{thread_id, id, form}` tells each reader when that changes: the row, or null.
- An item in the list has `form: {v, briefing, asks, owed, state, why?, dismissed?}`; `state` is `open`, `sent`, `closed`
  or `quiet` (published before 22 Dec 2026, so it waits for nobody).
- `POST /client/threads/{id}/workspace/{item}/form {v, dismissed}` dismisses that version for this person alone, or takes it back.
- `POST /hub/workspace/{thread}/items/{id}/form` (the item's machine) `{"state": "closed", "why": "replaced"}`, `"why": "not
  needed"`, or `{"state": "open"}`. 409 once its answers were sent. A newer version is open again by itself.
- A new form, or an email draft, calls its reader as a question in the chat does: one alert, a minute after it was left, that
  opens it. None if he looked at it meanwhile, dismissed or sent it, was called in that thread since (named there, or by a
  question), or for a newer version of one that was there. His levels, mutes and Do Not Disturb count as for a question
  (`src/form-calls.ts`). It goes from every device once the form waits no more.

## An email to check before it goes

`features` lists `workspace-mail`. An agent unsure of an email puts the draft beside its thread; it goes out only when the
hub's owner presses Send. The hub sends no mail and holds no mail password: it keeps the draft and one press, and the machine
that made the draft claims that press, once, and has the mailbox's own program send the copy it kept.

- `PUT /hub/workspace/{thread}/items/{id}` with `x-ws-kind: email` and JSON: `{hash, mailbox, from, reply_to?, to: [{address,
  name?, new?}], cc?, subject, text, quote?, why?, answers?: {from, at, subject}, attachments?: [{name, type, data}]}`. `hash` is
  the machine's own sum over what it will send, with the draft's id and version. `new` marks an address the mailbox has no mail
  with; `quote` says the mail program adds the earlier mail below. Each version asks him to look by itself, with a card that
  names nobody. 409 while an earlier version is on its way, or once it was decided.
- The item has `mail: {v, hash, state, files, note?, words?, pressed_at?}`; its file is the draft as JSON, without the attachments' data.

| `state` | Means |
|---|---|
| `waiting` | for his decision; listed in `forms` with `kind: "email"`, for the owner alone |
| `sending` | he pressed Send; its machine has it, or has until a minute after the press to claim it |
| `changing` | he asked for a change (`words`); waits for a new version |
| `unsure` | it broke off while sending and may have gone; listed in `forms` with `unsure: true`, in an archived thread too |
| `sent`, `bounced`, `refused`, `replaced` | over |

- `POST /client/threads/{id}/workspace/{item}/email {v, hash, do, words?, note?}` (the owner alone): `open`, `send`, `change`, `refuse`,
  and for an `unsure` one `was-sent` or `not-sent`; both also for one still `sending` two minutes after the press, `not-sent` then only after five (a mail program can run that long, also with the hub out of reach) and while its machine is not connected. It is clicked to the machine as a page's action named `email`, with `{do, hash,
  words?}` as its data. `result: "unanswered"`: the machine did not take it and the draft is as it was; only `refuse`, `was-sent` and `not-sent` stand anyway (the machine asks for the state when it is back). `not-sent` leads to `replaced`, and the machine makes the new version; with the machine away it is `refused`, with no new version. A machine that comes back to one given up while `sending` and finds it in Sent may still report `sent` with its claim.
  409 for another version or hash, for a second Send, and for a Send whose `note` is not the draft's: he has not seen it yet.
- `POST /hub/workspace/{thread}/items/{id}/email/claim {v, hash, claim}`: takes the press. `claim` is an id the machine made; the same
  id gets the same answer again, `{until, within}` (the clock's time and the milliseconds left), any other a 409. A press nobody claims within 60 seconds is
  void: the draft waits again and says so.
- `POST /hub/workspace/{thread}/items/{id}/email {v, hash, state, claim?, note?}`: what became of it: `sent`, `waiting` (surely not sent) or
  `unsure`, with the `claim` it was sent under; later `bounced`. `waiting` with a note on a draft that waits puts the note on it.
- `GET /hub/workspace/{thread}/items/{id}/email`: how it stands, for a machine that was away.
- While a draft is `sending` or `unsure`, a new version, closing the item and deleting its thread, channel or server are refused with 409.

## Pages are shown with no origin

`GET /w/{file}/{name}?ex=&hm=` answers the page with `Content-Security-Policy: sandbox
allow-scripts allow-forms allow-modals; default-src 'none'; ...; connect-src 'none'; frame-ancestors
<the hub's and the apps' own origins>`. The `sandbox` directive is in the response, not only on the
frame, so a page opened in a browser tab has no origin either: no cookies, no storage, no call to the
hub, and no network at all. What a page needs is inline or comes from the kit. Only an item's own
signed link opens it; a document is never served as a page.

A browser that comes over the private network gets pages from an address of their own:
`pages_origin` in `/client/state`, `https://<private address>:<the last site port>` (47999 by default).
That one port answers `/w/`, `/kit/` and `/reach`, and nothing else of the hub. It is open only on the
private address, behind the same network gate and certificate as a site, and never on the internet. So a page
would not be on the hub's origin even if its policy were ever lost. A browser first frames `/reach`, after each start; until it
answers, or where the port is closed on the way, pages come from the hub's own address as before. The apps
do not need it: they give pages an address of their own on the device.

## The starter kit

`GET /kit/v<N>/<file>` serves the built kit (`web/workspace-kit`), only files its manifest lists,
with `Access-Control-Allow-Origin: *` (a page with no origin needs it for fonts) and cached for good:
a version's files never change. `/kit/latest/<file>` redirects to the newest version.

## Sites: a web app an agent runs

A dev server or web app an agent started on its machine is shown live. The bot publishes it with
no file: `PUT /hub/workspace/:thread/items/:id` with `x-ws-kind: site` and JSON
`{port, path?, title?}`, where `port` is where the site listens on the agent's machine. The item
answers `{id, v, url, site}` and reads in the list with `versions: []` and
`site: {status, port, path, url, checked_at}`: `status` is `running`, `stopped` (nothing answers
on that port) or `unknown` (not tried yet). A status change comes as `WORKSPACE_ITEM` with the
new `site`; nothing becomes unread. `x-ws-show: 1` posts one card, as for pages.

The hub gives each site a port of its own on its private address (from `privateListener.sitePorts`,
default 47500 to 47999; the last is for pages), kept for good for that thread and id: `url`
(`https://<private address>:<site port><path>`) never changes, whatever port the site moves to on
the machine, across restarts and after the agent's session is compacted. A DELETE stops serving
it; publishing the same id again brings back the same link. The site port answers only people
whose Tailscale login the hub knows and who can read the thread; it has no session of its own and
needs none. Requests reach the site through the machine's bot (`sites.relay`), never anything
else on that machine; WebSockets pass through. While the machine is not connected, or nothing answers on the port, a page
says so (a computer that is asleep or off by its name) and asks again every three seconds until the site is there (`Refresh`).
A page of it that was open stays, with a line in the Workspace that its computer is away.
Another website open in the same browser may open the site (a link, a frame) and nothing more: its
other requests and its WebSockets are refused (`Sec-Fetch-Site`, else `Origin`).
Every answer of a site carries a policy of the hub's beside the site's own (`SITE_POLICY`): it may reach any
http, https, ws or wss address and what it made itself (`data:`, `blob:`), and no scheme of the app that shows
it. In the Workspace's frame it has no synchronous XMLHttpRequest, and in the apps no service worker (its
script is answered 403); opened in a browser at its own address it has both.

The site is served on the hub's address, not its names, so the browser takes it for another site:
the hub's own cookies are never sent to it and it cannot set them (they are also stripped from
what passes both ways). In Safari a frame of another site gets no cookies, so a site that keeps a
login in a cookie stays logged in only when opened in its own tab, or in the apps (which show it
first-party).

A site's page goes to its own addresses only: the app frames no other. A plain link to another site, a mail address or a telephone
number opens as a link of a chat does, outside, and the page stays where it was: the relay's script gives it a new window when it is
pressed, and so does a page that goes out by its own script after a press (where the browser tells of it, `navigation`). When the
site's own answer sends the page elsewhere (3xx), as a sign-in at somebody else's does, the hub shows a small page with the name of
that place and Open, which opens the site's address in the browser: he is then signed in there, not in the Workspace. That asks the site
for the same address a second time, so a GET must not do anything that may not happen twice. An address that
the site gives itself as its computer knows it (`localhost:<port>`) is put right. Frames inside a site are not touched. Whatever
stands in the site's place and is not the site: Back and Reload lead to where he was in it.

A site that goes off the screen is taken away whole and costs nothing; opened again it stands where he left it. The
app remembers its address and steps, and how large the Workspace stood around it, in memory, until the item is closed, its agent gives it another `path`, his access
ends or the app does. The relay's script does the rest inside the site: each page asks at its start
(`vocorum/site-ready`), the app answers with a key of that item (`vocorum/site-keep`, `back: true` on the first page after he
was away), and the page keeps how far he scrolled and what he typed in its own session storage, sealed with that key. So
his words never reach the app's page or the hub. A field he changed gets them back only while it says what it said before he
changed it, and once the page has been still for half a second. What the site has sent off (any request of the page but a GET)
is the site's own from then on: a sent message or a saved note does not come back, what he writes after it does. Not seen by
this: a site that saves over a WebSocket or with a GET. Never kept: a password, a file, a field named like a card, a code, a key
or a secret, a rich text editor, a list of several choices, a frame inside the site, and a switch, slider or choice whose form
has no button to send it (it may have acted when he touched it). It stands there within about four seconds or
is shown as it is, and says `vocorum/site-back`; a field that comes later gets its words then, for
20 seconds or until he touches the page, and after that the next time. A bot without this script, or a site whose policy forbids scripts of others: the site starts
anew at the address last known, if any.

`GET /hub/workspace/sites` (a bot): every item its machine published, in every thread,
`{items: [{thread, id, kind, title, v, updated_at, site?}]}`, so an agent finds what it launched
and its link after compaction. `GET /client/workspace` (a device): the same for every thread the
person can read, with `machine` and `thread_name`. Feature: `workspace-sites`. The app page's
policy lets it frame `https://<private address>:*` (any site port), and nothing else new.

### The relay (a machine's bot)

The hub reaches a site through the machine's bot, over a socket of the bot's own (the gateway is
rate limited, so pages never go over it). When a site is opened and the machine has no relay
socket, the hub sends its bot the gateway dispatch `SITE_RELAY {}`; the bot opens
`GET /hub/workspace/relay` (WebSocket, `authorization: Bot <credential>`), and may close it after
ten idle minutes. A newer socket replaces an older one. Each request is a stream; stream ids are
the hub's, odd, per socket:

- hub to bot: `{"t": "SITE_OPEN", "d": {stream, port, method, path, headers, inject?}}`, or
  `SITE_UPGRADE` with the same fields for a WebSocket. `inject: "nav"` on a page loaded into the
  Workspace's frame (`sec-fetch-dest: iframe`): the bot may add its Back/Forward script to that
  HTML response; never otherwise;
- bot to hub: `{"t": "SITE_HEAD", "d": {stream, status, headers}}` (101 for an accepted upgrade);
- both ways: body bytes as binary frames, 4 bytes stream id (uint32 big-endian) then the bytes;
- both ways: `{"t": "SITE_END", "d": {stream, error?}}`, no more bytes; `error: "refused"` when
  nothing listens on the port (the site then reads as stopped).

The bot connects only to `127.0.0.1:<port>`, and only for a port it published. The hub has stripped
its own cookies from what it sends. A reference bot side is in `tests/workspace-sites.test.ts`.
