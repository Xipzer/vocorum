# Thread activity

A reader needs to know **whether** a thread is working even when it is not
watching **what** the thread is doing. The small fact travels with the session
summary in `/client/overview` and `SESSION_STATE`. The larger tool and reasoning
stream remains limited to interested windows. Opening a thread is not a request
to start working.

## Reporting from a bot

1. After connecting to the gateway, include `activity-v1` in the usual
   `/hub/hello` features. Only enable reporting if the answer accepts it and
   provides `activityEpoch`. This value identifies the current producer session.
2. Send `PUT /hub/activity` using the same bot identity with this body:

```json
{
  "epoch": "from-the-hello",
  "seq": 1,
  "threads": [
    {"id": "101", "running": true, "workers": false, "waiting": false},
    {"id": "102", "running": false, "workers": true, "waiting": false}
  ]
}
```

3. The set is complete for this machine. Send after initial reconciliation,
   on changes and every ten seconds. Omission from a newer complete set ends
   earlier activity. Do not send a partial set during recovery. `running`
   refers to the root, `workers` to running children, `waiting` to a pending
   interaction. `startedAt` is optional, in epoch milliseconds, only if the
   actual execution start is known. Do not substitute a message timestamp.
   `background` is optional: how many shells and subagents go on by themselves
   ([thread-background.md](thread-background.md), also for `endsFrom` and `endsAt`
   beside it). List a thread for it also when nothing else runs there. Only to a
   hub that answered with `thread-background`.
4. Use a strictly increasing safe integer `seq` per epoch. A repeated or
   older report is ignored. A malformed report is rejected as a whole. A 409
   requires a fresh hello and a complete report. A lost gateway connection
   retires the epoch at once.

5. `ended` is optional: how the last run of a thread ended, for threads that
   run nothing now.

```json
"ended": [{"id": "101", "how": "finished", "at": 1798044123456}]
```

   `finished`; `stopped` by somebody (a person, or an agent for them); `failed`; `waiting`: it ended with a
   question that is still open. `at` is when it ended. Put it in the very report
   in which the thread stops running, and repeat it in the reports of the next
   minutes, so that a lost report or a restarted hub does not lose it. **Leave
   out what you do not know** (the end was missed, a restart cut the run, a newer
   message replaced it): a wrong tick is worse than none. A word the hub does
   not know is ignored.

6. `now` is optional, for a hub that answered with `agent-now-v1`: what a thread's next step runs on, and how full
   its context is.

```json
"now": [{"id": "101", "model": "anthropic/claude-opus-5-5", "effort": "high", "context": 31, "at": 1798044123456}]
```

   `context` is in whole percent of that model's window; `null` when it was made smaller and not measured since;
   left out where it is not known (of the same model, the chat's last number then stands). `at` is when that was so. Name the threads where one of these changed, and after a
   new hello all that run. An entry is a state: repeat it until a report that held it was answered, and a newer one
   replaces it. Without `now` the hub reads the same from the lines the bot writes into the chat. Of the two the newer
   word counts, but the end of a run names the model that one ran on and changes nothing chosen before.

## Reading

The hub resolves each thread's machine independently and applies the usual
thread visibility check. Readers receive `activity: { working, workers, source }`.
`agent` is an execution report, `stale` means the reporter was lost, and
`signals` is the compatibility path using the local execution journal, live
detail transitions, recent steps and typing. `activity.ended: { how, at }`
is how the last run ended. Without it nobody knows. Missing `activity` denotes
an older hub. A queued message alone is not a running execution. A waiting thread may
still have a running worker. Keep the question available.

**What goes on beside it.** `activity.background` is how many shells and subagents its agent
left running. Where it is known how long they take, `activity.endsFrom` and `activity.endsAt`
stand beside it, in milliseconds: since when the one that ends last goes on, and when it is
expected to end. The hub takes the last of what the computer reported and of the thread's
running job cards (`ends_at` in [live-jobs.md](live-jobs.md)), so no reader has to ask for the cards.

- **Whose clock:** both times are of that one thing and by one clock. Of a job card it is the hub's,
  of what an agent said it is its computer's own. Take the whole time from the two alone, and
  how far it is as with a run ([working-clock.md](working-clock.md)). Which of a card and an agent's word ends
  last is found as if both clocks agreed: a wrong one can choose the other pair, never mix the two.
- **When it is sent:** a pace is worked out anew with every report of a job, and its end stands until it is off by
  more than a step of what is said of it. The thread is told when the pair changes, not with every report.
- **To whom:** those who may read the thread's history. Others who see the thread get `background` alone.

**A silent computer.** Whatever cut it off (a slow line, its bot starting again,
a restart of the hub), its last word stands, counted from when it was heard:

| Silence | Shown |
|---|---|
| up to 35 s | as it said |
| 35 to 120 s | still as it said; `activity.quietAt` is until when a run's time is sure, and a reader holds the time there |
| longer | `source: "stale"`, and `outOfReach: true` for a thread that worked, or whose background work went on: nobody knows, which is not the same as stopped. `last` says which of the two it was (`busy`, `background`) and when its computer was last heard; one that had asked something stays `waiting` until somebody writes there |

A new complete report replaces all of it at once, also one that says nothing
runs. Nothing else brings old work back, neither cached reasoning nor an old
clock. What may be done with the computer (queue, stop) goes by its connection
and not by this.

Delivery and work are separate facts: this feed does not acknowledge a prompt
or authorise interruption, and the absence of a live view is not a receipt.
