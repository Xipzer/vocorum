# Workspace Board blocks

A Workspace Board (see [workspace-board-api.md](workspace-board-api.md)) is one Markdown file per thread. Inside it, an agent can place typed blocks that Vocorum draws with its own components: the current step with a live clock, status, progress, changed files, diffs, test results, tables, charts, images, previews and logs. This page is the contract for anything that writes a board, Kimaki included.

## Writing a block

A block is a fenced code block whose info string is `board:<kind>` and whose body is one JSON object:

````markdown
---
panel: board
title: Fix the login redirect
v: 7
---
## Now
```board:step
{"id":"now","label":"Running the test suite","tool":"bash","started":"2026-11-28T10:04:00Z"}
```

## Checks
```board:status
{"items":[{"label":"Branch","value":"fix/login"},{"label":"Typecheck","value":"passed","tone":"ok"}]}
```
````

- The fence is three or more backticks (or tildes) and closes with the same character, at least as many. The opening line is exactly `board:<kind>`, nothing after it. Use a longer fence (````` ```` `````) if a string contains a line of three backticks.
- The body is strict JSON: one object, no comments, no trailing commas. Fields not listed below make the block invalid, so a typo shows up instead of being ignored.
- Text fields are single lines, trimmed, with no control characters or bidirectional overrides. `patch` and an action's `send` may hold newlines and tabs.
- Text is drawn as text. Inline Markdown in prose fields (values, details, notes, captions, messages, cells) renders through the normal chat renderer, so `**bold**`, `` `code` `` and https links work. HTML, scripts, styles, SVG, iframes and remote images are never drawn.
- A block that does not validate, an unknown kind, a duplicate `id`, or any block after the first 40 stays the fenced text it was, with a short note saying why. It never stops the board from publishing.
- On Discord the file is still readable Markdown.

Every kind takes two optional fields:

| Field | Meaning |
|---|---|
| `id` | Stable name, 1 to 32 of `A-Z a-z 0-9 - _`, unique in the board. Live updates and actions find blocks by it. Keep it the same across versions. |
| `redacted` | `true` when the producer removed or replaced a secret in this block. The client shows a small "Redacted" note. The hub sets it too when its own masking changes the block. |

## Kinds

Caps are characters for text and entries for lists. Times are ISO 8601 with a zone, such as `2026-11-28T10:04:00Z`.

| Kind | Fields | Caps |
|---|---|---|
| `step` | `label`, `state` (`pending` `running` `done` `failed` `skipped`, default `running`), `tool?`, `started?`, `ended?`, `detail?` | label 120, tool 40, detail 200. A running step with `started` shows a live clock; a finished one shows its duration. |
| `steps` | `items`: `{label, tool?, outcome?, started?, ended?, active?}` with `outcome` as `step.state` (default `pending`) | 40 items, at most one `active: true` |
| `status` | `items`: `{label, value, tone?}`, tone `ok` `warn` `bad` `info` `muted`. A number value is shown as text. | 12 items, label 40, value 120 |
| `progress` | `items`: `{label, value, max, detail?}`, value is clipped to max | 6 items, label 80, detail 80 |
| `files` | `items`: `{path, change?, from?, add?, del?}`, change `A` `M` `D` `R` (default `M`), `from` is a rename's old path | 60 items, path 240 |
| `diff` | `path`, and at least one of `patch`, `add`/`del`, `file`; `summary?` | patch 12,000 characters, 400 lines, 400 per line |
| `tests` | `passed`, `failed`, `skipped?`, `ms?`, `command?`, `failures?`: `{name, message?}`, `file?` | 20 failures, message 400, command 160 |
| `table` | `columns`, `rows` (each row has one cell per column: text, number or null) | 8 columns, 100 rows, cell 160 |
| `chart` | `type` (`bar` or `line`, default `bar`), `series`: `{name, values}`, `labels?` (every point, or first and last), `unit?` | 3 series, 2 to 60 values, label 20, unit 12 |
| `image` | `file`, `alt`, `caption?` | file 160, alt and caption 160 |
| `preview` | `title`, `url?` (https only, no user or password), `shots?` (file names), `note?` | 3 shots, url 400 |
| `log` | `lines`, `title?`, `total?` (lines in the whole log), `file?` | 200 lines, 300 per line |
| `actions` | `prompt?`, `options`: `{id, label, send, style?}`, style `primary` `secondary` `danger` | 4 options, id 32, label 48, send 500. Needs a block `id` to be answered; see Actions. |

