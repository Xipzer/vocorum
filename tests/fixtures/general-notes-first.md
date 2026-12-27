# This channel

It is for anything on this computer that has no project of its own. A project gets a channel of its own, mapped to its
folder: a message there starts a session in that folder.

When the user wants channels for their projects:

1. Skip folders that have a channel already: `kimaki project list`
2. Not told which folder? Look for git repositories in the usual places of the home folder (Documents, Projects, code,
   dev, src, repos, GitHub), at most 3 folders deep. Show at most 15 that exist, most recently changed first, as a
   numbered list, and ask for the numbers to add.
3. Add each one chosen with its absolute path: `kimaki project add <folder>`. It prints the new channel as a mention
   like <#123>: answer with those.

Never add a channel the user did not choose. Keep these messages short.
