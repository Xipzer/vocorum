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
  version only; an item keeps its kind.
- `x-ws-title`: URI-encoded; kept from the last version when left out.
- `x-ws-show: 1`: asks the reader to look. It never opens anything by itself: the hub posts one
  card in the chat for that version, a message of the agent's with `workspace: {item, v, kind,
  title}` (its text, `Page: <title>` or `Document: <title>`, reads on its own where the card is not
  drawn). Without it nothing is posted and the thread does not become unread.
- Answer: `{id, v, url}`.

`DELETE` the same path closes the item and removes its files.

`POST /hub/workspace/{thread}/items/{id}/show` asks the reader to look at the version that is there,
with no new version: the event again with `show`, and the card if that version has none yet (one
card per version). It answers `{id, v, card}`.

Refused: a thread outside the machine's servers (404), another machine's session or item (403), an
archived thread (409), a type the kind does not take (400), an empty file (400), and text (the file
or its title) that holds what looks like a secret (422): it is refused whole, never masked, so a
page never silently differs from what was sent.

## Reading (a device)

- `GET /client/threads/{id}/workspace` gives `{thread_id, items}`, newest change first. An item:
  `{id, kind, title, v, machine, updated_at, seen_v, versions: [{v, at, size, content_type,
  filename, url, page_url?}]}`. `url` is the file itself on the hub's own origin: fetch it to draw
  Markdown, CSV, JSON, a PDF or a page's source, use it as an image's source, or link it as the
  download. It is signed (30 days), so it needs no session; a page is never shown from it (it is
  sent as a download, `nosniff`, under a sandbox policy).
- A page's version also has `page_url`: the page shown live. Put `workspace_origin` from
  `/client/state` before it (an empty string is the hub's own origin) and frame it with
  `sandbox="allow-scripts allow-forms allow-modals"`.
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

## Pages are shown with no origin

`GET /w/{file}/{name}?ex=&hm=` answers the page with `Content-Security-Policy: sandbox
allow-scripts allow-forms allow-modals; default-src 'none'; ...; connect-src 'none'; frame-ancestors
<the hub's and the apps' own origins>`. The `sandbox` directive is in the response, not only on the
frame, so a page opened in a browser tab has no origin either: no cookies, no storage, no call to the
hub, and no network at all. What a page needs is inline or comes from the kit. Only an item's own
signed link opens it; a document is never served as a page.

## The starter kit

`GET /kit/v<N>/<file>` serves the built kit (`web/workspace-kit`), only files its manifest lists,
with `Access-Control-Allow-Origin: *` (a page with no origin needs it for fonts) and cached for good:
a version's files never change. `/kit/latest/<file>` redirects to the newest version.
