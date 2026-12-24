# What goes on beside an agent

An agent can leave shells and subagents running and rest. How many there are comes with its
machine's activity report ([thread-activity.md](thread-activity.md)), so the thread says so
while the agent itself does nothing. What they are, and what they print, stays on that machine:
the hub stores nothing, and asks for it when someone opens the list.

## Asking (devices)

```http
GET /client/threads/{thread}/background?open={item}
POST /client/threads/{thread}/background/{item}/stop
```

- Answers `{"items": [{"id", "kind", "title", "startedAt", "line", "lineAt", "job"}], "opened": {"id", "command", "text"}}`,
  the oldest first. `kind` is `shell` or `task` (a subagent), `title` is what the agent called it, `line` its
  latest line and `lineAt` when that came, by the hub's clock. `job` is the id of the thread's job card it reports to.
- `opened` is there for the item named in `open` alone: its command and the end of its output.
- Whoever may read the thread's history may read this. A guest may not. Only the hub's owner may stop one;
  the answer is `{"stopped": true}`, or `false` when it was over already.
- 404: no agent has worked in this thread. 503: its machine is offline, or its Kimaki is too old to tell. 504: it did
  not answer within ten seconds.
- The feature `thread-background` in the client state says the hub knows these routes.

## Answering (a machine's bot)

A bot that says `thread-background` in its hello, to a hub that answers with it, adds `"background": 2` to a
thread's entry in its activity report, and gets this on its gateway:

```json
{"t": "THREAD_BACKGROUND", "d": {"request": "Zk3…", "thread_id": "101", "now": 1797910000000, "open": "sh_1"}}
```

- `now` is the hub's clock as the question left; the times in the answer are by it. `stop` in place of `open` asks to
  end that one, if it is this thread's.
- It answers with `PUT /hub/background/{request}` and `{"items": [...], "opened": {...}}`, or `{"items": [], "stopped": true}`.
- Only the machine that was asked can answer, once. 404: nothing waits for it any more.

The machine and the hub both take out secrets.
