# Workspace Board blocks

Boards are being retired: the app draws none of these any more, and the hub writes them out as Markdown in the Board's document (see [workspace-board-api.md](workspace-board-api.md)).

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
- Text is drawn as text. Inline Markdown in prose fields (values, details, notes, captions, messages, cells) renders through the normal chat renderer, so `**bold**`, `` `code` `` and links work as in a chat message: `http://` and `https://`, no other scheme. (A preview's own `url` is https only.) HTML, scripts, styles, SVG, iframes and remote images are never drawn.
- A block that does not validate, an unknown kind, a duplicate `id`, or any block after the first 200 stays the fenced text it was, with a short note saying why. It never stops the board from publishing.
- On Discord the file is still readable Markdown.

Every kind takes two optional fields:

| Field | Meaning |
|---|---|
| `id` | Stable name, 1 to 32 of `A-Z a-z 0-9 - _`, starting with a letter or a digit, unique in the board. Live updates and actions find blocks by it. Keep it the same across versions. |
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
| `requests` | `items`: `{id, at, words, message?, asks}`, one per message of the person; `asks`: `{id, text, state?, note?}` with state `open` `doing` `done` `waiting-you` `waiting-agent` `not-doing` (default `open`) | 40 items, 12 asks each, words 200, text 160, note 160. Draft; see Requests. |

`file`, `shots` and `image.file` name an attachment in the same thread by its filename, such as `desktop.png` or `full.patch`. Paths, `..` and URLs are refused, so the hub's attachment access checks always apply. The hub resolves each name and returns the result with the board (`board.files`): the newest attachment of that name on a message in the thread posted by the board's own bot user with its hub credential, wherever it is in the thread's history (among that bot's newest 2000 messages with files there). A file of the same name from anyone else (a person, another bot user, a message copied from Discord) is never used. So post the files a board names with the same credential that publishes it; before or after the board, in any order: readers are told when one arrives. With no such file the block says the agent has not attached it. Bots that share one bot user are not told apart here.

Wide kinds (`step`, `steps`, `diff`, `table`, `chart`, `log`, `preview`, `actions`, `requests`) span the whole Workspace; the others flow into columns of at least 280px. A board with at least one block widens the Workspace:

| Window | Workspace |
|---|---|
| 1101px or wider | 40% of the window, at any window size. Beside the chat while the chat column keeps 480px, narrowing to no less than the 400px of a plain board; where that does not fit, over the right side of the chat. With the default side columns it lies over the chat up to 1215px, is beside it from 1216px, and reaches 40% from 1360px. |
| 768px to 1100px | Over the chat, up to 680px, leaving at least 40px of the chat showing. |
| Under 768px (phones) | A full-screen sheet that only opens when the person opens it. |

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

- **1 MiB per version**, the whole file including its header, as it is sent. A larger file is refused with 413, as before. What the hub keeps can be longer than what was sent (blocks are kept with their defaults written out), and that is not counted.
- **16 MiB per thread** across the versions kept. The hub keeps up to 20 versions and drops the oldest first once their total would pass 16 MiB, so a run of 1 MiB boards keeps the newest 16, and smaller boards keep 20.
- **256 KiB per block body**, in UTF-8 bytes, before parsing. A larger block stays text.

1 MiB holds about 15,000 lines: a full status, files and tests summary plus dozens of 12,000-character patches. A full transcript belongs in messages, which have no length limit on Vocorum. The caps bound what the hub masks on each publish and what each client parses and draws: at most 200 blocks of the capped sizes above. A 1 MiB board of 200 blocks is masked in well under a second and opens drawn in about half a second.

## Secrets

The hub masks every board before it keeps or serves it: the title, the text, and every string of a block after its JSON is decoded, so a secret written with JSON escapes, on a diff's `+` or `-` line, after a tab, or inside a log is found. A block that is JSON but does not validate is masked the same way and kept as text; one that is not JSON at all is masked as the text it is. What it finds is replaced by `[redacted]`, and a block it changes is marked `redacted: true` and stays valid.

What is masked:

