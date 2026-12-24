# Update a Vocorum you changed, with an agent

The **Update now** button installs new versions for you ([Update](install.md#update)). It
leaves a copy alone when you changed its files or added your own commits. For that copy,
give the task below to an agent on the hub computer. It takes over the newest version, keeps
your changes, tests both together and only then restarts your hub.

It asks you before the restart, and when the new version and your change want different things.

## The task

Copy this to your agent. If your copy is not in `~/vocorum`, change the first line.

```text
Update my Vocorum hub in ~/vocorum to the newest published version and keep my own changes.
Follow docs/update-with-an-agent.md in that folder, step by step.
Ask me before you restart the hub, and before you drop or rewrite any change of mine.
```

## For the agent

Work in the folder the hub runs from. Its data is somewhere else (`~/.vocorum`): never edit,
move or print anything in there. `vocorum` is the hub's command; from the folder,
`node bin/vocorum.js` does the same. Where `pnpm` is missing, this finds it the way the hub does:

```bash
export PATH="$(node -e "import('./bin/pnpm.mjs').then((m) => console.log(m.pnpmPath(process.cwd())))")"
```

**1. Look first.** Nothing changes yet.

```bash
git status --short
git branch --show-current
NEW=$(vocorum update --signed-commit) && echo "$NEW"
git log --oneline "$NEW"..HEAD          # the person's own commits
git log --oneline HEAD.."$NEW"          # what is new
```

`--signed-commit` fetches, checks the publisher's signature and prints the one commit to work with.
Read, merge and run nothing else from the page Vocorum came from. If it says "nothing newer", say so
and stop. If it refuses, tell the person its sentence and stop: that is not yours to work around.
If it says "Not checked", nothing is signed there yet; tell the person that too, and go on.
A version from before this command does not know it, and `$NEW` holds a sentence instead of one id of 40
characters: then `git fetch origin` once and use `NEW=$(git rev-parse origin/main)`. Say that nobody has
checked that one.

If `git remote get-url origin` is a fork of the person's own and nothing newer is found, look whether the fork
has a branch `signed`: it is a copy that nobody renews. Tell the person to delete it there, or to put their own
keys (or `null`) into `src/update-trust.ts`. Change neither without their word.

Nothing in the first and third list: there is nothing to keep, so run `vocorum update` and stop here.

**2. Save the changes that are not in a commit.** Say in the message what they do. Leave out
files with keys or passwords, and tell the person about them.

```bash
git add <the changed files>
git commit -m "My changes: <what they do>"
```

**3. Bring both together beside the hub, not under it.** The running hub keeps its files.

```bash
git worktree add -b with-newest ../vocorum-next HEAD
cd ../vocorum-next
git merge "$NEW"
```

If git refuses because the histories are unrelated, Vocorum began its history anew. Then the person's
commits are put on the new one instead, and the same rules hold for a conflict:

```bash
git rebase --onto "$NEW" "$(git merge-base --fork-point origin/main HEAD)"
```

On a conflict, read both sides and keep what each was for. If they cannot both stay, ask the
person which one wins. Never settle a whole file with "ours" or "theirs".

**4. Test it there.**

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test <the test files that belong to the changed files>
pnpm build
```

If the merge touched `pnpm-lock.yaml`, take the lock file of `$NEW` and run
`pnpm install` once. A test that fails: run it on `$NEW` alone too. If it passes there,
the person's change needs work. Fix that, or stop and say what is wrong.

**5. Say what you found, and ask.** What is new, which changes were kept and how, what the
tests said, and that the hub will be away for a few seconds. Wait for a yes.

**6. Back up, switch, restart.** In the hub's own folder:

```bash
vocorum backup ~/vocorum-before-update-<date>
git rev-parse HEAD              # note it: the version to go back to
git merge --ff-only with-newest
pnpm install --frozen-lockfile
pnpm build
vocorum restart
vocorum doctor
```

An agent that talks to the person through this hub is cut off for those seconds and comes back
by itself.

**7. Clean up and report.**

```bash
git worktree remove ../vocorum-next
git branch -d with-newest
```

Tell the person which version runs now, what `vocorum doctor` said, and where the backup is.

## If it does not start

`vocorum doctor` names what is wrong, and the reason is at the end of `~/.vocorum/hub.log`.
To go back, put the old version and the backup back together: a newer version may have changed
the database, and an older one cannot be trusted with it. What was written after the backup is
lost, so ask the person first.

```bash
vocorum uninstall --yes         # stops the hub and removes its service; its data stays
git reset --keep <the version you noted>
pnpm install --frozen-lockfile
pnpm build
vocorum restore <the backup folder> --replace
vocorum setup
```

`restore` moves the current data aside and names the folder it is in.

The person's changes are still in the branch `with-newest`, unless it was removed.