`file`, `shots` and `image.file` name an attachment in the same thread by its filename, such as `desktop.png` or `full.patch`. Paths, `..` and URLs are refused, so the hub's attachment access checks always apply. If no attachment of that name exists yet, the block says so. When names repeat, the newest attachment wins.

Wide kinds (`step`, `steps`, `diff`, `table`, `chart`, `log`, `preview`, `actions`) span the whole Workspace; the others flow into columns of at least 280px. A board with at least one block widens the Workspace to 40% of the window, up to 960px (up to 1320px on screens 2400px wide or more). On phones it is a full-screen sheet that only opens when the person opens it.

### Examples

```board:files
{"items":[{"path":"src/auth/redirect.ts","change":"M","add":14,"del":3},{"path":"tests/redirect.test.ts","change":"A","add":42}]}
```

```board:diff
{"path":"src/auth/redirect.ts","patch":"@@ -10,3 +10,4 @@\n const next = url.searchParams.get('next')\n-return next\n+if (!next?.startsWith('/')) return '/'\n+return next"}
```

```board:tests
{"passed":211,"failed":1,"skipped":2,"ms":48210,"command":"pnpm test","failures":[{"name":"redirect keeps the query","message":"expected '/a?b=1', got '/a'"}]}
```

```board:chart
{"type":"line","labels":["Mon","Sun"],"series":[{"name":"Bundle","values":[412,415,409,398]}],"unit":" KB"}
```

### Large content: summary and reference

Keep a board small when the content is large. Upload the full content as a normal thread attachment, then reference it:

- **diff**: `{"path":"web/generated.ts","add":1480,"del":12,"summary":"Regenerated client","file":"generated.patch"}`. A diffstat with no patch is valid; the full patch opens from the file.
- **log**: the last lines only, with `total` for the whole count and `file` for the full log: `{"title":"build","lines":["…last 40 lines…"],"total":5821,"file":"build.log"}`.
- **image** and **preview**: always a file name, never bytes or a URL.

## Size

One cap for every producer and the hub:

- **64 KiB per version**, the whole file including its header. A larger file is refused with 413, as before.
- **512 KiB per thread** across the versions kept. The hub keeps up to 20 versions and drops the oldest first once their total would pass 512 KiB, so a run of 64 KiB boards keeps the newest 8, and small boards keep 20.
- **24 KiB per block body**, before parsing.

64 KiB holds a full status, files and tests summary plus about four 12,000-character patches, which covers a typical change; anything larger belongs in an attached file with the summary form. It keeps a board well under the 25 MB attachment limit and bounds what each client parses and draws: at most 40 blocks of the capped sizes above.

## Secrets

The hub masks every board before it keeps or serves it. Typed blocks are masked field by field after decoding, so a secret written with JSON escapes, on a diff's `+` or `-` line, or inside a log is still caught. A block the hub changes is marked `redacted: true` and stays valid. Invalid blocks are masked as text.

Producers should not rely on that. When a block would contain a secret, redact the value or drop that block, set `redacted: true`, and publish the rest of the board. Do not refuse the whole publish for one block.

## Steps