- **Key shapes**, wherever they stand: a private key block with its material, and the forms of Discord, OpenAI, Anthropic, GitHub, AWS, Google, Slack and Telegram keys and of web tokens (JWT).
- **A value assigned to a secret's name**: `NAME=value`, `name: value`, `name := value`, `"name": "value"`. The name can start anywhere a name can: at the start of a line or after an indent, a diff mark, a list, quote or prompt marker, `export` or `ENV`, a timestamp, a table pipe, a backtick or a quote. Only the value goes: `API_KEY=[redacted]`. Names are read in any letter case, as snake_case, camelCase or with hyphens (`--api-key`, `x-api-key`), and by how much they say about their value:
  - **A credential.** `PASSWORD`, `SECRET`, `MNEMONIC` or `TOKEN` (not `TOKENS`) anywhere in the name; the word `PASSWD`, `PWD`, `PASSCODE` or `PASSPHRASE`; `PASS` or `SEED` with another word (`db_pass`, `wallet_seed`); and `KEY` or `KEYS` with another word (`api_key`, `private_key`, `ssh_key`, `apiKey`). Every value goes, whatever it looks like: a number, a date, one character, a word (`DB_PASSWORD=123456`, `password=abc`, `SECRET=2026-11-29`, `api_key=hunter`, `PASSWORD=pass`). Only a state (below) and a value with no letter or digit in it (`-`, `***`) stay.
  - **A count as often as a credential.** Bare `PASS`, and `SEED` or `SEEDS` bare or with a generator's word (`random_seed`, `np_seed`, `torch_manual_seed`). A number or an outcome (`pass`, `passed`, `fail`, `failed`, `skipped`) stays: `PASS = 12 FAIL = 0`, `pass: ok`, `seed=42`. Any other value goes as under a credential: `PASS=letmein`. After a colon, `PASS` and its result names (`pass_rate`, `pass_count`, `pass_total`) are labels and count as the weak kind above: `Pass: all 14 suites` and `pass_rate: 98.5%` stay, `pass: hunter2` goes. With `=` they are as before.
  - **Often something else.** Bare `KEY` and `KEYS`; `PRIVATE` (`is_private`); `TOKENS` (`max_tokens`); `key_id`; and a key, a token or a seed whose other words are all plainly harmless: for a key `sort`, `primary`, `foreign`, `partition`, `cache`, `public`, `index`, `group`, `row`, `map`, `lookup`, `shortcut`, `hot`; for a token `count`, `counts`, `limit`, `limits`, `usage`, `budget`, `total`. The value goes only when it looks like a secret: from 4 characters when it has a digit, from 8 when it has anything but letters or is written in quotes or after `=`, and from 20 in any case. So `key=abc12345` goes and `key = value`, `sort_key=name`, `primary_key=id`, `token_count=0` stay. A word that is not on these lists makes the name a credential: `KEY_SIZE=2048` is masked.
- **A seed phrase or a passphrase, whole**: under a name with `MNEMONIC`, `SEED`, `SEEDS` or `PASSPHRASE` (`seed`, `walletSeed`, `backup_mnemonic`, `gpg_passphrase`), a value of two words or more without quotes goes to the end of its line, after `=` or `:`, wherever the name stands: `seed: abandon ability able …` becomes `seed: [redacted]`. A seed that is a number stays under `seed` and a generator's seed (`seed: 42`, `random_seed=1234`).
- **A value beside such a name**, by the same rules: a status item's `value` under a `label` that is just that name, a table cell in a row that starts with it or in a column headed by it, a JSON field under that key. One word only, and only text: a sentence under the label stays, and so does a JSON number.
- **An `Authorization` header's credential**, a `Bearer` token of 16 characters or more anywhere, and the password in a URL (`scheme://user:password@host`).

What is never a value, under any name:

- nothing at all, and text with no letter or digit in it;
- a state: `true`, `false`, `yes`, `no`, `on`, `off`, `ok`, `null`, `none`, `nil`, `undefined`, `enabled`, `disabled`, `required`, `optional`, `unset` (`password=none`, `Password: required`);
- after a colon (never after `=`), a type: `string`, `number`, `boolean`, `bool`, `str`, `int`, `float`, `bytes`, `any`, `unknown`, `object`, `Buffer`, `text`, `varchar`, `uuid`, in any letter case, with `?`, `!` or `[]` after it, joined with `|` (also to `null`, `undefined`, `None`), or inside `Optional[…]`, `Promise<…>`, `Array<…>`, `List[…]`, `Record<…>`, `Dict[…]`, `Union[…]` and the like. The type must be the whole value: `password: string`, `token?: string | undefined` stay, `password: string here` does not, and `password=string` is masked. A default after the type is judged as any assigned value: in `secret: str = "hunter2x"` the default goes.

An unquoted value ends at the next space, except a seed phrase or passphrase (above), and on a line that starts with the name (after an indent, a diff mark or `export`) and uses `=`, as in an env file: there the value is the rest of the line (`PASSWORD=my secret phrase`), unless the name is not a credential and the value starts with a number, a state or an outcome (`PASS = 12 FAIL = 0`, `tokens = 12,431 in`).

Compared with hubs before this rule, which blanked every line that assigned to such a name: a line still loses its value unless the value is a state or has no letter or digit, or the name is one of the last two kinds and the value is what those kinds let stay.

