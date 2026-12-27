# MCP servers
Place: Settings > MCP servers

An MCP server is a program on this PC that offers tools to a hire's chat, such as Blender's add-on server. A chat starts it on the first call to one of its tools and stops it when the answer ends. The Manager's own chat has no MCP tools.

## Add a server
1. Open Settings, MCP servers.
2. Under Add a server, type its name, program, arguments (one a line), environment lines and working folder. Fill in for Blender fills these in for mcp-for-blender.
3. Press Add server.
4. Press Test: it starts the server, lists its tools and stops it. A server is offered to chats only when it is On and its last Test worked.
5. Its tools start ticked, except those that reach outside this PC. Untick any a chat should not use.
6. A tool that can change things, but runs no code, has a tick: Runs without a card when MCP tools is Allowed. A tool that runs code always gets a card.

## Tick the server for a hire
Place: Settings > All staff
1. Open Settings, All staff.
2. Press Edit staff on a hire.
3. Under MCP servers, tick the server (none are ticked at first).

## Let a chat use the tools
Place: Settings > Chat permissions
1. Open Settings, Chat permissions.
2. Set MCP tools: it starts at Never.
3. Each call of a tool that runs code, or that can change things, is asked on a card, with its arguments shown whole, unless it was let run without a card.

## Linked PCs
1. On the PC the server runs on, turn on Offer to linked PCs.
2. On the other PC, tick the server for a hire in its own Edit staff.
Its chats then use the server's ticked tools, run on the first PC, and each call is noted in that PC's log. A server run for a linked PC keeps running until it has had no call for 2 minutes.
