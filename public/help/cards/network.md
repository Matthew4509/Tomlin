# Network and linked PCs
Place: Settings > Network
Place: Settings > Network > Linked PCs

Network is about your other PCs on your home network (LAN): how to add a PC or a server, connect another computer, hook up a second PC or a worker computer (a node), their state, guests, direct links, the admin PC and the cluster. One PC links (pairs) with another by a setup code; nothing else is needed, not even a graphics card. An old, spare or gaming PC can help this way; one with no Windows can start from a Bootable USB stick.

## Link another PC
Place: Settings > Add another PC > Find PCs on my network
1. On the other PC, install TOMLIN, open Settings, This PC and turn on Use this PC as a node. It asks for an app lock PIN first. Its Setup Code is shown there.
2. On this PC, open Settings, Add another PC (or Add another PC on the Network page).
3. Press Find PCs on my network and type the setup code beside the PC it finds. It tries every address on the home network, 64 at a time: a few seconds.
4. Not found? Use Not found? Type its address instead, with the address the node shows.
5. Still not linking? The Link helper tests it and says what is in the way.
A PC started from a Bootable USB stick minted here says "Made with your admin key": press Add, no code.

## Read the linked PCs
Each linked PC has a mark in a grid: green is up to date, yellow runs an older TOMLIN, red has a fault (press it for the reason), grey is off or not answering. Hover over it for its processor, RAM, graphics card and version. Test network tests the links.

## Usual mistakes
- The link PIN box takes only the 6 digits the node shows, never its 4-digit app lock PIN.
- A PC that says Off may only have a new address after a restart: Find it on my network, on its card, looks for it.
- The other PC must be switched to a node: Settings, This PC, Use this PC as a node.
