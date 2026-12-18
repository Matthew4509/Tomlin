# The Bridge and git marks
Place: Home > Bridge

The Bridge is the part of TOMLIN that lists the project folders on this PC: their local copies (Run local copy, Stop), git marks, a built-in audit, Hosted live lights and the tokens your AI tools used on each. Open it with Bridge under Developer notes on Home. It runs inside TOMLIN, on this PC only.

## What the git marks mean
Git keeps a saved history of a project; a copy on GitHub (or another host) is its backup. Each project row has one mark:
- ● Backed up: everything saved is on the backup copy.
- ▲ unsaved: files changed since the last save. Commit them, then push.
- ▲ not pushed: saved here but not on the backup copy yet. Push.
- ▲ Only on this PC: no backup copy at all. Make an empty repository on GitHub, link it, then push.
- ○ No git: no history and no backup. Fine for scratch folders.

## The git window
Press a mark for the project's git window: the state it is in, See what changed (every changed file since the last save, line by line, green new and red gone), and under What to do the exact commands to copy into a terminal (… menu, Open terminal here). The Git count in the bar at the bottom lists every project waiting for a save or push.

## Usual mistakes
- The Bridge only reads git: it never commits, pushes or changes a folder. You run the commands yourself.
- A project not on the list: add its folder on the Bridge's Folders page.
- A Start with a hire line goes to one of your staff, who answers from the words sent and does not open the project's folder.
