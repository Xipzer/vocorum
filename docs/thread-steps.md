# What an agent did

While an agent works, its thoughts and tools are seen as they happen
([live-runs.md](live-runs.md)). Afterwards the chat keeps a line for some steps and
none for others (files it read, searches, quiet commands), and what it thought is in no
message. Its machine still has all of it. So the hub stores nothing: when someone opens
the steps between two messages, it asks that machine and passes the answer on.

## Asking (devices)

```http
GET /client/threads/{thread}/steps?after={message}&before={message}
```

- `after` and `before` are the messages around the stretch. Without `after` it begins with
  the thread, without `before` it ends now.
- Answers `{"steps": [{"id", "at", "line", "text"}], "next": null}`, oldest first. `line` is
  written as the chat writes a step (`-# ┣ read _notes.md_`, `-# thought · 34s · …`), `text`
  is a thought's words, `at` is the hub's time in milliseconds.
- `next` is not null when there is more: ask again with `&next=` and that value added.
- Whoever may read the thread's history may read its steps.
- 404: no agent has worked in this thread. 503: its machine is offline, or its Kimaki is too
  old to tell. 504: it did not answer within ten seconds. Right after a restart of the hub it is first
  awaited, up to ten seconds more. The app then shows the lines of the chat, as it always did.
- The feature `thread-steps` in the client state says the hub knows this route.

## Answering (a machine's bot)

A bot that says `thread-steps` in its hello gets this on its gateway:

```json
{"t": "THREAD_STEPS", "d": {"request": "Zk3…", "thread_id": "101", "from": 1797909600000, "to": 1797909660000, "now": 1797910000000, "limit": 200}}
```

- `from` (exclusive) and `to` (null: up to now) are times by the hub's clock, `now` is that
  clock as the question left. A machine whose clock is off takes the difference off, both ways.
- It answers with `PUT /hub/steps/{request}` and `{"steps": [...], "next": null}`: at most
  `limit` steps, where one that failed may be told as two (what was asked, what went wrong). When
  there are more it gives a `next`, two numbers with a dot between them that mean something to
  it alone, and gets it back in the question for the rest.
- Only the machine that was asked can answer, once. 404: nothing waits for it any more.

The machine and the hub both take out secrets.

## Soon

After an hour without a word an agent's program has let go of the project, and takes about three seconds to load it again
before it answers. A bot that says `soon` in its hello is told when a message may be on its way:

```json
{"t": "SOON", "d": {"thread": "101"}}
```

- `thread` is the chat: a thread, or a channel of a project, where a message begins one. Never who writes, or what.
- It comes with the first key pressed in the box there, as the + is opened, a file is added or a voice note is begun
  (`POST /client/channels/{channel}/soon`), and as somebody presses to
  talk (`POST /client/threads/{thread}/talk-soon`), only to the machine whose agent would get the message, at most once in five
  minutes for each chat, and only from who may write there and sees that machine.
- The bot has its program load that folder, and does nothing else: often no message follows.