What this costs: under a credential a state that is not on the list, a type that is not on it, a count or the first word of a sentence goes too (`Token: valid`, `TOKEN_TTL=3600s`, `pass_rate=98.5%`, `apiKey: CryptoKey`; `Secret: don't tell` becomes `Secret: [redacted] tell`), and so does a default that is code (`secret: str = Field(...)` becomes `secret: str = [redacted]`). Write such a line another way if it must be read.

Producers should not rely on any of this: it is a net. What still passes:

- under bare `KEY`, `KEYS` and the other names of the last kind: a value that does not look like a secret (`key=hunter`, `KEY=1234`), which is the same shape as `key = value`;
- under bare `PASS` and a seed: a secret that is a number or the word `pass` (`PASS=1234`);
- after a colon under `PASS` or one of its result names: a short all-letter password (`pass: letmein`);
- a phrase of several words after a colon without quotes under a name that is not a seed's or a passphrase's: only its first word goes (`password: my secret phrase` becomes `password: [redacted] secret phrase`). Quote it, or write it with `=` at the start of a line;
- a password that is a state word, has no letter or digit, or, after a colon, is one of the type words (`password: text`);
- a JSON number beside a name in a block (`{"label":"PIN","value":1234}`), a name with no separator, and a secret under a name the rule does not know (`pin=…`, `otp: …`, `value=…`) unless it has the shape of a known key.

When a block would contain a secret, redact the value or drop that block, set `redacted: true`, and publish the rest of the board. Do not refuse the whole publish for one block.

## Steps

