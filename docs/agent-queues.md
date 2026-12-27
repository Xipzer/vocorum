# Queued, forked and added messages

While an agent works, a message sent to its thread interrupts it. A person can instead queue it (it
waits its turn), fork it (the agent takes it up in a thread of its own) or add it (the agent reads it
after its current step, and nothing stops). Fork is offered when the agent is not working too; Queue
then has nothing to wait behind and is shown off. The hub runs none of them: the
bot that runs the thread's session holds the list and says what happened, and the hub keeps its last
report, shows it, and passes actions back to that bot alone. Source: `src/agent-queues.ts`.

## Offered only where it works

- The app's state names the feature: `features: ["delivery"]`.
- A bot says it takes it after each gateway READY, with its machine credential:
  `POST /hub/hello {features: ["delivery"]}` (answers the features the hub knows of, and `limits.message`: the longest message text it takes from a bot, `null` for none; see docs/live-runs.md for the `live` feature, docs/delivery.md for `delivery-v1` and docs/mention-links.md for `mention-links-v1`). It holds for that
  gateway connection only; a bot with no connection gets 503 and asks again.
- A session summary (`GET /client/overview`, `SESSION_STATE`) carries `sendChoice: true` while the
  thread's machine has said so and the thread's agent posts through the hub, not through Discord.
- A bot that can add says `delivery-add` beside it; its threads then carry `sendAdd: true` too.
- `POST /client/channels/{id}/messages` takes `delivery: "queue" | "fork" | "add"`, and
  `POST /client/schedules` (kind `message`) the first two. Without it a send is an interrupt, as before. Where the choice is not
  offered the send is refused with 409, never sent as an interrupt; a schedule is checked when it
  comes due and fails then. A forward takes none (400). It is fixed at send: an edit keeps it.
- The message carries `delivery`, and so does the MESSAGE_CREATE its bot gets, beside the content.

## The model a thread starts on

A message in a project channel begins a thread. With `start: { model: "provider/model", variant? }` beside its content the
bot starts that thread on this model and thinking level instead of the channel's; the channel's own stay as they are. It is
kept on the message, in the MESSAGE_CREATE and in every later read of it, so a bot that was away still has it. 400 in a
thread, on a forward, and where it names no model. A bot that takes it says `start-model` in its hello, and the machine's
`features` name it, also while the machine is away. A model the bot does not have is said in a reply to the message, and no
thread begins.

## Joining

