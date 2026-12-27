# A message to an agent, acknowledged

A message a person sends to an agent counts as delivered when the agent's bot says it took it,
not when the hub wrote it into the bot's gateway socket. A socket can look open and be dead; what
is written into it is lost, and nothing tells anyone. Source: `src/inbox.ts`, the twin's
`obligations.ts`.

## Connection status in chat

A thread can load its history before the live event connection is ready. If the first
greeting takes more than three seconds, chat shows “Connecting to the hub…” until
the greeting arrives. If the connection closes, the retry notice applies instead.
Neither notice tells you whether an agent has taken a message.

## Which messages

A message is an obligation when all of these hold at the moment it is written:

- a person wrote it (not a bot), an ordinary message or a reply (types 0 and 19);
- it is in a thread whose session runs on a machine, or in a channel under a machine's category;
- that machine's bot said `delivery-v1` in its last hello (kept across hub restarts; a later hello
  without it stops new obligations for the machine, and leaves the ones it had waiting).

Every other message is given as before, with no obligation and no `inbox`. The obligation is written
in the same transaction as the message: a stop of the hub never leaves one without the other.

## The bot

- Hello: `POST /hub/hello {features: [..., "delivery-v1"]}` (machine credential). The answer's
  `features` includes `delivery-v1` when the hub has it.
- `projects: [channel ids]` in the hello (at most 5000, again at each change): the channels with a project of that machine.
  A channel under no machine's category, as the first one of a server, has an agent for the hub by that alone. Two machines
  that name the same channel owe nothing for it, and neither does one whose name the author may not see.
- The owing bot's `MESSAGE_CREATE` carries `obligation: {id, revision}` beside the message (the
  choice of queue or fork stays in `delivery`). Other bots in the server get the same message
  without it. `id` is opaque text (a UUID today), the same for the life of the message.
- Answer: `POST /hub/delivery/{id}/ack` with the machine credential and
  `{messageId, threadId, sessionId, revision, outcome, reason?}`:
  - `messageId`, `threadId`: the message and the channel or thread it is in (snowflakes).
  - `sessionId`: text up to 128 characters, or null.
  - `revision`: the obligation's revision, as given.
  - `outcome`: `accepted` (the agent has it) or `undelivered` (refused, final). `reason`: text up to
    4096 characters, shown to the author cleaned to one line, masked and cut to 200 characters.
  - 200 `{id, revision, state}`: answered now, or the same answer again (a lost reply).
  - 409: another answer to this revision was given already, or `revision` is not the current one.
  - 404: no such obligation, or it is another machine's. 400: a body that does not match its
    message, or a malformed body.
- `obligation.with` is for that bot alone and never stored by the hub (the bot keeps it with the prompt it makes): a message given again after a stop of the hub comes
  without it. `with.unheard` (a message spoken in Talk): up to 8 texts of at most 100 characters, oldest first, the
  words from which on the person has not heard or read an answer of the agent. `with.line: true`: Talk reads the
  answer aloud up to a line with `---` alone, so what is long can stand under it.
- Given again: at each hello with `delivery-v1`, the machine's whole backlog of obligations still
  waiting is sent to that connection as `MESSAGE_CREATE`, with the same id and revision, oldest
  message first, as the message is now; one deleted since is dropped. It goes in batches of 100:
  the next once the last was written into the socket, without waiting for answers and without
  another hello. It stops when the connection closes; the next hello starts again from the
  oldest. A connection is given each revision at most once, so a hello again on the same
  connection gives nothing twice. There is no timer: a live connection that was given a revision
  is never given it again.
- A new revision is a fenced replacement: the message given out anew (to another machine, or
  under another delivery). Same id, revision + 1, waiting again, given to the new machine's live
  connections at once. Answers to the old revision get 409 and change nothing.
- A bot must treat a message id it already took as taken, whether or not that copy carried an
  obligation, and answer an obligation for it with the outcome it saved then (or `accepted`
  when it took it with no obligation). The same id can come more than once: a re-give after a
  lost answer, and across versions. A hub from before obligations, run for a while in between,
  replays a message it found owed (written, never given out) as a plain `MESSAGE_CREATE`; the
  newer hub, back, gives the same message again with its obligation
  (`tests/delivery-way-back.test.ts`).
- discord.js drops a `MESSAGE_CREATE` whose id it already holds in that channel's cache: a bot
  that got a message and lost the reply to its answer sees the obligation again only as a raw
  packet. It should answer from its saved receipt.

## The app

- `/client/state` features include `delivery-state`.
- `inbox: {state: committed | accepted | failed, machine, at, revision, reason?}` (`at` in epoch
  milliseconds; `reason` only when failed) on the reply to `POST /client/channels/{id}/messages`
  and on messages in history, for the viewer's own messages that are obligations only.
- `MESSAGE_DELIVERY {channel_id, id, inbox}` (`id`: the message's) to the author's devices while
  the author can see the channel: `committed` when the message is given out, then the answer.
- `failed` only on an `undelivered` answer: a message nobody answered stays `committed`. Higher
  revision wins; within one, `accepted` or `failed` wins over `committed`.
- No other member is ever told an inbox. A message to a bot without `delivery-v1` has none.

## From one of the owner's machines to another

An agent's message to an agent of another machine (Kimaki's `kimaki send` to a channel that is not its own: a message of the
hub's bot whose first embed's footer starts with `kimaki-send-v2:`) waits in the same way when that machine is off.

- The machine's bot says `relay-v1` beside `delivery-v1` in its hello (kept across hub restarts). Without it nothing waits, as
  before. `relay-v1` is among the answer's `features` when the hub has this.
- The message is an obligation as above: given again at each hello until answered, oldest first.
- **Its bot answers first and starts it only on 200.** 409: it was taken back, or it is over; it is not started.
- It waits a day at most (`failed`, reason `expired`): an old order can do harm, so its sender decides again.
- `GET /hub/relays/{messageId}` (any fully trusted machine's credential): `{state: committed | accepted | failed, machine,
  online, sessionId, reason?}`. 404: no such message, or nobody owes an answer for it.
- `POST /hub/relays/{messageId}/withdraw`: takes it back if nobody answered for it yet (`failed`, reason `withdrawn`). It
  answers with the state as above, so a sender knows by that whether it was taken back.
- Never for a semi-trusted machine, in either direction, nor for a bot with an identity of its own.

## Who a message shows

The owner's machines share the hub's bot, so the author of a message does not say which machine wrote it. The hub does
(`src/writers.ts`), decided once when it takes the message in and kept with it: `author.writer: {machine, thread?}`, only where
that is not the chat's own agent. The machine comes from the credential the message was sent with, the thread from the envelope
or from the line `-# from laptop · thread …` under a prompt the chat's own bot wrote out, and that only from a fully trusted
machine. Nothing a request says about it counts.

- A reader gets of it what he may know: without the thread he cannot open, and `{}` where he does not know the machine either.
- In a thread the app shows such a message as one line, folded, as an agent's steps (`web/src/relayed.ts`): who, and the first words.
  The name of a thread on it is a mention, and opens that thread where it stood then. Of several taken together each has its own.
  In a channel, and where it calls the reader by name, it stands whole: named and pictured by its writer (`authorName`,
  `writerMachine` in `web/src/store.ts`), a new block for a new writer, with the thread it came from. The queue
  (`from.writer`), alerts and Search have it too. Talk does not say it aloud: it is no answer to the person.
- Messages from before this keep the chat's own machine.
- `src/links.ts` reads the same marks, so an envelope counts as a contact of both threads.
