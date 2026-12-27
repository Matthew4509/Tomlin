# Subagents: other staff who take a task for a chat
Place: Settings > Chat permissions

Subagents (also called helpers): the model writing a chat's answer (the lead) gives a task in words to another hire, whose model works on it on its own PC, and gets back only its answer. Ask in your message: "give the research to your subagents".

## Who can help
Any hire on a chat model except the chat's own, whose PC answers now; on this PC, only one whose model is already loaded beside the lead's. A subagent does not see the chat, so the task must say all it needs. It answers in under about 600 words. Test its tools, on the Models page, also marks a model Good helper or Not a helper.

## Limits
At most 3 subagents for one chat at a time, one on each PC (the next for a busy PC waits). A task stops after 15 minutes. A subagent has no tools except web search and page reading, when the chat has Web on and the lead asks.

## Web tasks need context
A subagent on a linked PC is first given a context of 32,768 tokens if that PC has ticked Allow host to test and change model run settings; at 8,192, pages fill it and it may give no answer (see the card on context).

## Asked first, or not
Place: Settings > Chat permissions
Chat permissions, Subagent: Never, Look only (one card for tasks asked together, where you can choose another subagent), Ask each time, or Allowed. Wait for a quick helper: the answer waits up to 1 minute for a loaded, free one.

## The lead keeps going
The lead does not wait. A subagent works on after the answer; its answer comes into the chat as its own line, and the lead answers again, short, with what it found. Subagents (n) in the chat's top bar lists each task, with Stop.

## Good subagent PCs
Measured 27 Dec 2026: a 20B on a 12 GB graphics card read pages in seconds; a 4B on a PC with no graphics card took 1 to 2 minutes a page and ran out of time. Keep such a PC for short tasks.
