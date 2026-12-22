# Workspace Board

Boards are being retired: an agent publishes a page or a document instead ([workspace-items.md](workspace-items.md)). The app no longer draws them. The hub keeps each Board's newest text as an ordinary read-only document of its thread, item id `board`, typed blocks written out as lists, tables and code (`src/board-text.ts`); a new version of a Board is that document's next version. The routes below still answer, for apps and bots from before.

`GET /client/threads/:id/panels` returns `{board, seen_version}`. A readable thread without a board returns two nulls. Otherwise `board` contains `thread_id`, `message_id`, the hub-attributed `machine`, and up to 20 `versions` in ascending order, as many as fit 16 MiB in total (the oldest go first). Each version contains `v`, `title`, `markdown` and `updated_at` (the carrier's create or edit time in ISO UTC), `choices` (who chose which option of an actions block: `{block, option, user_id, at}`), `open: true` when it was published to open and `actions: 2` when its clicks carry the version (see [workspace-board-blocks.md](workspace-board-blocks.md#actions)). `board.live` holds `{v, blocks, updated_at}`: blocks of the latest version replaced since it was published, by block id, as their fenced text, and when each was written; draw them in place of the published block with that id and kind. `board.files` maps each file name a block uses (`file`, `shots`) to the thread attachment it stands for, as a message would list it (`id`, `filename`, `url`, `size`, and `width` and `height` for an image); a name with no entry has no file. Treat the markdown as data and render it without raw HTML.

`POST /client/threads/:id/panels/board/seen` accepts `{"v":2}` and returns 204. Call it when this device actually shows that version. It moves only this device's board cursor forward and does not mark chat read. An invalid version is 400; an unavailable or evicted version is 409. The stored cursor can predate the retained history. Both routes require an authenticated device with thread visibility and read-history permission.

`PANEL_UPDATE` on `/client/events` carries only `{thread_id, slot:"board", v}` (plus `open: true` for a version published to open). `PANEL_BLOCK` carries one live block, `{thread_id, slot:"board", v, id, text}`: apply it to the latest version without refetching. Refetch the snapshot for the relevant thread. Clearing the carrier invalidates the old version too, so do not ignore an update solely because `v` equals the displayed version. Reconnect by reading a fresh snapshot.

`PANEL_BLOCK` also carries `updated_at`, the time in `board.live.updated_at` for that block. A snapshot can be read before a live update and arrive after it: per block id, keep the one with the later time. `PANEL_UPDATE` is also sent when a file the board may name changes: when the board's bot posts, edits or deletes a message with files in the thread, and when any message of the thread is deleted.

## Publishing

An existing registered thread bot uploads one local UTF-8 file named `board.panel.md` on a normal channel message, then edits that message and replaces the attachment. The entire file, including its header, must fit in 1 MiB:

```markdown
---
panel: board
title: Field notes
v: 1
---
## Now
The first sample is ready.
```

The header needs `panel: board`, a positive integer `v` and a `title`: one line, not empty, up to 256 UTF-8 bytes. It may also carry `open: true` and `actions: 2` (both in [workspace-board-blocks.md](workspace-board-blocks.md)); any other field is refused with 400. The 1 MiB is counted on the file as it is sent. The publisher is a registered bot posting in an unlocked, unarchived thread of one of its machine's servers; it needs no channel permission beyond what any bot message needs. Machines that share a visible bot user are distinguished by their registered credentials. The first accepted carrier fixes the writer and message: the first registered bot to publish in a thread is its board's writer. Machines registered on a hub are trusted by its owner and by each other (the mirror routes already let any registered machine write into a server it joins), so the writer rule guards against mistakes between agents, not against a hostile machine. Replaying its current version and redacted contents returns the existing carrier; changing the contents at the same version, or reverting to an older version, is a conflict.

The hub reads only bytes uploaded in that request. It redacts recognised secrets before retaining or serving the carrier. Typed `board:<kind>` blocks are validated, masked and stored in a canonical form; see [workspace-board-blocks.md](workspace-board-blocks.md). In `/client` message lists and events the accepted carrier carries `board_carrier: true`; the web client leaves it out of the chat. A board-file download is checked against the reader's current thread access. An archived board remains readable; deleting the carrier clears the board and its seen cursors.

A click on the carrier (a board choice, or a button of its own) is delivered to the writer's connections only, so no other bot holds its interaction token. With that token the writer may edit the carrier's text and components and delete it, as on the channel routes. An interaction edit takes no files, so a board's file changes only by publishing. An interaction the hub did not deliver to the writer alone is refused for a carrier (403). The hub remembers who received an interaction only while it runs: after a restart an older token is refused here too, and the writer uses the channel routes.

## Choosing an action

`POST /client/threads/:id/panels/board/actions` with `{"v":4,"block":"ask","option":"ship"}` delivers the choice to the board's bot as a button click (see [workspace-board-blocks.md](workspace-board-blocks.md#actions)) and answers once the bot acknowledges it or 3 seconds pass: `{custom_id, chosen_at, interactionId, acknowledged, type, data}`, plus `released: true` when it was not acknowledged and the choice was let go. `custom_id` is what the bot received, `interactionId` the click's id, and `type` and `data` the bot's response as Discord defines it (null when it gave none). The caller needs the same access as for a message button in the thread.

A refusal is `{error, reason}`: read `reason`, the words in `error` may change.

| Status | `reason` | When |
|---|---|---|
| 404 | `unknown` | The thread has no board, or its latest version has no such actions block or option. |
| 409 | `stale` | `v` is not the latest version. Refetch the board. |
| 409 | `chosen` | That block was already answered on this version. |
| 409 | `waiting` | Someone's choice on that block is waiting for the agent. |

While a choice waits, and for a few seconds after one is released, the version lists it in `pending`: `{block, option, user_id, at, state}` with `state` `waiting` or `failed`. Each change sends `PANEL_UPDATE`. A choice that was waiting when the hub restarts is gone: its click expires, so the bot's late acknowledgement is refused as after the 3 seconds.
