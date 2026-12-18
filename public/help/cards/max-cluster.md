# Max mode and Cluster
Place: Chat > Options > Max
Place: Settings > Cluster

Both borrow your linked PCs, to combine PCs or pool them, a model run across two PCs or more. Max mode is for a model that fits this PC: another PC lends its memory and graphics card. It adds room, not speed. Cluster is for a big model too big for one PC (a 70B across your PCs): the PCs together (distributed) let it run at all. Cluster is its own page, Settings, Cluster, not a switch in a chat. In short: a model that fits this PC, Max mode; one too big for one PC, Cluster.

## Turn on Max mode
1. On the lending PC: Settings, This PC, Sharing and cluster permissions, tick Allow to be used as part of a cluster.
Place: Settings > This PC > Allow to be used as part of a cluster
2. That PC must be switched on, not being used, and on the same TOMLIN version (the same llama.cpp build).
3. In the chat, open Options and press Max (Max: on). It stays on for that chat.
4. Under the next answer, Reload with linked PCs starts the Max load. It takes 3 to 16 minutes: it has not hung.

## Use the Cluster page
Place: Settings > Cluster
1. Open Settings, Cluster (or Cluster on the Network page).
2. Drag nodes into the cluster, choose a model and press Start chat.
3. See measured cluster examples lists what our own clusters measured.

## Usual mistakes
- The Max switch is faded when no linked PC allows it, none is on, the model does not fit one PC, or the PCs run different builds (the PC is named). Update every PC to the same TOMLIN.
- A model that fits one PC usually writes slower with Max mode.
- Don't borrow from it, ticked on a linked PC's card, leaves that PC out.

## Cluster mode will not start
Place: Settings > Cluster
1. Every PC runs the same TOMLIN build: update them all.
2. Each linked PC is on, and has Allow to be used as part of a cluster ticked under This PC.
3. The model fits the PCs' memory together.
