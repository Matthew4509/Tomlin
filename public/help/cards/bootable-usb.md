# Bootable USB
Place: Settings > Bootable USB

Bootable USB makes a USB stick (a live USB with Linux Mint) that boots a PC into TOMLIN with no Windows and nothing written to its own disk: a diskless node. That PC is then an ordinary linked PC. Take the stick out and it is as it was.

## The four steps
1. Download Rufus (free) from rufus.ie.
2. Download the Linux ISO and the extra parts on the page (two downloads, each with its own bar).
3. Use Rufus to write the ISO to the stick, with a persistent partition of about a third of the stick, in ISO Image mode.
4. Select the stick on the page, name it and press Mint.

## Start a PC from the stick
Put the stick in with a network cable and pick it in the PC's boot menu (F9, F12 or Esc on most PCs). The first start needs the network cable: it installs the firewall and, with an NVIDIA card, builds its driver (10-20 minutes). Started without a cable, TOMLIN runs on the processor and only TOMLIN guards its ports until a start that has one. With an NVIDIA card, turn Secure Boot off once.

## Add it
Place: Settings > Add another PC > Find PCs on my network
On this PC: Settings, Add another PC, Find PCs on my network. A stick PC says "Made with your admin key": press Add. For many at once, Settings, Manage, Add my new sticks.

## Usual mistakes
- A stick links only to the PC that minted it.
- A lost stick: press Mark lost on the page, so a copy of it reaches nothing.
- A stick minted before 2.2.5 cannot take an update: Mint it again.
