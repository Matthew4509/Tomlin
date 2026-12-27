# API
Place: Settings > API

API makes keys (tokens) so an app, script or program of your own on this PC can talk to TOMLIN's staff, models and PCs: connect an app, or build an integration, through TOMLIN's endpoints. It also lists the calls apps made.

## Make a key
Place: Settings > API > Make a key
1. Open Settings, API.
2. Press Make a key and type the app's name.
3. Tick what it may do: Tick all recommended, or open Advanced for what changes or deletes things or runs work on your PCs.
4. Pick the PCs it may use, how many days it lasts (Never expires is not recommended), calls a minute, and how long a model sits unused before it is freed.
5. Press Make the key. Copy it now: it is shown once. Then press I have copied it.

## Build an app
Place: Settings > API > Build an app
Build an app that connects to TOMLIN has Copy the prompt: paste it into Claude and say what the app should do. The prompt holds no key.

## See what apps did
Place: Settings > API > Calls
Calls lists when, which app, what and the answer. Show all shows every call.

## Usual mistakes
- A lost key cannot be shown again: Remove it under Keys and make a new one.
- A PC linked with a guest pass is never listed: a guest link carries no app calls.

## Apps that send tools
Place: Settings > API
An app that sends its own tools to POST /v1/chat/completions gets the model as it is: TOMLIN does none of a chat's tool work for it.
- Your app runs the tools. TOMLIN shows no cards for them.
- A broken call comes back as it came, not asked again with the reason.
- Qwen 3.5 and later can be slower with tools here than in a chat.
- A /v1 ask never uses the MCP servers.
- A model started without its own chat template cannot take tools.
