# Workspace Board

`GET /client/threads/:id/panels` returns `{board, seen_version}`. A readable thread without a board returns two nulls. Otherwise `board` contains `thread_id`, `message_id`, the hub-attributed `machine`, and up to 20 `versions` in ascending order, as many as fit 512 KiB in total (the oldest go first). Each version contains `v`, `title`, `markdown` and `updated_at` (the carrier's create or edit time in ISO UTC), `choices` (who chose which option of an actions block: `{block, option, user_id, at}`) and `open: true` when it was published to open. `board.live` holds `{v, blocks}`: blocks of the latest version replaced since it was published, by block id, as their fenced text; draw them in place of the published block with that id and kind. Treat the markdown as data and render it without raw HTML.

`POST /client/threads/:id/panels/board/seen` accepts `{"v":2}` and returns 204. Call it when this device actually shows that version. It moves only this device's board cursor forward and does not mark chat read. An invalid version is 400; an unavailable or evicted version is 409. The stored cursor can predate the retained history. Both routes require an authenticated device with thread visibility and read-history permission.

`PANEL_UPDATE` on `/client/events` carries only `{thread_id, slot:"board", v}` (plus `open: true` for a version published to open). `PANEL_BLOCK` carries one live block, `{thread_id, slot:"board", v, id, text}`: apply it to the latest version without refetching. Refetch the snapshot for the relevant thread. Clearing the carrier invalidates the old version too, so do not ignore an update solely because `v` equals the displayed version. Reconnect by reading a fresh snapshot.

## Publishing

An existing registered thread bot uploads one local UTF-8 file named `board.panel.md` on a normal channel message, then edits that message and replaces the attachment. The entire file, including its header, must fit in 64 KiB:

```markdown
---
panel: board
title: Field notes
v: 1
---
## Now
The first sample is ready.
```

Use a positive integer version and a single-line title (up to 256 UTF-8 bytes). The publisher is a registered bot posting in an unlocked, unarchived thread of one of its machine's servers; it needs no channel permission beyond what any bot message needs. Machines that share a visible bot user are distinguished by their registered credentials. The first accepted carrier fixes the writer and message. Replaying its current version and redacted contents returns the existing carrier; changing the contents at the same version, or reverting to an older version, is a conflict.

The hub reads only bytes uploaded in that request. It redacts recognised secrets before retaining or serving the carrier. Typed `board:<kind>` blocks are validated, masked and stored in a canonical form; see [workspace-board-blocks.md](workspace-board-blocks.md). In `/client` message lists and events the accepted carrier carries `board_carrier: true`; the web client leaves it out of the chat. A board-file download is checked against the reader's current thread access. An archived board remains readable; deleting the carrier clears the board and its seen cursors.

## Choosing an action

`POST /client/threads/:id/panels/board/actions` with `{"v":4,"block":"ask","option":"ship"}` delivers the choice to the board's bot as a button click (see [workspace-board-blocks.md](workspace-board-blocks.md#actions)) and answers once the bot acknowledges it or 3 seconds pass: `{custom_id, chosen_at, interactionId, acknowledged}`, plus `released: true` when it was not acknowledged and the choice was let go. A missing block or option is 404; an older `v`, a block already answered on this version, or one waiting for the agent is 409 (refetch the board). The caller needs the same access as for a message button in the thread.

While a choice waits, and for a few seconds after one is released, the version lists it in `pending`: `{block, option, user_id, at, state}` with `state` `waiting` or `failed`. Each change sends `PANEL_UPDATE`.