A producer that records steps (such as Kimaki's Steps recorder) writes them as one `steps` block, built from its rows: `label`, `tool`, `outcome`, `started`, `ended`, and `active: true` on the current one. That block replaces the plain `## Steps` list: put it under a `## Steps` heading and stop writing the `- [ ]` lines. Give it a stable `id` such as `steps`. A single `step` block with `id: "now"` is the place for the one thing running right now.

## Requests

A draft kind, for a ledger of what the person asked for in a thread: one item per message of theirs, and under it the asks that message contained, each with where it stands.

```board:requests
{"id":"ledger","items":[{"id":"m3","at":"2026-11-28T10:04:00Z","words":"Make the export faster and tell me which rows it skips.","message":"1234567890123456789","asks":[{"id":"m3-a","text":"Make the export faster","state":"doing"},{"id":"m3-b","text":"Say which rows the export skips","state":"waiting-you","note":"Needs your pick: list them in the file or in the chat"}]}]}
```

- `at` is when the message was sent. `words` is the person's own text, cut by the publisher to about 200 characters and to one line; it is drawn as plain text, as a quote of two lines that opens. `message`, when given, is the id of that message in the thread: the quote then offers "Open message". The hub lists the ids that are messages of the thread in the board's `messages`; a reader links only those.
- Every item and every ask has an `id` (1 to 32 of `A-Z a-z 0-9 - _`), unique among the items and asks of the block. Keep them the same across versions.
- `state`: `open` (not started), `doing`, `done`, `waiting-you` (it needs the person), `waiting-agent` (it waits on another agent), `not-doing`. `note` is one line saying what proves it is done, what it waits on, or why not; `waiting-you` and `waiting-agent` must have one.
- Drawn newest message first, under one line that counts the asks by state. A message whose asks are all `done` or `not-doing` folds to one line.
- The 256 KiB block cap applies as to any block; 40 items of 12 asks fit within it even at their longest. Leave out the oldest settled items first if one ever does not.

## Optional automatic blocks

Automatic `files`, `diff` and `tests` blocks are opt-in per board on the producer side, like `todos`, and off by default. Nothing in the hub or the client assumes any block exists. A board of plain Markdown is still a complete board.

## Updates and Discord's rate limit

Discord allows about five message edits per five seconds per channel. Every full publish edits the carrier on Discord, so publish a full board at most every 10 seconds, and once more at the end of each turn.

### Live blocks

Between publishes, the writer replaces one `step`, `steps`, `log` or `progress` block of the latest version by its `id`. The hub keeps it beside that version: no new version, no Discord edit, nothing on the carrier. The hub sets no rate for these: send them as fast as the work changes (live reasoning and tool progress included); readers get each one as it arrives. Readers see it at once.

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
| `403` | Not the board's writer (the machine and bot that published the board), or the thread is archived or locked. |
| `404` | No board in the thread, or no block with that id among the blocks the latest version draws (the first 200, one per id). |
| `409` | `v` is not the latest version, or the block's kind differs from the published one. The kind is fixed by the publish: publish a new version to change it. |
| `413` | The block is over 256 KiB, or it would make the board's kept text longer than 1 MiB. (A version already longer than that as kept may change its live blocks, not grow.) |

The block is validated and masked exactly as in a publish; an invalid one is refused, since there is no text to fall back to. Live blocks belong to their version: the next publish replaces them all, so publish the latest state in it. They take no space in the 20-version history or the 16 MiB budget. Each answer's `updated_at` is later than the one before it in that thread; readers keep the newer block by it.

## Actions

An `actions` block with an `id` is drawn with its buttons enabled on the latest version. A `danger` option asks for a second click. A click is delivered to the writer's bot the way Discord delivers a button click: an `INTERACTION_CREATE` of type 3 (message component, button) on the carrier message, from the person who clicked. Only the connections of the board's writer receive it. Its `custom_id` has one of two forms, chosen by the board's header:

```text
board:<block id>:<option id>                e.g. board:ask:ship     (at most 71 characters)   the default
board:<version>:<block id>:<option id>      e.g. board:7:ask:ship   (at most 88 characters)   with "actions: 2" in the header
```

```markdown
---
panel: board
title: Ready to ship
v: 7
actions: 2
---
```

`actions: 2` asks for the second form for that version's clicks; `actions: 1`, or no field, keeps the first. Ids hold no colon and a version is digits, so the number of parts tells the forms apart: parse both. Hubs before this field refuse a header with `actions` (400 "Invalid board header"): drop the field, publish again, and expect the first form.

**What the bot must check.** The hub accepts a choice only for the latest version it has, and sends the click before it takes the next publish of that thread. The bot can still be ahead: it may have decided on, or already sent, a newer version when the click reaches it. In the second form, compare `<version>` with the version the bot last published in that thread. If they differ, the click answers an earlier question: do not act on it, and do not acknowledge it (it is then released, and the person sees the new version). The first form carries no version, so a bot that needs this must ask for the second.

The bot acknowledges a click as any button (`deferUpdate()` is enough) and acts on it, typically by treating the option's `send` text as the person's reply. The hub runs nothing itself and posts nothing.

The choice waits for that acknowledgement. Meanwhile the block shows "Waiting for the agent…" with the chosen option, and nobody else can choose. Acknowledged within Discord's 3 seconds, the choice stands. Not acknowledged by then, the interaction expires: the choice is released, the block says the agent did not answer for a few seconds, and anyone may choose again. A late acknowledgement is refused with Discord's `Unknown interaction` (10062), and so are follow-ups and edits on that interaction, so a bot that answers late learns that the choice did not count and should not act on it. The same holds for a click that was waiting when the hub restarted. Acknowledge first, then do the work. Kimaki can put the same `custom_id` on real Discord buttons on the carrier, so both transports arrive the same way.

```board:actions
{"id":"ask","prompt":"One test fails. Fix it before the commit?","options":[{"id":"fix","label":"Fix it first","send":"Fix the failing test first.","style":"primary"},{"id":"later","label":"Commit now","send":"Commit now and fix it after."},{"id":"drop","label":"Drop the branch","send":"Drop the branch.","style":"danger"}]}
```

- Option and block ids are 1 to 32 of `A-Z a-z 0-9 - _`, starting with a letter or a digit, separate from the labels. Keep them stable across versions.
- An actions block without an `id` cannot be answered; it says so and asks for a reply in the chat.
- Each actions block takes one acknowledged choice per version. The first acknowledged choice wins; the block then shows who chose what. A new version can ask again.
- An actions block draws, and takes choices, only among the first 200 blocks of the board and only if no earlier block has its id.
- Choosing needs the same right as clicking a button on a message in the thread. Only the latest version is accepted: a person on an older one gets a refresh.

## Opening the board

`open: true` in the header asks the person to look at the Workspace for that version. What that does is the person's choice, in Settings > Appearance > "When an agent asks you to look at its board": by default (**Mark the button**) it puts a dot on the thread's Workspace button until they open it; with **Open it**, the Workspace opens beside the chat by itself, as described below. Both work in the desktop app and in a desktop browser:

```markdown
---
panel: board
title: Ready to review
v: 9
open: true
---
```

With **Open it**, it opens once per version, only in a window at least 768px wide (a desktop or a tablet, never a phone), only if the person is looking at that thread, and without taking focus from the message box. It does not open while another side panel is open, so it never takes the place of one the person is using. It is the agent's doing and not the person's choice: their keep-open preference and the page address stay as they were, and a reload does not open it again. If the person closes the board, it stays closed in that thread until they next send a message there, also across a reload. Use it for a moment that needs them, such as a choice or a finished result, not for every version. Hubs before phase 2 refuse a header with `open` (400 "Invalid board header"); drop the field and publish again.

## The carrier in the chat

The message that carries the board stays a normal message for Discord and for the bot. Vocorum's chat leaves it out and shows the board in the Workspace instead. Only the board message the hub accepted from the thread's writer is left out, never another message with a file of the same name. Messages from the client API carry `board_carrier: true` for it. It is not news either: publishing or updating a board never marks the thread unread, counts as a mention, enters the inbox, sends a push or changes the thread's `last_message_id`, so the thread keeps its place in the sidebar and the Overview.
