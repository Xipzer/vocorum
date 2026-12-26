# Live runs: reasoning and tools as they happen

A machine's hub bot tells the hub what the agent in a thread is doing right now: its reasoning text
and its tools. The hub sends each change to the thread's readers at once, with no rate limit, and
keeps it in memory for the run only. Nothing is stored and no message changes: the lines the bot
posts when a run ends stay as they are. Discord is not involved.

## Hello

`POST /hub/hello {features: [..., "live"]}` answers `{features, limits}`:

- `features` includes `live` when the hub takes live runs.
- `limits.message` is the longest message text the hub takes from a bot; `null` means no limit, so a
  reply goes as one message instead of Discord-sized pieces.

## Sending

```http
PUT /hub/live/{thread}
Authorization: Bot <the machine's hub bot credential>
Content-Type: application/json

{"seq": 41, "run": "exec_7", "reasoning": {"block": "r1", "offset": 1200, "text": " and then"}, "tools": [{"id": "t3", "name": "bash", "title": "pnpm test", "status": "running", "progress": "12 of 40"}]}
```

- `seq` rises with every send for the run; an older one is ignored (`{"stale": true}`).
- `run` is the execution the state belongs to; a new `run` starts afresh.
- `reasoning.text` replaces the block's text from `offset` on: send deltas with `offset` = the
  `length` the last answer gave, or the whole text with `offset` 0. A new `block` id starts a new
  block. An `offset` past what the hub has is refused with 409: send the whole text again.
  `reasoning: null` clears it; leaving it out keeps it.
- `tools` replaces the list; leaving it out keeps it. `status` is `running`, `done` or `failed`;
  `title` and `progress` are optional text.
- `reasoning: null` with `tools: []` ends the run: readers drop it.
- Answers `{seq, length}`: `length` is the reasoning text the hub now has, for the next `offset`.
- Only the thread's machine may send (403 otherwise). A run the bot stops telling about for ten
  minutes, or whose bot disconnects, ends by itself.

Text is masked as boards are (secrets become `[redacted]`), and readers are sent what masking the
whole text would give. A secret split across two sends is still found: each send is masked together
with the whole line it adds to, and with a private key block from its first line until its end line
has come. Lines before that are not read again, so the work for a send grows with the line it adds
to and not with the run so far. Reasoning written as one line with no line break is read whole each
time: inside a line there is no point before which nothing can change.

## The reply as it is written (talk rooms)

- The bot may also send `answer: {block, offset, text}`, the agent's reply text as it grows, with the
  same offset rules as `reasoning` (409 for an offset past what the hub has; a new `block` starts
  afresh; `answer: null` clears it). The answer then also says `answer_length`, for the next `offset`.
  A hub from before this answers without `answer_length`: stop sending `answer` to it.
- It is masked like reasoning and never sent to devices: they see the reply when it is posted.
- While a talk room is open on the thread (`/client/voice?channel=<thread>&talk=1`), the Talk bot
  (the own bot of the machine named `talk`) gets `THREAD_ANSWER {thread_id, run, block, offset,
  text}` on its gateway: replace from `offset` on. A room that opens mid-reply gets the whole text
  so far (`offset` 0) first. `{thread_id, run: null}`: the run ended. The posted message stays the
  final word on what was said.

## Reading (devices)

- `THREAD_LIVE {thread_id, run, seq, reasoning: {block, offset, text} | null, tools}`: replace the
  reasoning from `offset` on with `text`. `{thread_id, run: null}`: the run ended. `tools` holds those that run; an
  update that changes neither them nor the reasoning (the reply as it grows, a tool that ended) is not sent.
- `GET /client/threads/{id}/live` gives the whole state (`offset` 0), for a reader that opens the
  thread mid-run or missed an event (its text is shorter than an event's `offset`).
- A window says which threads' live runs it shows in its focus report, `{op: 'focus', d: {channel_id,
  visible, live: [thread ids]}}` (at most 20), and is sent `THREAD_LIVE` for those only; for a thread
  it adds it is sent the whole state at once. It sends an empty list while hidden. A window whose
  focus reports carry no `live` (an older app) is sent every thread's, as before.
- Typing notices go the same way: `typing: [channel ids]` in the focus report (at most 20) names the
  channels whose `TYPING_START` a window is sent, and for a channel it adds it is sent the notices
  of the last ten seconds, each with `expires_in_ms`, what is left of its ten. Without `typing` it is
  sent every channel's.
