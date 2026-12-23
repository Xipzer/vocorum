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
4. Use a strictly increasing safe integer `seq` per epoch. A repeated or
   older report is ignored. A malformed report is rejected as a whole. A 409
   requires a fresh hello and a complete report. After 35 seconds without an
   accepted renewal, or on gateway disconnect, the hub retires that epoch.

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

## Reading

The hub resolves each thread's machine independently and applies the usual
thread visibility check. Readers receive `activity: { working, workers, source }`.
`agent` is an execution report, `stale` means the reporter was lost, and
`signals` is the compatibility path using the local execution journal, live
detail transitions, recent steps and typing. `activity.ended: { how, at }`
is how the last run ended. Without it nobody knows. Missing `activity` denotes
an older hub. A queued message alone is not a running execution. A waiting thread may
still have a running worker. Keep the question available. When a producer loses
its lease, do not resurrect old work from cached reasoning or an old clock.

Delivery and work are separate facts: this feed does not acknowledge a prompt
or authorise interruption, and the absence of a live view is not a receipt.
