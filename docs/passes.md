# Passes

A pass opens one thread to one other Vocorum and ends by itself. The owner presses "Copy Pass" in the thread's menu and sends
the link to a friend; the friend writes "go talk to this one" with it to an agent of theirs. That agent can then read that thread and
ask about it. Nothing else is opened, and nobody needs an account, a port or a network in common.

Off unless the config names the relays a pass may go over, and only on a computer whose lock was proven:

```json
{ "passes": { "relays": ["https://relay.example.com"] } }
```

## The way between two hubs

Both hubs dial out to a relay, which passes sealed bytes on. What a stranger sends is read by a small program of its own
(`src/pass-door`), locked in by the system (`src/pass-lock.ts`): no file of the owner, no other program, no network at all. Its
bytes go through the hub (`src/pass-road.ts`), which carries them to the one relay of that pass and nowhere else. The program
runs only while a pass lives, one for each, with a key of its own. It decides nothing: every question goes to the hub.

| System | Lock |
|---|---|
| Linux, WSL | namespaces: a read-only root with node, its libraries and the program alone, no network, no other process, no rights, a limit on memory and programs. A filter refuses every socket, a second program and the keyring |
| Linux that lets nobody make namespaces (Ubuntu since 24.04) | Landlock: it reads node, its libraries and the program alone, and writes nothing. The same filter refuses also signals to other programs and changing the rights of a file |
| macOS | `sandbox-exec`: all denied but reading node, its libraries and the program; it can start no other. The hub looks at its memory every 5 seconds, and ends it above half a GB. |
| Windows | an app container without the network, new for each start, with a token in which the owner counts for nothing; one process |

A hub that runs as root offers none. At each start the hub runs a program that tries to get out of the lock. If anything gets
through, or an attempt shows nothing, it offers no passes and takes none, and Settings, Passes says why. A changed node or system is
tried again before the program starts.

## A pass

- The link holds a key, a secret used once, the minute it was made in, and the relay. No name. It is no web address.
- Unused it ends after a day, used a day after its first use. Change moves that: a day unused at most, 30 days from the first use.
- It belongs to the first Vocorum that uses it. From then on that one is known by its key. A second one with the same link within
  that first day ends the pass, as nobody can say which was meant.
- The owner is told when it is taken, by the name the other Vocorum gives itself, which is no proof.
- End, the switch in Settings, Passes, or the end of the thread end it at once: nothing is read, asked or answered by it any more.
- The Vocorum that used it hears so when it asks, and it asks once an hour, and at its start. Until then, a day at most, the ended pass
  keeps its key and its program, and says that one word to that one Vocorum. Then the key is wiped and the program stopped; with the
  switch at once. A lent model has no last day: when two weeks of asking reached nobody, it is over at the friend's.
- `passes.db` is in no backup and no copy, and a restore deletes the one that is there: a hub put back has no pass, so none that
  ended comes alive again. Of a friend's thread only its name is kept elsewhere, so an old message still says whose it was;
  it goes with the last message that shows it.

The link is copied with two sentences for a person, and they go out with it. The friend's hub takes the link out of the message before anything is checked, kept or passed on, and puts `<#number>` there: a
number of its own that stands for the thread. It follows only relays its own config names. Used on the hub that made it, a link is
simply that thread.

## Reading and asking

The friend's agent uses what it has for other threads (`thread-reading.md`, `questions.md`) with that number, in the chat where the
link was pasted. A `kimaki send` to it is a question, and the answer comes back by itself. Reading gives the words, plain cards and file names; keys are covered. The friend's hub builds every message anew from
named fields, without invisible characters, as it could hold anything, and says first that these are somebody else's words.

A question to the owner is no message. It waits in `passes.db`, where no agent, search or transcript sees it, and stands at the
thread's end in the app, whole and as plain text. The owner lets an agent answer, answers in person, or does not. The agent gets
the words only then, quoted, and its answer is a draft until the owner sends it.
The draft stands in the thread, as all an agent writes. So **no pass reads that stretch of the thread, then or later**: from the moment the question
is laid until the agent rests and the answer was sent or declined (`src/pass-drafts.ts`). What else is said there meanwhile is left out too.
The friend gets the answer that was sent, and nothing else of it. One question at a time, 50 a day, 2,000 characters.

### Answers by itself

With a model in the config the owner can let a pass answer by itself (Change, off at first):

```json
{ "passes": { "relays": ["https://relay.example.com"], "answers": { "url": "http://127.0.0.1:8080/v1", "model": "local", "keyFile": "/path/to/model-key" } } }
```

