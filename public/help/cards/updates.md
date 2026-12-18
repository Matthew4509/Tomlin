# Updates
Place: Settings > Manage updates

Manage updates installs a new version of TOMLIN (an update, upgrade or patch) on this PC and on your linked PCs, from the internet or a zip. Your staff, chats and models stay.

## Update this PC
Place: Settings > Manage updates > Check online
1. Open Settings, Manage updates.
2. Press Check online. When a newer TOMLIN is out, it offers to download it. A download must carry TOMLIN's release signature.
3. No internet? Press Update via zip and pick both tomlin-<version>.zip and its .sig (hold Ctrl), then Update now.

## Update linked PCs
Place: Settings > Manage updates > Update your linked PCs
1. On each linked PC, tick Allow host to update TOMLIN remotely (Settings, This PC, Sharing and cluster permissions).
2. On this PC, press Push updates to network, or Update all linked PCs on the Network page.
3. A PC busy with work offers Update now anyway or Update once it's done.

## What happens
TOMLIN checks the zip is whole and newer, starts it once as a test (a version that does not come up is not installed), then starts it in place of this one. The old copy stays in its folder beside it.

## Usual mistakes
- A zip with no signature, or one that fails, gets a red warning: Cancel is the default.
- Updating needs TOMLIN started by its installed program or by Start TOMLIN.cmd.
- A yellow mark on a linked PC means it runs an older TOMLIN: update it from here (Update linked PCs, above).
