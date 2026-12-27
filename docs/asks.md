# What was asked, and what became of it

Someone who runs several agents asks for many things a day, and one message can hold four. Each machine's
Kimaki writes down the owner's messages by itself, and its agents say what became of each. The Agents menu
has a list of them, "Asked": what waits for the owner, what nobody has started, what is being worked on, what is done.
The hub keeps nothing of it: it asks the machines when someone opens the list. Source: `src/asks.ts`, `web/src/Asked.tsx`.

## Reading (the hub's owner alone)

```http
GET /client/asks?since={milliseconds}
GET /client/asks?since={milliseconds}&thread={id}
POST /client/asks/{machine}/{id}   {"state": "done" | "open"}
```

- `GET` answers `{"asks": [{"id", "machine", "thread", "title", "message_id", "words", "state", "note", "at", "changed"}], "missing": []}`,
  the newest first: every open one, and those closed since `since` (30 days at most). `missing` names machines that did
  not answer within five seconds, or not in full; `more` says that a machine has more than 500. 503: none answered. Only threads the owner may read are in it.
- With `thread`, only what was asked in that one, from the machine that runs it. A thread's own menu has it as "What You Asked".
- `state` is `open`, `queued`, `doing`, `waiting-you`, `waiting-agent`, `done` or `not-doing`; `note` is what proves it,
  what it waits for, or why not. `words` is empty where the message was a picture or a file alone.
- `POST` is the owner's own word on one. It answers `{"ask": {...}}` as the machine has it now.
- The feature `asks` in the client state says that a connected machine can tell it.

## Answering (a machine's bot)

A bot that says `asks` in its hello, to a hub that answers with it, gets this on its gateway:

```json
{"t": "ASKS", "d": {"request": "Zk3…", "now": 1797910000000, "since": 1796700000000, "users": ["1", "100000000000000001"], "unnamed": true, "set": {"id": "ses_1:4", "state": "done"}}}
```

- It answers with `PUT /hub/asks/{request}` and `{"asks": [{"id", "thread_id", "message_id", "words", "state", "note", "created_at", "updated_at"}]}`:
  every open one and those closed since `since`, the newest first. The first 500 are read. After `more` the hub asks once again
  with `since` equal to `now`, for the open ones alone, so that an old one is never lost behind what is done. `id` is the bot's own (letters,
  digits and `_:.-`, 128 at most) and stays the same. A message that was split into several is left out; its parts are told.
- `users` are the ids of the one person who asks: the hub's own, and those on Discord. Only what was written by one of them is
  told, and `set` counts for nothing else (`"gone"`). `unnamed`: also those where it is not known who wrote them.
- `thread`, when it is there: only what was asked in that one is told, so that a quiet thread is not lost behind the busy ones.
- `set`, when it is there, is applied first. The answer then has `"set": "done"` and holds that one whatever its state, or `"set": "gone"`.
- `more: true` when there are more than it tells, `partial: true` when it could not read all it has.
- Only the machine that was asked can answer, once. 404: nothing waits for it any more.

The machine and the hub both take out secrets.