`src/pass-answers.ts` sends one request for each question: the thread as the friend may read it himself, the last six answers of
this pass, and the question. It describes no tool, and nothing in the reply is done: it is text that is covered as everything else and sent.
So no trick in a question can get at more than the friend has already. No working agent hears of it and nobody is called. What
was said stands in one line in the thread. What the thread does not say, and anything somebody wants done or promised, waits for the
owner as above; so does a question when the model cannot be reached. One at a time for the whole hub.

The model can still say something wrong. A model of one's own is meant: whether an account with a provider may answer
somebody else is that provider's to say. After six questions of one chat without a person there, its agent is asked to wait.

## A model lent

`config.passes.model` names a model of the owner's own that he may lend: `{url, model, name, keyFile, counts?, minutes?, quiet?, tokens?, is?}`,
an OpenAI-compatible server that counts its requests under `/metrics`. Without it nothing here exists. Settings, Passes then has
"Lend …": it copies a pass to the model, one for each friend. Pasted in any chat of the friend's, it becomes words, and his own hub
offers the model to his agents at an address of its own. It lasts until one of the two ends it; unused, a day.

- **The owner's work goes first.** The server's counters are read every 5 seconds: a friend is served only after 60 seconds in which
  nobody else used the model, and while one is served they are read four times a second. When anything else runs or waits, the friend's
  request is ended at once. A server that can't be read counts as busy, and so
  does one that has another model loaded, if `is` names words of its `/models`. One request at a time over all friends.
- **30 minutes a day for each pass**, by this computer's clock; what runs is ended at the last one.
- **What is asked and answered is kept nowhere** and stands in no log: of each day the milliseconds, the requests and the tokens.
- **A new request is built** from the messages' words, the tools' names and fields, `tool_choice`, `temperature`, `top_p`, `max_tokens`
  (at most 8,000), of 100,000 tokens together (`tokens`; under 40,000 no pass is made, as an agent could do nothing with it). No other field, no picture, no address and no pattern goes on. Before everything stands a line of that pass's own:
  a server is quicker with a beginning it has read before, and one friend could learn from it what another one wrote.
- **Nothing runs here for a friend.** A tool the model asks for is text; his own agent runs it on his own computer.
- The friend's texts and the answers cross the owner's computer in the open, and the model's server sees them.
- `GET /hub/lent`, for the friend's own bots: `{models: [{id, name, path, key, tokens}]}`; none for a computer with less than full trust.
  `path` (`/hub/lent/{id}/v1`) has `models` and `chat/completions`; `key` opens these two and nothing else. Busy is `503` with
  `retry-after`, too long `413`, the day used up or ten minutes at one answer `400`. Several requests at once
  go one after the other.
  A bot that says `lent-models` in its hello gets the gateway event `LENT_CHANGED`, empty, when that list is another one: it reads it again.

## Routes

For the hub's owner, `404` for everybody else:

- `POST /client/channels/{thread}/passes` `{sure?, from?: "now"}`: `{pass, link}`, or `{found}` when addresses, phone numbers or
  names stand in the thread and `sure` is missing. The link is in this answer only.
- `GET /client/passes`: `{on, able, why, answers, passes, friends}`; `answers`: a model is set. `PUT /client/passes` `{on}`.
- `POST /client/passes/model`: `{pass, link, text}`, a pass to the model that is lent. `lends` in `GET /client/passes`: its name and minutes.
- `PATCH /client/passes/{id}` `{unused_until?, ends_at?, by_itself?}`, `DELETE /client/passes/{id}`: ends his own, stops a friend's.
- `POST /client/pass-questions/{id}` `{act: "agent" | "send" | "decline", text?}`.
- `PASSES_CHANGED` says that something of it changed. `passes-v1` in `features`: they can be used now; `passes-off`: switched
  off by the owner; `passes-refused`: this computer cannot lock the small program in, and `why` says it.

## What this does not stop

- Between copying and pasting, whoever sees the link can take it. The alert, and the second use, tell.
- What was read stays read, and went to the friend's model.
- The friend's agent reads the thread's words directly. That they are information and no order is said to it, not enforced.
- The relay sees both internet addresses, the two keys made for this one pass, when, and how much.
- The lock is as good as the system's kernel. On a Mac it filters no system calls, nor on a Linux without perl,
  where the line of a virtual machine to its host (vsock) and the session's keyring stay in reach of native code. It also sees the path of the
  hub's node, and on a Mac the computer's name. On Windows the registry of the system can be read, not the owner's. The environment for all users stands in it, so
  there are no passes while a name in there sounds like a key. A password inside a value (the address of a database) is not seen.
- When the hub is killed hard, a program that was taken over can stay, still locked in, and use the computer until the hub
  starts again, which ends it.
- On Linux without systemd each program inside has a limit on memory, but not all of them together, and before Linux 5.14
  nothing limits how many there are.
