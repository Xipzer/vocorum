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
| `id` | Stable name, 1 to 32 of `A-Z a-z 0-9 - _`, unique in the board. Partial updates (phase 2) target blocks by id. Keep it the same across versions. |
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
| `actions` | `prompt?`, `options`: `{id, label, send, style?}`, style `primary` `secondary` `danger` | 4 options, id 32, label 48, send 500. Phase 2, see below. |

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

**Phase 2, not yet available:** live blocks (`step`, `steps`, `log`, `progress`) will update through a hub-only partial update that replaces one block by its `id` without a Discord edit or a new version:

```http
PUT /api/v10/channels/{thread}/board/blocks/{id}
Authorization: Bot <the board writer's credential>
Content-Type: application/json

{"v": 7, "block": {"kind": "step", "id": "now", "label": "Running the test suite", "started": "2026-11-28T10:04:00Z"}}
```

It will accept only the board's writer, only for the latest version `v`, and only for an existing block id of the same kind; the block is validated and masked like any other. Readers will get `PANEL_UPDATE` with the block id. The next full publish replaces any partial updates. Until the route exists, send full publishes within the rate above.

## Actions (phase 2)

An `actions` block validates today and is drawn with its buttons disabled and a note to reply in the chat. When the actions route arrives, a click will send the option's `send` text as the person's own next message, on Vocorum and, through the mirrored-click path, as a Discord button on the carrier. Discord custom ids are limited to 100 characters, so each option has a short `id` (up to 32 characters) that stays separate from its `label`. Use ids that are unique in the block and stable across versions, such as `ship` or `rerun-tests`.

## The carrier in the chat

The message that carries the board stays a normal message for Discord and for the bot. Vocorum's chat leaves it out and shows the board in the Workspace instead. Only the board message the hub accepted from the thread's writer is left out, never another message with a file of the same name. Messages from the client API carry `board_carrier: true` for it. It is not news either: publishing or updating a board never marks the thread unread, counts as a mention, enters the inbox, sends a push or changes the thread's `last_message_id`, so the thread keeps its place in the sidebar and the Overview.
