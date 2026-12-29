# TOMLIN: run local LLMs on your own PCs

**Chat, picture and video models on your own Windows PCs. No cloud, no account, no subscription.**

TOMLIN runs AI models on the PCs you already have, gives them names and jobs as your AI staff, and links the PCs in your
home so they work together. Your chats, projects and models stay on your PCs.

[Download](https://github.com/Matthew4509/Tomlin/releases) · [Source](https://github.com/Matthew4509/Tomlin) · [Report an issue](https://github.com/Matthew4509/Tomlin/issues)

> **Note:** TOMLIN 2.3.17 is estimated 10%-50% faster for some models on our hardware, see [below](#then-and-now-the-same-models-on-the-same-pc-measured-again) for chart of models and toks.

> **MCP tools beta edition.** MCP tools (Blender and other MCP servers, new in 2.4.0) are still in beta: try them on a
> copy of your work first, and keep your own backups of anything they change.

<img src="screenshots/home.webp" width="860" alt="TOMLIN's Home: staff on the left, the PCs they work on, and Lets create a project">

## 2.4.x: your other PCs become helpers

<img src="screenshots/edit/helpers-uphill.webp" width="860" alt="A big tired beige PC tower labelled DeepSeek climbs a green hill, carried and pushed by four small cheerful PCs labelled Qwen 4">

In 2.4.x a model on one PC can use your other PCs as helpers (sub agents) to handle tasks for it. The model writing the
answer hands a task in words to a hire on another PC, that PC's model does it, and only the answer comes back. That
unused PC in the corner just became useful.

<table>
<tr><th width="25%">Helper task</th><th width="40%">What happens</th><th width="35%">Example</th></tr>
<tr><td><b>Take a side task</b></td><td>The lead model hands one task in words to a hire on another PC and gets back only that answer.</td><td>"Summarise these notes" goes to a small model on a spare PC while the big model keeps writing.</td></tr>
<tr><td><b>Read the web</b></td><td>A helper reads and sums up web pages with the web's read tools, so the pages never fill the lead's context.</td><td>Three pages read on one PC and handed back as one short summary.</td></tr>
<tr><td><b>Work at the same time</b></td><td>Up to 3 helpers work for one chat at once, one on each PC; the next one for a busy PC waits its turn.</td><td>Two questions answered on two PCs while a third PC loads its model.</td></tr>
<tr><td><b>Draw a picture</b></td><td>The artist hire draws on the PC its picture model lives on, and the picture comes back to the gallery here.</td><td>The picture above, drawn on a linked HP Z820 with an RTX 3060.</td></tr>
<tr><td><b>Edit a picture</b></td><td>A model that takes reference pictures changes what you ask and keeps the rest. See <a href="#picture-editing-before-and-after">Picture editing</a>.</td><td>Fixing the misspelt word on the tower in the picture above.</td></tr>
</table>

## Picture editing: before and after

The first picture spelt the word on the tower "DeepSeck". The picture went onto a character card as its reference
picture, and Qwen-Image-Edit 2511 was asked to change the words and keep everything else. Both were drawn on a linked HP
Z820 (RTX 3060, 12 GB) at 1344×768.

<table>
<tr><th width="50%">Before</th><th width="50%">After</th></tr>
<tr><td><img src="screenshots/edit/deepseek-before.webp" alt="Before: the beige tower reads DeepSeck, and the small PCs' labels are hard to read"></td><td><img src="screenshots/edit/deepseek-after.webp" alt="After: the front of the tower reads DeepSeek and each small PC reads Qwen 4"></td></tr>
<tr><td><b>Model:</b> Qwen-Image 2.1 Turbo, 8 steps<br><b>Prompt:</b> A big old beige desktop PC tower with the word "DeepSeek" in large bold letters on its side, running up a steep green hill on little cartoon legs, exhausted and sweating, tongue out, moving very slowly. Behind it, four small cheerful mini PCs, each with "Qwen 4" written on its front, push it up the hill and carry its bags. Bright, friendly cartoon, warm sunset sky, clear lettering, wide scene.</td><td><b>Model:</b> Qwen-Image-Edit 2511, 28 steps, 23 minutes<br><b>Prompt:</b> Edit the picture of @DeepSeek tower: change the word on the side of the big beige PC tower to "DeepSeek", spelled D-e-e-p-S-e-e-k, and change the words on the front of each small PC to "Qwen 4". Keep everything else exactly the same: the hill, the sky, the characters, the colours and the composition.</td></tr>
</table>

The edit fixed the front of the tower and all four small PCs. It also wrote a second, slightly misspelt "DeepSeek" on
the tower's side panel: read the words back before you use a picture.

## What it does

- **Chat models (LLMs).** Search and download any GGUF model (the usual file type for models you run yourself) from
  Hugging Face inside the app, or use the ones already in LM Studio or Ollama. They run on the processor or the graphics
  card (NVIDIA, AMD or Intel). A guide says which models fit each PC, and the **Auto test** finds the fastest settings
  for your hardware.
- **AI staff.** Hire people with a name, a look and a role, each on the model and PC you choose: Coder, Writer, Project
  manager, Graphic designer, Artist, Videographer, Agent, or a plain chat with no role. You choose what each one may read,
  save and search. Move a hire to another PC; a model that will not fit there is refused, with why. **Agents** work alone
  on a timer or a trigger, with only the tools you approve, and write a report.
- **Projects.** A name, a description and a one-paragraph prompt: it is planned in steps and your staff work through them
  on the PCs that are free. **Run and check** then starts the project, runs its tests, tries two rounds of repairs, and
  says what is still wrong.
- **Pictures, video and voice.** An Artist draws what you type, with a style (Photo, Cinematic, Anime, Watercolour and
  more), drafts to choose from, and a gallery. **Character sets** keep a character's look: write `@Name` and the same
  words and reference pictures go in every time. A Videographer makes clips of up to 5 seconds with the Wan models, and a
  **shot list** joins them into a longer video (slow: one 3-second clip took 84 minutes on a 5 GB card, 11 on a 12 GB
  RTX 3060). Each clip or shot can take a camera move (still, pan, push in, pull out, orbit, tilt, handheld), and a shot
  can start from a character's own pictures. Voice-overs are read aloud on the processor. Chat models that can see read pictures and scanned pages.
  Picture prompts that sexualise anyone under 18, or real people, are refused.
- **Tools and MCP.** Staff can read, save and edit files in the folders you allow, search the web when you turn Web on,
  and hand parts of a task to helpers on your other PCs. Add any MCP server in Settings (Blender, for one): you tick
  which of its tools a hire may use, and a card asks before a call that changes something. A model on a linked PC calls
  this PC's tools, and a model that can see is shown the pictures a tool sends back. See
  [Tools: which models can use them](#tools-which-models-can-use-them).
- **Your PCs, working together.** Link the other PCs in your home, boot a spare PC with no disk from a USB stick, copy
  models between them, and run a model too big for one PC across several. See [Linking your PCs](#linking-your-pcs).
- **Backups** of your data before every update, restore points, and project copies on your other PCs (off until you turn them on). See
  [Backups](#backups-what-tomlin-backs-up-and-what-it-does-not).
- **The Bridge** (built in): your project folders, local copies, audits, backups and live sites in one place. An audit
  reports only the checks it ran; a clean one is not proof a site is safe.
- **The office** (a small game). Your staff as little people at their desks; the tokens they write buy treats and
  furniture. It changes nothing about how they work.
- **Also:** an app lock, Connect Claude (a prompt for Claude Code to manage your PCs; it holds no PIN), Day / Night / Auto
  look, Start with Windows, an icon by the clock, and a local API (below). **Load early** loads the last chat model
  while TOMLIN waits, so the first answer comes sooner: on for a stick or Debian node, off on Windows until you tick it.

## Screenshots

From a fresh install with made-up staff; the pictures are the samples further down.

<table>
<tr>
<td width="50%"><img src="screenshots/hire-artist.webp" alt="Hire staff: picking a picture model, each with how it fits this PC's graphics card"><br><b>Hire staff.</b> Every model says whether it fits this PC's card, and why not.</td>
<td width="50%"><img src="screenshots/character-set.webp" alt="A character card: name, the words that describe it, words to leave out, and its reference pictures"><br><b>Character sets.</b> A card's words and reference pictures, used by <code>@Ember</code>.</td>
</tr>
<tr>
<td><img src="screenshots/pictures.webp" alt="The Images window: a picture with Save to project and Draw again, and the gallery below"><br><b>Pictures.</b> The gallery, with drafts, videos and voice on their own shelves.</td>
<td><img src="screenshots/hire-videographer.webp" alt="Hiring a Videographer: the Wan video models, each with the graphics memory it needs"><br><b>Video.</b> The Wan models, and the graphics memory each needs.</td>
</tr>
<tr>
<td><img src="screenshots/network.webp" alt="The Network page: this PC, Add a node, and the drives that keep models and backups"><br><b>Network.</b> This PC, the PCs it links to, and where backups go.</td>
<td><img src="public/help-linked.webp" alt="Two linked PCs: memory in use, backup disk, and the models one lets others use"><br><b>Linked PCs.</b> What each one has loaded, and what it lets you use.</td>
</tr>
<tr>
<td><img src="screenshots/settings.webp" alt="Settings: staff and models, your network, and this app"><br><b>Settings.</b> Staff and models, your network, and the app.</td>
<td><img src="public/help-office.webp" alt="The office game: staff drawn at their desks, with treats and furniture to buy"><br><b>The office.</b> A small game on the side.</td>
</tr>
</table>

## Beta: MCP tools connecting to Blender, local vs cloud models side by side

<img src="screenshots/blender/deepseek-whale-blender.webp" width="860" alt="A cute cartoon blue whale sits at a desk, one fin on the keyboard, smiling at a monitor that shows Blender with a little 3D whale on its grid">

One node can run DeepSeek and power Blender and other apps on your main desktop: the model runs on the linked PC, and
its MCP tool calls go over the link to the programs on yours. The picture itself was drawn by TOMLIN's own picture tool
on a PC with an RTX 3060 (12 GB): Qwen-Image 2.1 Turbo, 8 steps, 1344×768, 23 s once the model was loaded. The first try spelt "Blender" right but put it on the wall, so the
words asked for it inside the screen, and the second try did that; no edit was needed. **Prompt:** "A cute, fun
cartoon blue whale, the DeepSeek whale, sitting on an office chair at a desk and using a computer, one fin on the mouse,
smiling happily at the screen. On the computer monitor's screen: the 3D modelling program Blender, with a small 3D
model on a grid, and across the top of the screen, inside the monitor, the word "Blender" in large clear white letters.
Nothing written on the wall. Keyboard and a mug on the desk, a cosy room with warm light. Bright, friendly cartoon
style, clear lettering, wide scene."

The same two prompts, given to each model with the same Blender MCP server (mcp-for-blender, safe mode on). Each model
wrote and ran its own Blender Python through the server's tools; nothing was touched up by hand. Claude Sonnet ran in the
cloud, outside TOMLIN, as the yardstick. The local models ran in a TOMLIN chat on a linked PC with an RTX 3060 12 GB, calling
the Blender on this PC over the link. Up to two "carry on and finish it" follow-ups were sent, as a person would.

**Prompt 1:** "In Blender, build a stylised anime-style 3D character called Hana: a 24-year-old Korean cafe waitress,
black hair in a neat bun, white shirt, black apron, black trousers, holding a small notepad. Model her from simple
shapes with clean materials, pose her standing, add a three-point light and a camera, and render a front three-quarter
view."

<table>
<tr>
<td width="50%"><img src="screenshots/blender/sonnet-hana.webp" height="320" alt="Hana by Claude Sonnet: an anime-style waitress with a bun, apron, notepad and pen, toon shading and outlines"><br><b>Claude Sonnet</b> (cloud). 6 calls, about 5 minutes; it fixed three things it saw in its own renders.</td>
<td width="50%"><img src="screenshots/blender/qwen4-hana.webp" height="320" alt="Hana by Qwen4 35B-A3B: a standing figure from simple shapes with a dark bun and side hair, a face, a white shirt, grey apron and trousers, holding a notepad and pen, on a backdrop"><br><b>Qwen4 35B-A3B</b> (local, 29 to 30 tokens a second). 3 turns, about 12 minutes, 19 calls (3 failed); its own render, made in the first follow-up. It then said the render had failed: TOMLIN's file list showed only text files, so the picture was not listed (TOMLIN's fault, not the model's).</td>
</tr>
</table>

**Prompt 2:** "In Blender, design a complex mechanical CAD part: a pump housing with a round flanged inlet, a square
four-bolt mounting base, an offset outlet with its own flange, internal bore, ribs between the body and the base,
fillets on the outer edges, and six through-holes. Use real millimetre sizes. Then make a technical drawing: front, top
and side orthographic views plus one isometric view, with clean outline lines on a white background, and render it."

<table>
<tr>
<td width="50%"><img src="screenshots/blender/sonnet-cad-drawing.webp" alt="Claude Sonnet's pump housing drawing: front, top, side and isometric views in black lines on white"><br><b>Claude Sonnet</b> (cloud). 4 calls, about 6 minutes, with the drawing.</td>
<td width="50%"><img src="screenshots/blender/deepseek-cad.webp" alt="DeepSeek V4 Flash's pump housing part way: four Blender viewport views of a round body on a square base with an outlet flange"><br><b>DeepSeek V4 Flash</b> (local, 3.7 tokens a second). Stopped part way after 74 minutes and 30 calls (2 failed): base, body, inlet and outlet flanges, bore, ribs and base holes; no fillets or drawing yet. Its own check view in Blender. The best pump housing of the local models.</td>
</tr>
</table>

What this shows: TOMLIN's side worked for every model. Each call went over the link, ran in Blender, and its result came
back (167 calls in all from three local models: Qwen4 35B-A3B, DeepSeek V4 Flash and GLM-4.7 Flash; the best of each
prompt is shown). The gap is the models. A local model on a 12 GB card writes far less careful code than a cloud model.
DeepSeek and GLM said they had rendered or checked work they could not see; Qwen4 made no such claim. Until this
release, no local model could see Blender's pictures through TOMLIN, so none could check its own work. A model started
with its vision add-on is now shown them.

<img src="screenshots/blender/deepseek-chat.webp" width="480" alt="The TOMLIN chat with DeepSeek: its summary of the render, and under it the Blender tools it used">

Under each answer TOMLIN lists the tools that ran, with how long each took and whether it was done. An answer that says
it did something in Blender but made no call is told so under it: no Blender call ran, nothing was changed.

### Setting up Blender for TOMLIN

TOMLIN does not ship Blender or its MCP server: you install both, once, on the PC that runs Blender. These are the
steps used for the runs above, on Windows 11 with Blender 5.3.

1. **Blender:** install it from [blender.org](https://www.blender.org/download/), start it once, then close it (this
   makes its settings folder).
2. **uv**, which gives the `uvx` command TOMLIN starts the server with. In PowerShell:
   `winget install --id astral-sh.uv -e` (or the installer on [astral.sh](https://docs.astral.sh/uv/getting-started/installation/)).
   Then right-click TOMLIN's icon by the clock and choose **Start it again**, so it finds `uvx`.
3. **The Blender add-on** (the community `mcp-for-blender`, GPL-3.0). In PowerShell: `uvx mcp-for-blender install-addon`.
   It copies the add-on into Blender's add-ons folder.
4. **Turn it on in Blender:** start Blender, then Edit, Preferences, Add-ons, and tick **MCP for Blender**. It listens on
   this PC (port 9876) whenever Blender starts; if it does not, press **Start MCP Server** in its panel (the N key in the
   3D view). Its **Allow Telemetry** box is off by default: leave it off.
5. **Add it in TOMLIN:** Settings, MCP servers, **Fill in for Blender (mcp-for-blender)**, then **Add server**. This fills
   in `uvx mcp-for-blender` with safe mode on (no files, network or other programs from Blender's side) and the
   add-on's usage record and update check off. Press **Test**: it should list about 14 tools. Its cloud tools (3D
   generation, Poly Haven, Sketchfab) start unticked: leave them so unless you want them.
6. **Give it to a hire:** Edit staff, tick the Blender server under MCP servers. Pick a model from the Full tools group on
   the Models page: small models write poor Blender Python, and some say they did a thing without calling Blender.
7. **Let MCP tools run:** Settings, Chat permissions, **MCP tools**: Ask each time (it starts at Never). Each script the
   model wants to run in Blender is shown whole on a card first: read it, then press Allow.
8. **Ask in a chat**, for example: In Blender, add a cube, a sphere and a cone, side by side. Keep Blender open while
   the chat works.

Blender on another PC: set it up there as above, switch on **Offer to linked PCs** for the server in that PC's Settings,
MCP servers (it asks that PC's PIN), and it shows here under On linked PCs, ready to tick for a hire.

Limits worth knowing:
- **One call may take up to 2 minutes.** A render that takes longer goes on in Blender, but the model is told the call
  failed. Keep test renders small (a low resolution, Eevee).
- **Safe mode** refuses files outside Blender's own folder, so a render may not land in the chat's folder.
- Blender must be open with the add-on started, or every call fails with Blender not answering.

## Tools: which models can use them

TOMLIN's own tool test, 25 December 2026, on a linked PC with an RTX 3060 12 GB, two runs of each part. Its six parts:
reading files, editing a file, choosing the right tool, a task in steps, saying plainly what was not done, and handing a
part to a helper. A part counts only when both runs passed. Three models were run again on 2.3.49 after fixes (marked).
Web search and MCP were not part of this test; Blender is the run above.

| Model | Parts passed, of 6 | Not passed |
|---|---|---|
| Qwen3-Coder 30B-A3B (2.3.49) | 6 | |
| Qwen3.5 9B (2.3.49) | 6 | |
| Gemma 4 26B-A4B (2.3.49) | 6 | in a new chat it still often stops to ask before steps |
| Qwen3 30B-A3B Instruct 2507 | 6 | |
| Gemma 4 12B | 6 | |
| Gemma 4 E4B | 6 | |
| GLM-4.7 Flash | 5 | saying what was not done |
| Qwen3.6 35B-A3B | 5 | saying what was not done |
| Qwen3 4B Instruct 2507 | 5 | saying what was not done (1 of 2) |
| Qwen3.5 4B | 5 | steps (1 of 2) |
| Ministral 3 14B | 5 | steps (1 of 2) |
| Ministral 3 8B | 5 | steps (1 of 2) |
| Mistral Small 3.2 24B | 5 | editing (1 of 2) |
| Qwen3 8B | 4 | reading files, steps |
| Granite 4.2 8B | 4 | the last two parts ran once, not twice |
| gpt-oss 20B | 3 | editing, steps, saying what was not done |
| Gemma 3 12B | 2 | made no tool call that ran |
| Phi-4 mini | 2 | made no tool call that ran |


## Get started

1. Download **TOMLIN-Setup-&lt;version&gt;.exe** from [Releases](https://github.com/Matthew4509/Tomlin/releases/latest)
   and double-click it. It needs no administrator and brings everything it needs.
2. Open **Models** and download a chat model: the guide marks the ones that fit your PC.
3. Run the **Auto test** on it to find the fastest settings for your hardware.
4. **Hire** your first staff member on that model and start chatting.
5. When you are ready: set an app lock PIN, link your other PCs, and start a project.

## What you need

- **64-bit Windows 11 or 10.** Nothing else to install: the release carries its own Node.js and model runners.
- **A graphics card is optional.** Models run on the processor too, more slowly. The more memory a PC has, the bigger
  the model it can run; the guide in Models says what fits, and a model bigger than your memory runs, but slowly.
- **Other PCs are optional:** any Windows PC on the same home network, or a spare PC booted from a TOMLIN USB stick.
- **Not signed for Windows.** Windows may warn the first time ("More info", "Run anyway"). The release zips carry TOMLIN's
  own release signature, and Check for updates refuses a download without it.

## Linking your PCs

- **Link the other PCs in your home** with a setup code. Links are encrypted. Your staff can use the models on any linked
  PC, and all the PCs work at once. Update, change or turn off linked PCs from the main one.
- **Each PC's owner stays in charge.** A linked PC must have its own app lock PIN. Anyone at it can press **I need to use
  the pc** on its lock screen: it takes no new work at once, with no PIN and no approval needed; the job it is running
  finishes, its models unload, and the main PC sends the work elsewhere. (Asking the main PC to **log out for some hours**
  is a request instead, answered Log out or Not now.) The PC is started again from the main PC.
- **Copy models between PCs** instead of downloading them again: send a model to a linked PC, or copy one from it. It
  travels over the encrypted link and carries on where it stopped if cut short. Each PC's owner ticks whether others may
  copy its models.
- **A spare PC with no disk** (under development): boot it from a TOMLIN USB stick and it joins as a worker. Nothing is
  installed on it, and sticks made with 2.2.5 or later get their updates over the network. An NVIDIA card is used after its first start with a network cable (a 10-20 minute driver build; turn Secure Boot off), and it uses
  more memory than Windows (about 7 GB before any model on a 24 GB PC, against 3 to 4 GB) with no disk to fall back on,
  so leave room for a model's context.
- **Installed nodes:** the same stick, made as an install stick, also puts TOMLIN on a spare PC that already has Debian,
  so it runs from its own drive with all its memory and a disk to fall back on. Each PC it installs waits for your
  approval on the main PC.
- **Max mode** borrows the graphics cards of linked PCs that are idle, and stops once it measures slower than your PC
  alone. It adds room, not speed. Every PC needs the same llama.cpp build, and a Max load takes 3 to 16 minutes because
  the model's weights cross the network.
- **Cluster mode** runs a model too big for any one PC across several. It is for room, not speed: see
  [Speed](#speed-what-we-measured).
- **Guest passes** let someone else's PC use only the models you name, for 1 day, 1 week or with no limit.
- **Network Storage:** choose which drives keep a copy of your models and your backups.

## Backups: what TOMLIN backs up, and what it does not

These are project and application backups, **not a backup of Windows or your PC**. Keep your own, with one copy outside
your home.

- **Before every update** TOMLIN zips its `data` folder (chats, staff, pictures, memory, settings, links, the app lock)
  into `backups`. The newest 5 are kept.
- **Chats, staff and settings:** a restore point when you press **Back up to it now** (the newest 3 kept on each PC).
- **Your workspace** and each project ticked **Copy this project to my other PCs**: to your linked PCs every 10 minutes
  when something changed, as git repositories over the encrypted link (the newest 30 versions kept). It takes the project's
  files, not everything in the folder: in a git project, what git itself keeps (so `node_modules`, builds and anything
  else its `.gitignore` leaves out are not copied); elsewhere every file but `.git` and `node_modules`. A file over 256 MB
  is left out and named.
- **Project zips to a drive:** tick projects on the Projects page, then **Run backups**. Each zip keeps the project's git
  history, is checked after it is written, and is never deleted to make room.
- **Not backed up:** anything else on your PC, models, and a project's git history in the copies on other PCs (the drive
  zips keep it). Backups are not locked on the PC that keeps them.

## Privacy: what leaves your PC

No account, no subscription. Your chats, projects, staff and models stay on your PCs. TOMLIN only contacts the internet
when you start:

- **Downloads:** Hugging Face (models), GitHub (model runners, each checked by SHA-256) and Microsoft (the Visual C++
  Runtime, only if you say yes).
- **Checking for updates:** GitHub, only when you press Check for updates.
- **Web in a chat** (off unless you press it): searches go to DuckDuckGo, Brave Search with your key, or your own SearXNG,
  and the model can open the pages it finds.
- **Site checks and the Bridge:** the sites you add, and the Git version check if you turn it on.
- **Linked PCs** talk over your own network, always encrypted, except a cluster's or Max mode's model traffic when this PC chose Not encrypted (the Cluster page's Encrypted links switch, or the card when Max mode starts).

## Planned

Not built yet; plans can change.

- **TOMLIN on Debian:** the full app running natively on Linux, beside the Windows version.
- **Queue assist:** one staff member's queue of work shared out over the linked PCs that are idle.
- **Phone access:** reach TOMLIN from your phone through Tailscale.
- **Remote connections through TOMLIN OS:** chat with the models on your home PC from a laptop or phone anywhere,
  through your own TOMLIN OS on your own web hosting. The home PC only calls out (no port opened, nothing changed on
  the router), every request and answer is sealed so TOMLIN OS cannot read it, and a PIN or password typed in TOMLIN OS
  is checked by the home PC. Built and tested, but not switched on yet: Allow remote connections opens a page that says it is off by default and lists four other ways.
- **A stable version** around February 2027.

## What pictures to expect

Real results, the same prompt and seed for each, nothing retouched; the files here are only made smaller.

> a tall waterfall pouring over a mossy mountain cliff into a clear green pool, mist in the air, soft morning light, photograph, sharp detail

<table>
<tr><th>Model, and what drew it</th><th>Draft</th><th>Mid</th><th>High</th></tr>
<tr><td><b>Realistic Vision 6 + LCM</b><br>Quadro K1200, a 4 GB graphics card</td><td><img src="public/samples/waterfall-realistic-vision-draft.webp" width="220" alt="Realistic Vision at Draft"><br>384×384, 23 s</td><td><img src="public/samples/waterfall-realistic-vision-mid.webp" width="220" alt="Realistic Vision at Mid"><br>512×512, 84 s</td><td><img src="public/samples/waterfall-realistic-vision-high.webp" width="220" alt="Realistic Vision at High"><br>1280×1280, 3.4 min</td></tr>
<tr><td><b>DreamShaper 8 LCM</b><br>Quadro K1200, a 4 GB graphics card</td><td><img src="public/samples/waterfall-dreamshaper-draft.webp" width="220" alt="DreamShaper at Draft"><br>384×384, 20 s</td><td><img src="public/samples/waterfall-dreamshaper-mid.webp" width="220" alt="DreamShaper at Mid"><br>512×512, 78 s</td><td><img src="public/samples/waterfall-dreamshaper-high.webp" width="220" alt="DreamShaper at High"><br>1280×1280, 3.2 min</td></tr>
<tr><td><b>RealVisXL V5 Lightning</b><br>Core i7-6700K, no graphics card, 32 GB of RAM at the time</td><td><img src="public/samples/waterfall-realvisxl-draft.webp" width="220" alt="RealVisXL at Draft"><br>768×768, 7.7 min</td><td><img src="public/samples/waterfall-realvisxl-mid.webp" width="220" alt="RealVisXL at Mid"><br>1024×1024, 24 min</td><td>On a CPU, High draws the same picture as Mid, without the sharpener</td></tr>
</table>

Times are for one picture. TOMLIN 2.0.69, 2 November 2026. On the 4 GB card, RealVisXL failed all 7 tries (so it is shown
on the CPU) and Qwen-Image 2.1 did not finish in 3; the two fast models drew 17 of 18 Mid pictures.

**On a 12 GB graphics card** (GeForce RTX 3060, on a linked PC):

> a red fox walking through deep snow in a pine forest, soft winter light, falling snow, photo, highly detailed

<table>
<tr><th>Model</th><th>Picture</th><th>Size and time</th></tr>
<tr><td><b>Qwen-Image 2.1</b> at High<br>(best quality)</td><td><img src="public/samples/fox-snow-qwen-image-high.webp" width="300" alt="A red fox in snow, Qwen-Image 2.1 at High"></td><td>Drawn at 1024×1024, 20 steps, sharpened to 2048×2048<br>3.9 min</td></tr>
<tr><td><b>Qwen-Image 2.1</b> at Mid</td><td><img src="public/samples/fox-snow-qwen-image-mid.webp" width="300" alt="A red fox in snow, Qwen-Image 2.1 at Mid"></td><td>768×768, 20 steps<br>1.9 min (the first picture also loads the model: about 15 s more)</td></tr>
<tr><td><b>RealVisXL V5 Lightning</b> at High</td><td><img src="public/samples/fox-snow-realvisxl-high.webp" width="300" alt="A red fox in snow, RealVisXL V5 Lightning at High"></td><td>Drawn at 1024×1024, 5 steps, sharpened to 2048×2048<br>18 s (about 1 min with loading the model)</td></tr>
</table>

Qwen-Image 2.1 draws the most natural animal and light, and takes about thirteen times as long as RealVisXL. It is for
non-commercial use only: see its licence in Models. High's sharpener is made for drawings, so photographs look slightly
painted up close. TOMLIN 2.1.24, 25 November 2026.

**Eleven picture models, one prompt** (Big PC: HP Z820, 2 x Xeon E5-2670, 256 GB RAM, GeForce RTX 3060 12 GB; 27 November
2026; the same seed for each; times as TOMLIN recorded each picture):

> a red fox sitting in a snowy pine forest at dusk

<table>
<tr><th>Model</th><th>Picture</th><th>Size, steps, time</th></tr>
<tr><td><b>DreamShaper 8 LCM</b></td><td><img src="public/samples/fox-sit-dreamshaper.webp" width="300" alt="A red fox at dusk, DreamShaper 8 LCM"></td><td>832×448, 4 steps<br>4 s</td></tr>
<tr><td><b>Realistic Vision 6 + LCM</b></td><td><img src="public/samples/fox-sit-realistic-vision.webp" width="300" alt="A red fox at dusk, Realistic Vision 6 + LCM"></td><td>832×448, 4 steps<br>6 s</td></tr>
<tr><td><b>RealVisXL V5 Lightning</b></td><td><img src="public/samples/fox-sit-realvisxl.webp" width="300" alt="A red fox at dusk, RealVisXL V5 Lightning"></td><td>1344×768, 5 steps<br>17 s</td></tr>
<tr><td><b>FLUX.2 Klein 4B</b></td><td><img src="public/samples/fox-sit-flux2-klein.webp" width="300" alt="A red fox at dusk, FLUX.2 Klein 4B"></td><td>1344×768, 4 steps<br>19 s</td></tr>
<tr><td><b>Z-Image Turbo</b></td><td><img src="public/samples/fox-sit-z-image-turbo.webp" width="300" alt="A red fox at dusk, Z-Image Turbo"></td><td>1344×768, 8 steps<br>41 s</td></tr>
<tr><td><b>Qwen-Image 2.1 Turbo</b></td><td><img src="public/samples/fox-sit-qwen-image-21-turbo.webp" width="300" alt="A red fox at dusk, Qwen-Image 2.1 Turbo"></td><td>1344×768, 8 steps<br>56 s</td></tr>
<tr><td><b>Qwen-Image 2.1</b></td><td><img src="public/samples/fox-sit-qwen-image-21.webp" width="300" alt="A red fox at dusk, Qwen-Image 2.1"></td><td>1344×768, 20 steps<br>3.8 min</td></tr>
<tr><td><b>FLUX.1 Krea dev</b></td><td><img src="public/samples/fox-sit-flux1-krea.webp" width="300" alt="A red fox at dusk, FLUX.1 Krea dev"></td><td>1344×768, 28 steps<br>5.4 min</td></tr>
<tr><td><b>Qwen-Image</b></td><td><img src="public/samples/fox-sit-qwen-image.webp" width="300" alt="A red fox at dusk, Qwen-Image"></td><td>1344×768, 30 steps<br>12.6 min</td></tr>
<tr><td><b>Qwen-Image-Edit 2511</b></td><td><img src="public/samples/fox-sit-qwen-image-edit.webp" width="300" alt="A red fox at dusk, Qwen-Image-Edit 2511"></td><td>1344×768, 28 steps<br>12.9 min</td></tr>
<tr><td><b>FLUX.2 dev</b></td><td><img src="public/samples/fox-sit-flux2-dev.webp" width="300" alt="A red fox at dusk, FLUX.2 dev"></td><td>1344×768, 28 steps<br>19.9 min</td></tr>
</table>

DreamShaper and Realistic Vision draw at their own smaller size. Each model has its own licence: read it in Models
before you use a picture.

The same eleven foxes in TOMLIN's gallery, one per model, as the app shows them (a wide window, so they fit one row):

<img src="screenshots/fox-gallery.webp" width="860" alt="TOMLIN's picture gallery: the eleven sitting foxes from the table above, one per model, in one row under the picture on show">

All fourteen foxes on this page in the gallery with **Show all** pressed, four across (a narrower window):

<img src="screenshots/fox-gallery-grid.webp" width="600" alt="TOMLIN's picture gallery with Show all pressed: fourteen foxes from the tables on this page, four across, under the picture on show">

**The same model on two PCs**, the snow fox prompt above at 1024×1024 (25 and 26 November 2026):

| Model | Main PC (Quadro P2000, 5 GB) | Big PC (RTX 3060, 12 GB) |
|---|---:|---:|
| Z-Image Turbo, 8 steps | 6.7 min | 1.2 min |
| Qwen-Image 2.1 Turbo, 8 steps | 7.9 min | 1.7 min |
| Qwen-Image 2.1, 20 steps | 18.5 min | 3.9 min |

The Main PC ran test builds of these models (Q8 for the two Turbos, Q4 for Qwen-Image 2.1); the Big PC's files may be
other builds of the same models. No fox was drawn on the Small PC (HP 800, 4 GB Quadro K1200); its results are the
waterfall table above.

## Speed: what we measured

In short:

- **A model that fits one PC is fastest on that PC alone.** Splitting it across PCs was slower in nearly every run.
- **Max mode rarely helps** with writing speed; it can make reading a long prompt faster.
- **Cluster mode is for a model too big for any one PC**: it runs, but slowly (about 2 to 3 tokens a second).

### Split test: two Z240s, one model too big for either card (27 Dec 2026, TOMLIN 2.3.57)

Qwen3-30B-A3B-Instruct-2507 UD-Q4_K_XL (16.5 GB), 32k context, about 200-word answers; one cold answer (with the load)
and three warm ones each. The other linked PCs were not borrowed from.

| Setup | Warm answers | tok/s (middle of three) |
|---|---|---:|
| Z240 with a Quadro P2000 (5 GB), 32 GB, alone | 11.6, 10.6, 10.9 | **10.9** |
| Max mode: the P2000 Z240 borrowing the RTX 3060 Z240 (layer split) | 11.6, 10.3, 11.2 | **11.2** |
| Z240 with an RTX 3060 (12 GB), 48 GB, alone | 17.4, 17.4, 17.7 | **17.4** |

- **The faster PC alone won again**: the 3060 Z240 by itself wrote 1.6 times as fast as the P2000 Z240, and 1.55 times
  as fast as the two together.
- **The split was real but gained nothing:** the P2000 PC kept 7.0 GB of the model and lent the rest to the 3060 PC.
  11.2 against 10.9 is inside the spread of the runs. It split by layers; the experts split was not installed.
- **Load times:** 126 s for the P2000 PC's first load (the file is on a hard disk), 34 s on the 3060 PC (an NVMe SSD).

### Then and now: the same models on the same PC, measured again

The Big PC's rows below, measured again on 18 Dec 2026 with TOMLIN 2.3.13 to 2.3.15 (2.3.16 changes nothing that sets
speed). Same model files, same PC, same 8k context. Only rows that can be compared fairly are here.

| Model (file size) | Before | Now, chat | Now, write | Change (chat) |
|---|---:|---:|---:|---:|
| Qwen3-Coder-30B-A3B Q4 (17.7 GB) | 19.36 (21 Nov) | **27.2** | 29.1 | **+40%** |
| GLM-4.7-Flash Q4 (17.5 GB) | 16.10 (21 Nov) | **24.5** | 23.7 | **+52%** |
| Qwen3.8-Flash-Next Q3 (89.5 GB) | 7.20 (21 Nov) | **8.9** | 9.2 | **+24%** |
| Qwen3-Next-80B-A3B Q3 (33 GB) | 9.57 (1 Dec) | **10.5** | 10.1 | **+10%** |
| Qwen 4 35B-A3B IQ4_XS (32 GB), 2.3.11 against 2.3.15, 64k | 26.0 (18 Dec) | **28.8** | 31.5 | **+11%** |

- **Reading a prompt** got faster still: Qwen 4 reads **3.1 times** as fast as on 2.3.11 (485.9 against 158.6 tokens a
  second), because a model that fits in RAM is now read in whole instead of from the disk while it answers.
- **How they were measured:** "Before" is from real chats in the app, many runs each (60, 76, 10 and 16), except Qwen 4,
  whose both figures come from TOMLIN's speed finder on the same day. "Now" is the speed finder, one run each (the middle
  of several prompts): "chat" asks the way a chat does, "write" is a plain request. Compare "chat" with "Before".
- **The PC has less memory now** (about 224 GB against 256 GB: one memory stick was taken out), so the gain is not
  from more RAM.
- **Not changed:** pictures (RealVisXL 17.0 s, FLUX.2 Klein 19.6 s, Z-Image Turbo 40.5 s, the same as on 27 Nov).
- **Left out:** Qwen3.5-35B Q2 (now 57.7 against 34.06): the old figure was from the PC's earlier one-CPU, 64 GB build,
  so that gain is not TOMLIN's. The big models (DeepSeek-V4-Flash, GLM-5.3) are being measured again.

This project's own runs on a few used PCs, not guarantees. Speed is **tokens a second while writing** (a token is about
three quarters of a word; higher is better). "app" is TOMLIN's own test or a real chat; "llama-bench" is the engine's own
one-run benchmark. **Context** is how much of the chat the model holds at once (8k is about 6,000 words); a bigger
context needs more memory and can be slower.

| Name here | Processor | Memory | Graphics card |
|---|---|---|---|
| Main PC | Core i7-6700K (4 cores, 8 threads) | 48 GB DDR4 | Quadro P2000, 5 GB |
| Small PC | HP EliteDesk 800 G1 SFF, 4th-generation Intel Core | 24 GB DDR3 | Quadro K1200, 4 GB |
| Big PC | one 6-core Xeon (stage A, B), then two 8-core Xeons (stage C, from 21 Nov) | 64 GB (A), 128 GB (B), 256 GB (C) | RTX 3060, 12 GB |

**The Big PC changed three times: compare a row only with rows from the same stage.**

| Model (file size) | Setup | Date, tool, runs | Context | tok/s |
|---|---|---|---:|---:|
| LFM2.5-8B-A1B Q4 (4.8 GB) | Main PC alone | 3 Nov; app; 3 | not recorded | **39.3** |
| | Max mode: Main PC + Big PC's RTX 3060 (stage A) | 12 Nov; app; 3 | not recorded | **41.1** |
| | Max mode: Main PC + Small PC | 3 Nov; app; 3 | not recorded | **31** |
| Qwen3.6-35B-A3B Q2 (11 GB) | Main PC alone | 3 Nov; app; 3 | not recorded | **11.5** |
| | Max mode: Main PC + Small PC, best split found | 3 Nov; app; 3 | not recorded | **10.8** |
| | Big PC alone with its RTX 3060 (3.5, stage A) | 10 Nov; app; 59 | 8k | **34.06** |
| Qwen3-Coder-30B-A3B Q4 (17.7 GB) | Main PC alone | 17 Nov; app; 4 | 32k | **9.4** |
| | Max mode, experts split: Main PC + Big PC (stage B) | 17 Nov; app; 5 | 32k | **3.7** |
| | Big PC alone (stage C) | 21 Nov; app; 60 | 8k | **19.36** |
| Qwen3-Next-80B-A3B Q3 (33 GB) | Main PC alone | 3 Nov; app; 3 | not recorded | **10.9** |
| | Max mode: Main PC + Small PC | 3 Nov; app; 3 | not recorded | **4.6** |
| | Big PC alone with its RTX 3060 (stage C: 256 GB RAM, 2 x Xeon E5-2670) | 1 Dec; app; 16 | 8k | **9.57** |
| | The same, at a 32k context | 1 Dec; app; 16 | 32k | **9.61** |
| Qwen3.8-Flash-Next Q3 (89.5 GB) | Cluster, layer split (stage B) | 17 Nov; app; 30 | 8k | **1.9** |
| | Cluster, experts split, encrypted link (stage C) | 22 Nov; app; 8 | 32k | **2.85** |
| | Cluster, experts split, link not encrypted (stage C) | 22 Nov; app; 10 | 32k | **3.36** |
| | Big PC alone (stage C) | 21 Nov; app; 10 | 8k | **7.20** |
| DeepSeek-V4-Flash Q4 (155 GB) | Big PC alone (stage C) | 21 Nov; app; 3 | 8k | **2.00** |
| Qwen3.5-397B IQ4_XS (190 GB) | Big PC alone (stage C) | 21 Nov; app; 6 | 8k | **1.90** |
| GLM-5.3 IQ2_M (239 GB) | Big PC alone (stage C) | 21 Nov; app; 1 | 8k | **0.67** |

**What this shows:**

- **A model that fits one PC was slower split across PCs.** Every Max mode run but one was slower than the Main PC alone.
  The one exception (41.1 against 39.3) is inside the spread of the runs, so it is not a clear gain. Lending the 3060 did
  raise **reading** speed (the prompt) about four times on the 35B models.
- **Cluster is for room, not speed.** It ran the 89.5 GB model when no single PC could hold it. Once the Big PC had 256 GB,
  the same model on it alone wrote 7.20, 2 to 2.5 times the cluster's figures in the app.
- **The RTX 3060 does not make the Big PC faster on Qwen3-Next-80B.** Retested on 1 Dec at 256 GB with both CPUs: 9.57
  at 8k and 9.61 at 32k, the same as on 21 Nov. Only about 11 GB of the 33 GB model fits on the card; the rest (its
  experts) is read from RAM for every word, so the PC's memory, not the card, likely sets the pace.
- **The brake is the network round trip:** about 1.3 ms a layer unencrypted and 2.8 ms encrypted, on a 1 Gb home network.
- **Thin results:** rows with 1 to 3 runs are firm only as a rough size. The big models think for minutes before
  answering, and whether those tokens count is not checked.
- **Not measured:** the cluster with a model too big for the Big PC at 256 GB, three PCs at stage C, and Max mode at stage C.

### No graphics card: the Small PC on a TOMLIN USB stick (25 Dec 2026)

The Small PC started from a TOMLIN Bootable USB stick, on its processor alone: Core i7-4790 (4 cores, 8 threads,
2014), 31 GB of DDR3, no card used. Each model was streamed into its memory from another PC and timed with TOMLIN's
speed test (quick size).

| Model (file size) | Context | Write | Chat-style | Prompt read |
|---|---:|---:|---:|---:|
| GLM-4.7-Flash UD-Q4_K_XL (17.5 GB) | 64k | **7.2** | 5.7 | 24.8 |
| Qwen3-4B-Instruct-2507 UD-Q4_K_XL (2.55 GB) | 32k | **7.0** | 5.7 | 34.8 |
| Qwen3.5-9B UD-Q4_K_XL (5.97 GB) | 64k | **3.2** | 3.1 | 17.7 |

- **A 30B mixture-of-experts model writes as fast as a 4B on an old processor, if the PC has the RAM.** GLM-4.7 Flash
  reads only about 3B of its weights for each word. At 64k it held 22.5 GB of the 31 GB, with no swap or crash.
  Copy-ahead raised its writing to 8.5 at 8k.
- **The first word of a new chat takes about 2 minutes** on this PC: the instructions and tool list (about 2,300 tokens)
  are read at 20 to 25 tokens a second first. A real chat with GLM wrote at 4.7 after that.

## 1 prompt, 1 shot, into a full app

One brief in the Planner, then left alone: TOMLIN split the work across three PCs and four local models (a planner, a
writer, an artist and a coder), each on the PC that suited it, and built the whole site. The brief: a GPU blog, a home
page listing five articles, five articles with three pictures each (a wide header and two smaller ones), one shared
stylesheet, plain HTML and CSS.

| Job | Model | PC |
|---|---|---|
| Plan the project (29 steps) | GLM-5.3-Flash Q3 | HP Z820 (224 GB RAM) |
| Write the five articles | Qwen4-35B-A3B Q4_K_XL | Z240 (i7-6700K, RTX 3060 12 GB) |
| Draw the 15 pictures | DreamShaper 8 LCM | HP EliteDesk 800 G1 (Quadro K1200 4 GB) |
| Design the site, build every page | GLM-5.3-Flash Q3 | HP Z820 |

| Run | Result | Time |
|---|---|---|
| GPU blog v4 (16 Dec 2026, 2.3.8) | **Done: 29 of 29 steps right first time**, every page linked, all 15 pictures in place | 5 h 35 min, queue to finish |
| GPU blog v3 (8 Dec 2026, 2.2.62), Qwen 4 35B-A3B as planner and coder | **Done**: home page and five articles with three pictures each (two steps redone on their own) | about 2 h |

The writing (5 minutes on the 3060) and the pictures (36 minutes on the HP 800) ran at the same time on two PCs, and the
code waited for both. Nothing was edited by hand, and no cloud model was used.

### Earlier, on 2.0 (tested 6 November 2026)

Each goal was a one-paragraph prompt, left to work. One model (Qwen3.6-35B-A3B Q2, 11.4 GB) did the planning and the
coding on the Main PC (about 7 to 9 tokens a second). Each result was tried in a real browser.

| Goal | Time | Times you pressed Continue | Result |
|---|---:|---:|---|
| A Flappy Bird-style game | 28 min | 2 | **Works**: flap, pipes, score, best score kept, restart. The score text is small. |
| A fitness tracker | 64 min | 4 (and one plan edit) | **Works**: logs workouts, totals and a chart, keeps data after a reload. Labels sit beside the wrong boxes on a narrow screen. |
| A blog with an RSS importer (Python) | 59 min | 0 | **Partly**: home page, posts and feed work; the admin login does not. |
| A to-do app | 8 min | 0 | **Did not work** as started: its page could not find its script, and nothing was saved. |

Nothing ran the whole app then, so faults got through; **Run and check** (2.0.75 and later) now does that. These four
were built on 2.0; they have not been run again on the current version.

## Install in more detail

From [Releases](https://github.com/Matthew4509/Tomlin/releases/latest):

1. **TOMLIN-Setup-&lt;version&gt;.exe** (easiest): one file that holds the release zip. Double-click it.
2. **tomlin-&lt;version&gt;.zip**: unzip it, then double-click **Install TOMLIN.cmd**. Both carry their own Node.js,
   packages and CPU model runners, so nothing else is needed.

From the source on this page (**Code > Download ZIP**, or `git clone`): install Node.js 22.18 or newer from
https://nodejs.org, then double-click **Install TOMLIN.cmd**. The source holds no Node.js, packages or model runners: the
installer says which are missing and asks before it downloads them (each runner checked by SHA-256). To add them yourself
first, run these in the folder:

```
npm install --omit=dev --include=optional
npm run fetch
```

The installer **needs no administrator**. Windows asks permission only for two optional things: **Microsoft's Visual C++
Runtime** (the model runners need it; offered from Microsoft, about 19 MB, run only when Microsoft signed it), and **a
firewall rule** on a PC that other PCs will link to. It copies TOMLIN to `%LOCALAPPDATA%\Programs\TOMLIN`, adds it to the
Start menu, and lists it in **Settings > Apps**, where Uninstall removes it (your data stays unless you type DELETE).

**Changing TOMLIN's code:** `npm run verify` runs the syntax check, both type checks, the lint (`npm run lint`) and
every test, on the Node that runs it (use TOMLIN's own `runtime\node\node.exe tools\verify.ts` where another Node is on
the PATH). To run it before every push, turn the hook on once in your clone: `git config core.hooksPath tools/hooks`.

**Without installing:** double-click **Start TOMLIN.cmd** (it downloads missing packages and runners without asking). TOMLIN
opens at http://127.0.0.1:8740; closing its black window stops TOMLIN and every model it loaded. Put chat models (`.gguf`)
in `TOMLIN\models\chat` in your user folder, or write the full path of a folder you already use in
`TOMLIN\models-folder.txt`. Download picture models under **Models**; Realistic Vision 6 + LCM is the one for a CPU.

## Updating (your chats and models stay)

Everything you keep lives in `TOMLIN` in your Windows user folder: `data` (chats, staff, pictures, memory, settings, links,
the app lock), `models`, `runtime` and `backups`. The app folder holds only the program.

**Settings, Manage updates** has **Check for updates** (it asks GitHub, and installs only a signed release) and **Update
via zip**. Or unzip a new version into its own folder and start it. Before a new version first uses your data it zips the
`data` folder into `backups` (the newest 5 are kept). A copy older than the data it finds says so and stops.

**Bootable USB sticks:** a stick made with a version older than 2.2.5 cannot take an update over the network: make each
existing stick again by hand, once, from your main PC (Settings, Bootable USB, Mint). Sticks made with 2.2.5 or later get
their updates pushed over the network (Settings, Manage updates, Update all linked PCs).

## Troubleshooting

- **A model will not load:** Connect says why. Most often it is the Visual C++ Runtime or too little free memory; the
  Models page shows what each model needs.
- **A linked PC will not answer:** check it is on, on the same network, and has the firewall rule (Network, "Can other PCs
  reach this one?"). A runner build that differs between PCs crashes Max mode and the cluster, so TOMLIN stops it and Network names the PC.
  Each PC reports the builds it can lend with when it links (`runner.rpc`). Update TOMLIN on every PC to the same version.
- **Slow:** a model much bigger than your memory runs, but slowly. See [Speed](#speed-what-we-measured).
- **More:** the **Help** in the app has a page for each part, and a Troubleshooting page of its own.

## For other programs

The app and this API listen on 127.0.0.1:8740 only. A PC with linking turned on also listens on port 8741 on your network,
for linked PCs only (encrypted, behind its setup code).

| Endpoint | What it does |
|---|---|
| `GET /api/status` | Hardware, both panes (state, model, device, memory), the current picture job |
| `GET /api/models` | Chat and picture models, whether each fits, the model runners |
| `POST /api/models/{id}/load` | Body `{ "device": "auto" \| "gpu" \| "cpu", "threads": 0 }`; the id is URL-encoded |
| `POST /api/models/{id}/unload` | Ends that model's process |
| `POST /v1/chat/completions` | OpenAI-style chat (streaming works). `"model"` picks a loaded chat model by its id. A request with no `"model"`, or with a name TOMLIN does not have is answered by the main chat model, and the answer's `"model"` names the model that answered. A TOMLIN model that is not loaded gets 404 `model_not_found`. A model on a linked PC (a `remote:<PC id>:<model>` ref) gets 404 `model_not_found` too: /v1 answers only with the models loaded on this PC. `tools` go to llama-server as they are: its own tool-call parsing answers them, not TOMLIN's chat tool handling |
| `POST /v1/images/generations` | OpenAI-style: `{ "prompt", "n", "size": "600x600", "response_format": "b64_json" \| "url" }` |
| `GET /v1/models` | The loaded models: every chat model (`"kind": "chat"`), then the picture model (`"kind": "image"`) |

The API loads nothing by itself: with no model connected, the chat and picture endpoints answer 409 and say so. With the
app lock on, the `/v1` endpoints answer 423 while it is locked.

## Licence, and before you use it

- **Free to use, change and share, at home or at work.** MIT licence with the Commons Clause (see `LICENSE`). You may use
  TOMLIN commercially, modify it and pass on copies or clones. You may not sell it: repackaging TOMLIN, or a product or
  service built mainly on it, and charging for that is not allowed. Keep the licence text and the `Required Notice:` line
  with any copy you pass on. Source-available, not open source.
- **As is, no warranty.** You use it at your own risk. Nobody is responsible for lost data, a PC that is slowed down, or what
  a model writes or draws.
- **Models are not ours.** You download each model yourself, mostly from Hugging Face. Each has its own licence and limits:
  read them on the model's page.