Someone who sends a text and a photo a few seconds later means one thing. A send with `join: true` and
no `delivery` (the state's features name `delivery-add`) is joined to the person's last message in that
thread when it came within 15 seconds: by the hub's clock, or by `join_after`, the milliseconds
between the two presses, which outlives a slow upload and a time without a connection.

- The last one still waits in the queue: this one is queued too.
- Otherwise it is added. After a fork, after one that was removed or lost, where the agent has asked
  something and waits, or where the bot cannot add, it goes as any other message. It is never refused: the person did not choose it.
- The message carries the way it went as `delivery`, written with it, so a send that comes again
  (`enforce_nonce`) keeps the way it had. A `. queue`, `. fork` or `. btw` typed at its end wins, at the bot.

## The bot's report

`PUT /hub/queues/{thread}` with the machine credential, the whole list on every change:

```json
{
  "seq": 1764500000123,
  "items": [
    { "id": "q7", "messageId": "1311...", "queuedAt": 1764499990000 },
    { "id": "q8", "from": { "kind": "routine", "name": "nightly" }, "text": "Run the slow tests", "queuedAt": "2026-11-30T09:00:00Z", "undelivered": "machine asleep" }
  ],
  "left": [{ "id": "q6", "outcome": "delivered", "thread": "1311..." }],
  "sleep": { "until": 1764503600000, "reason": "rate limited" }
}
```

- `seq` only grows for a thread; a lower or equal one is refused (409). A clock in milliseconds that
  never repeats serves across restarts.
- `items` in delivery order. One added to the run has `add: true` and stands before the queued ones. `id` is the bot's own, 1 to 64 characters, unique in the list.
  `messageId` when the item is a hub message of the thread: its author and text come from it, and
  `from` and `text` are ignored. A message not in the thread is not linked. Otherwise `from`
  (`kind` `person` with `userId`, `agent`, `routine` or `button`; `name`) and `text`. Text is masked
  like a board and cut to 160 characters; names and `undelivered` to 80. The first 50 items are kept; the
  count covers all. A merged item lists what went into it, in order, as `parts`, each
  `{id, messageId?, from?, text?, queuedAt}` read as an item is; part ids must differ within their
  item. The first 50 parts of an item are kept, and at most 200 in the whole list: parts past that
  are cut, in order.
- `left`: how each item that went since the last report went: `delivered`, `removed` or `dropped`
  (lost, as in a restart), with the fork's new `thread` for a delivered fork, and `mergedInto` (the
  merged item's id) for one delivered as a part of a merged item: its message keeps
  `delivery_merged: true` and says "Merged". `messageId` may be given
  for a message that never was in a list. Kept on the message as `delivery_outcome` and
  `fork_thread`, only for a message sent with a delivery in this thread. A message that left with no
  outcome has none: the app says it is not known whether it ran.
- `sleep` until a time, or null. Its `reason` is cut to 300 characters.
- `merge_auto` (optional): whether the thread's queued messages merge into one by themselves. Devices
  read it as `merge_auto` (null when the machine has not said). Merging is asked for with the buttons
  `queue:merge:all`, `queue:merge:auto-on` and `queue:merge:auto-off`; a device asks for them with
  `POST /client/threads/:id/queue/actions {action: "merge", item: "all" | "auto-on" | "auto-off"}`.
- At connect, after the hello: `PUT /hub/queues {threads: [{thread, seq, items, left, sleep}, ...]}`
  with every thread that has a list or a sleep. The machine's other lists are empty from then.
  Answers `{threads, emptied, refused: [{thread, status, message}]}`.
- A bot offering `queue-epoch-v1` in hello gets `queueEpoch` for that connection. Capture it
  when taking each snapshot. Send it at the top level of both kinds of PUT, even an empty sweep.
  A stale or missing epoch after negotiation gets 409 before any changes. On reconnect take a
  fresh snapshot with the new epoch. Never retag a saved request. Legacy untagged senders cannot
  distinguish a delayed request from a previous connection using the same credential.
- Offer `queue-order-v1` together with `queue-epoch-v1`. When both are echoed, assign a
  positive safe integer `queueOrder` at capture, strictly increasing **across both routes
  and all threads of this machine**. Put it beside `queueEpoch`, even on an empty sweep.
  The existing per-thread `seq` still applies across restarts. Keep one ordered writer.
  Repeating hello with the same epoch preserves the order; only a new epoch resets it.
- The hub reserves each order before processing. A retry of the latest successful PUT with
  the same route and body gets its original answer, including any `refused` entries. Older
  orders, changed retries and retries without a completed answer get 409. Rebuild the
  snapshot with a new order, retaining outstanding outcomes. Without negotiated ordering,
  after a sweep timeout wait for a different epoch before later reports: a delayed copy
  can still erase a newer list even if its retry succeeded.

## What the app gets

- A message sent to fork does not make its thread busy (it is answered in the new thread), nor does one that
  waits (queued or added) until its bot reports it delivered.
- The summary: `queued` (how many) and `sleep`, only while the list is vouched for: the machine's bot
  is connected and has reported since it connected.
- `GET /client/threads/{id}/queue` and `THREAD_QUEUE` on every change: `{channel_id, machine, items,
  total, sleep, reportedAt, vouched, why?}`, the report of the machine that runs the session. When
  `vouched` is false it is only as of `reportedAt`, and `why` says `offline` (its bot is not
  connected) or `restarted` (connected, not reported since).
- `POST /client/threads/{id}/queue/actions {item, action}`, action `remove`, `first` or `retry`, for
  someone who may send in the thread, on a vouched list: the bot gets a button interaction with
  `custom_id` `queue:<action>:<item id>` on its newest message in the thread, and no other bot gets
  it. It answers with a deferred update (type 6), with `data: {outcome: "started"}` when the item had
  begun and nothing was done, or `"gone"` when it was not in the list. The app gets `{custom_id,
  result}`: `done`, `started`, `gone`, or `unanswered` after 3 seconds (the interaction then expires).
  Refusals carry `reason`: `not-current`, `gone`, `waiting`.
- A fresh report supplies an opaque `revision`. The app sends the revision it displayed in
  `X-Queue-Revision` on an action. A stale press gets `409 not-current` before any click.
  For `merge:all`, `first` and `remove`, the hub records the target and callback id before dispatch.
  It recovers the answer from that callback after a restart, never by sending the click again.
  A repeat on the same source returns the recorded answer. A report retires answers whose source
  changed, and allows a new attempt after an expired, unanswered click. The bot owns execution.

## Resume after a failed run

A bot's failure line may carry its own controls: buttons or a select whose `custom_id` starts with
`run-resume:` (`run-resume:<attempt>:<cause>[:<model>]`). They do not count as asking him anything, so the
thread stays `failed` with the line as its error, and a press goes to the bot of the machine whose
thread it is (when the hub knows it), as queue actions do. The bot acknowledges within 3 s and then
removes or disables the controls; a removed or disabled control resumes nothing.
