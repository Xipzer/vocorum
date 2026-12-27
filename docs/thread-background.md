# What goes on beside an agent

An agent can leave shells and subagents running and rest. How many there are comes with its machine's
activity report, and with it when the last of them ends, as its agent said or at the pace of its job card
([thread-activity.md](thread-activity.md), Reading), so the thread says so while the agent itself does
nothing. What they are, and what they print, stays on that machine: the hub stores nothing, and asks for
it when someone opens the list.

## Asking (devices)

```http
GET /client/threads/{thread}/background?open={item}
POST /client/threads/{thread}/background/{item}/stop
```

- Answers `{"items": [{"id", "kind", "title", "startedAt", "endsAt", "line", "lineAt", "job"}], "opened": {"id", "command", "text"}}`,
  the oldest first. `kind` is `shell` or `task` (a subagent), `title` is what the agent called it, `line` its
  latest line and `lineAt` when that came, by the hub's clock. `job` is the id of the thread's job card it reports to.
- `endsAt` is when it is expected to end, by the hub's clock too, in milliseconds as `startedAt`: at the pace of its job
  card (`ends_at` in [live-jobs.md](live-jobs.md)), else as its agent said. It stays once that time has passed, so a reader
  can say that it takes longer, and is left out where nobody knows.
- `opened` is there for the item named in `open` alone: its command and the end of its output.
- Whoever may read the thread's history may read this. A guest may not. Only the hub's owner may stop one;
  the answer is `{"stopped": true}`, or `false` when it was over already.
- 404: no agent has worked in this thread. 503: its machine is offline, or its Kimaki is too old to tell. 504: it did
  not answer within ten seconds. Right after a restart of the hub it is first awaited, up to ten seconds more.
- The feature `thread-background` in the client state says the hub knows these routes.

## Answering (a machine's bot)

A bot that says `thread-background` in its hello, to a hub that answers with it, adds `"background": 2` to a
thread's entry in its activity report. Where an agent said how long something takes it adds a pair beside it:

```json
{"id": "101", "running": false, "workers": false, "waiting": false, "background": 2, "endsFrom": 1797910000000, "endsAt": 1797910480000}
```

- The two are of the one that ends last: since when it goes on, and when it is expected to end, in milliseconds. What
  reports to a job card is left out, its card tells its pace. Both stay once that time has passed.
- They are by the bot's own clock. Readers get them as they are, or the two times of a job card of the thread where that
  one ends later, in the session's `activity` beside `background`: never one of each, and never against a device's own clock.
- A bot that does not know them leaves them out, and nothing is said of a time.

It then gets this on its gateway:

```json
{"t": "THREAD_BACKGROUND", "d": {"request": "Zk3…", "thread_id": "101", "now": 1797910000000, "open": "sh_1"}}
```

- `now` is the hub's clock as the question left; the times in the answer, `endsAt` too, are by it. `stop` in place of
  `open` asks to end that one, if it is this thread's.
- It answers with `PUT /hub/background/{request}` and `{"items": [...], "opened": {...}}`, or `{"items": [], "stopped": true}`.
- Only the machine that was asked can answer, once. 404: nothing waits for it any more.

The machine and the hub both take out secrets.
