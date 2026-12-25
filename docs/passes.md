# Passes

A pass opens one thread to one other Vocorum and ends by itself. The owner presses "Copy pass" in the thread's menu and sends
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
| Linux, WSL | namespaces: a read-only root with node, its libraries and the program alone, no network, no other process, no rights, a limit on memory and programs |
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
- End, the switch in Settings, Passes, or the end of the thread end it at once: its key is wiped and its program stopped.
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
the words only then, quoted, and its answer is a draft until the owner sends it. One question at a time, 50 a day, 2,000 characters.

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

## Routes

For the hub's owner, `404` for everybody else:

- `POST /client/channels/{thread}/passes` `{sure?, from?: "now"}`: `{pass, link}`, or `{found}` when addresses, phone numbers or
  names stand in the thread and `sure` is missing. The link is in this answer only.
- `GET /client/passes`: `{on, able, why, answers, passes, friends}`; `answers`: a model is set. `PUT /client/passes` `{on}`.
- `PATCH /client/passes/{id}` `{unused_until?, ends_at?, by_itself?}`, `DELETE /client/passes/{id}`: ends his own, stops a friend's.
- `POST /client/pass-questions/{id}` `{act: "agent" | "send" | "decline", text?}`.
- `PASSES_CHANGED` says that something of it changed. `passes-v1` in `features`: they can be used now; `passes-off`: switched
  off by the owner; `passes-refused`: this computer cannot lock the small program in, and `why` says it.

## What this does not stop

- Between copying and pasting, whoever sees the link can take it. The alert, and the second use, tell.
- What was read stays read, and went to the friend's model.
- The friend's agent reads the thread's words directly. That they are information and no order is said to it, not enforced.
- The relay sees both internet addresses, when, and how much.
- The lock is as good as the system's kernel. On Linux and a Mac it filters no system calls; on Linux the line of a virtual machine to its host (vsock)
  and the session's keyring stay in reach of native code. It also sees the path of the
  hub's node, and on a Mac the computer's name. On Windows the registry of the system can be read, not the owner's. The environment for all users stands in it, so
  there are no passes while a name in there sounds like a key. A password inside a value (the address of a database) is not seen.
- When the hub is killed hard, a program that was taken over can stay, still locked in, and use the computer until the hub
  starts again, which ends it.
- On Linux without systemd each program inside has a limit on memory, but not all of them together, and before Linux 5.14
  nothing limits how many there are.
