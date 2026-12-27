# Context size, room for web pages, and what tools cost
Place: Chat > Model settings > Context

The context is how much a model can hold at once: the chat so far, pages it read, files, and its tools, counted in tokens. When it is full, the oldest parts are folded or squeezed, so a model seems to forget. A bigger Context needs more memory and is a little slower.

## Change it
Place: Chat > Model settings > Context
In the chat's gear beside Connect, pick a Context. A model on a linked PC: its card under Linked PCs.

## Web pages need room
Each page read takes room. With Web on, TOMLIN first gives the model a context of 32,768 tokens: a model on this PC is started again with it (your saved setting does not change); a model on a linked PC is asked to run at it if that PC has ticked Allow host to test and change model run settings (on that PC, This PC, Sharing and cluster permissions). A subagent given a web task gets the same. At 8,192 tokens pages fill it after a page or two, and an answer may stop or come back empty.

## What tools cost
A model that may use tools is sent what each tool does at the start of its prompt: about 960 tokens for the file tools and the picture tool (every hire on a model of 4B or more), about 1,350 with Web on. Subagents, MCP servers and the screen, git and notes tools add more, only when on. It is read once a chat, then kept. Measured 27 Dec 2026 with answers of about 900 tokens: writing was no slower with tools offered, and the first word came about half a second later. So a slow chat is rarely the tools: see the card on slow models.