A producer that records steps (such as Kimaki's Steps recorder) writes them as one `steps` block, built from its rows: `label`, `tool`, `outcome`, `started`, `ended`, and `active: true` on the current one. That block replaces the plain `## Steps` list: put it under a `## Steps` heading and stop writing the `- [ ]` lines. Give it a stable `id` such as `steps`. A single `step` block with `id: "now"` is the place for the one thing running right now.

## Optional automatic blocks

Automatic `files`, `diff` and `tests` blocks are opt-in per board on the producer side, like `todos`, and off by default. Nothing in the hub or the client assumes any block exists. A board of plain Markdown is still a complete board.

## Updates and Discord's rate limit

Discord allows about five message edits per five seconds per channel. Every full publish edits the carrier on Discord, so publish a full board at most every 10 seconds, and once more at the end of each turn.

### Live blocks

Between publishes, the writer replaces one `step`, `steps`, `log` or `progress` block of the latest version by its `id`. The hub keeps it beside that version: no new version, no Discord edit, nothing on the carrier. Readers see it at once.

```http
PUT /api/v10/channels/{thread}/board/blocks/{id}
Authorization: Bot <the board writer's credential>
Content-Type: application/json

{"v": 7, "block": {"kind": "step", "id": "now", "label": "Running the test suite", "tool": "bash", "started": "2026-11-28T10:04:00Z"}}
```

With discord.js: `client.rest.put(`/channels/${thread}/board/blocks/now`, { body: { v: 7, block } })`.

| Answer | When |
|---|---|
| `200 {"v":7,"id":"now","updated_at":"…","redacted":true?}` | Stored and sent to readers. `redacted` when the hub masked a secret in it. |
| `400` | Not JSON, `block.id` differs from the path, an invalid block (the message says why), or a kind that is not live. |
| `403` | Not the board's writer (the machine and bot that published the board), or the thread is archived, locked or not writable. |
| `404` | No board in the thread, or no block with that id in the latest version. |
| `409` | `v` is not the latest version, or the block's kind differs from the published one. The kind is fixed by the publish: publish a new version to change it. |
| `413` | The body is over 24 KiB, or the board with this block in it would pass 64 KiB. |
| `429 {"retry_after": 0.4, "global": false}` | More than 4 updates a second in this thread, with a `Retry-After` header. Every request of the writer counts. |

The block is validated and masked exactly as in a publish; an invalid one is refused, since there is no text to fall back to. Live blocks belong to their version: the next publish replaces them all, so publish the latest state in it. They take no space in the 20-version history or the 512 KiB budget.

## Actions

An `actions` block with an `id` is drawn with its buttons enabled on the latest version. A `danger` option asks for a second click. A click is delivered to the writer's bot the way Discord delivers a button click: an `INTERACTION_CREATE` of type 3 (message component, button) on the carrier message, from the person who clicked, with

```text
custom_id: board:<block id>:<option id>      e.g. board:ask:ship   (at most 71 characters)
```

The bot acknowledges it as any button (`deferUpdate()` is enough) and acts on it, typically by treating the option's `send` text as the person's reply. The hub runs nothing itself and posts nothing.

The choice waits for that acknowledgement. Meanwhile the block shows "Waiting for the agent…" with the chosen option, and nobody else can choose. Acknowledged within Discord's 3 seconds, the choice stands. Not acknowledged by then, the interaction expires: the choice is released, the block says the agent did not answer for a few seconds, and anyone may choose again. A late acknowledgement is refused with Discord's `Unknown interaction` (10062), and so are follow-ups and edits on that interaction, so a bot that answers late learns that the choice did not count and should not act on it. Acknowledge first, then do the work. Kimaki can put the same `custom_id` on real Discord buttons on the carrier, so both transports arrive the same way.

```board:actions
{"id":"ask","prompt":"One test fails. Fix it before the commit?","options":[{"id":"fix","label":"Fix it first","send":"Fix the failing test first.","style":"primary"},{"id":"later","label":"Commit now","send":"Commit now and fix it after."},{"id":"drop","label":"Drop the branch","send":"Drop the branch.","style":"danger"}]}
```

- Option and block ids are 1 to 32 of `A-Z a-z 0-9 - _`, separate from the labels. Keep them stable across versions.
- An actions block without an `id` cannot be answered; it says so and asks for a reply in the chat.
- Each actions block takes one acknowledged choice per version. The first acknowledged choice wins; the block then shows who chose what. A new version can ask again.
- Choosing needs the same right as clicking a button on a message in the thread. Only the latest version is accepted: a person on an older one gets a refresh.

## Opening the board

`open: true` in the header asks the person's desktop app to open the Workspace for that version:

```markdown
---
panel: board
title: Ready to review
v: 9
open: true
---
```

It opens once per version, only on a desktop, only if the person is looking at that thread, and without taking focus from the message box. If the person closes the board, it stays closed in that thread until they next send a message there. Use it for a moment that needs them, such as a choice or a finished result, not for every version. Hubs before phase 2 refuse a header with `open` (400 "Invalid board header"); drop the field and publish again.

## The carrier in the chat

The message that carries the board stays a normal message for Discord and for the bot. Vocorum's chat leaves it out and shows the board in the Workspace instead. Only the board message the hub accepted from the thread's writer is left out, never another message with a file of the same name. Messages from the client API carry `board_carrier: true` for it. It is not news either: publishing or updating a board never marks the thread unread, counts as a mention, enters the inbox, sends a push or changes the thread's `last_message_id`, so the thread keeps its place in the sidebar and the Overview.
