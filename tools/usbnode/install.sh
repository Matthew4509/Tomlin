#!/bin/sh
# TOMLIN node, installed on a PC's own Debian from an install stick (PLAN-INSTALLED-NODE.md phase 2; a first version,
# not yet run on a real PC). On the PC, with the stick plugged in, as root (sudo -i, or su - on a Debian set up with a
# root password): the stick found read-only by what is on it, opened by a desktop or not (src/usbmint.ts INSTALL_LINES;
# on the stick in plain words as tomlin/INSTALL-ON-DEBIAN.txt), then
#   sh /mnt/stick/tomlin/stick/install.sh
# It copies what the stick carries onto the drive (/opt/tomlin-medium), writes this PC's own node identity with the
# stick's voucher (tools/installnode.ts: the stick's install key never leaves the stick), and adds a service that runs
# the same start script a stick runs (start.sh setup, then run), pointed at the drive. After it, the PC needs no stick:
# it starts the node at every boot, keeps its models on its drive, and waits on the admin PC for its owner's approval
# (Settings, Add another PC, Find PCs on my network: Approve, then Add). Run again, it keeps this PC's identity and brings the stick's
# newer files.
# Its drive mode, "sh install.sh drive", is run by tools/usbnode/driveinstall.sh (Install onto a drive) inside a drive it has
# just wiped and copied the stick's Debian onto, by chroot: no Debian of the owner's is there, the node config is the one
# the stick made for the drive (TOMLIN_INSTALL_NODE: its own identity, src/driveinstall.ts driveNodeConfig), and the
# stick is read where that script opened it (TOMLIN_INSTALL_FROM).
set -eu
# "su -c" keeps the user's PATH, which on Debian has no /usr/sbin (useradd).
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH
MODE=${1:-}
STICK_TOMLIN=${TOMLIN_INSTALL_FROM:-$(cd "$(dirname "$0")/.." && pwd)}
MEDIUM=/opt/tomlin-medium
STATE=/var/lib/tomlin-node
UNIT=/etc/systemd/system/tomlin-node-installed.service
say() { printf '%s\n' "$*"; }
# Run by the stick's "Install TOMLIN onto this PC's Debian" entry (tools/stickinstall.ts) inside this Debian by chroot:
# the PC is running the stick's Linux, not this one, so the service is enabled for the next boot and not started here,
# and the PC's name is this Debian's own (hostname would say the stick's).
CHROOT=${TOMLIN_INSTALL_CHROOT:-}
PC_NAME=$(hostname)
[ "$CHROOT" = 1 ] && PC_NAME=$(head -n1 /etc/hostname 2>/dev/null | tr -d ' \r' || true)
[ -n "$PC_NAME" ] || PC_NAME=$(hostname)

# First, before anything else: what this installer does and does not do to the drive.
if [ "$MODE" = drive ]; then
  say "Adding TOMLIN to the Debian just copied onto this drive (Install onto a drive wiped it for that, after eraseall was typed on the admin PC). This installer formats nothing itself."
else
  say "This installer never formats or partitions a drive. Installing Debian is yours to do, and it can wipe the drive it goes on: back up first."
  say "It only adds TOMLIN to the Debian already on this PC (in $MEDIUM and $STATE)."
fi
say ""
[ "$(id -u)" = 0 ] || { say "Run it as root: sudo sh \"$0\""; say "(If sudo says you are not in the sudoers file, type instead: su -c 'sh \"$0\"' and give the root password.)"; exit 1; }
grep -q '^ID=debian' /etc/os-release 2>/dev/null || { say "This installs on Debian only."; exit 1; }
# (In drive mode it is run from the stick on purpose, inside the drive it is installing onto.)
if [ "$MODE" != drive ] && { grep -qw 'tomlin.node=1' /proc/cmdline 2>/dev/null || [ -d /run/live/medium ]; }; then
  say "This PC was started from the stick itself. Start it from its own drive (with Debian installed), plug the stick in, and run this again."
  exit 1
fi
[ -f "$STICK_TOMLIN/tomlin-node.json" ] || { say "No TOMLIN on this stick ($STICK_TOMLIN): mint it on the admin PC first."; exit 1; }
[ "$MODE" = drive ] || grep -q '"install"' "$STICK_TOMLIN/tomlin-node.json" || { say "This stick was minted as a live stick only. On the admin PC, mint it again with \"Also an install stick\" ticked."; exit 1; }

say "Copying TOMLIN from the stick onto this PC (a few minutes)..."
mkdir -p "$MEDIUM" "$STATE"
for part in app stick downloads; do
  [ -d "$STICK_TOMLIN/$part" ] || continue
  rm -rf "$MEDIUM/$part.new"
  cp -r "$STICK_TOMLIN/$part" "$MEDIUM/$part.new"
  rm -rf "$MEDIUM/$part"
  mv "$MEDIUM/$part.new" "$MEDIUM/$part"
done

# Node.js, unpacked from what the stick carries, for the identity step (start.sh unpacks the rest at every start).
# Not in drive mode: the drive's identity was made on the stick. Unpacked again when the one there came from another
# tarball (an older Node) or was never finished: .tomlin-from names the tarball, written only after tar succeeded.
NODE_DIR=$MEDIUM/node
if [ "$MODE" != drive ]; then
  tarball=$(ls "$MEDIUM"/downloads/node-v*-linux-x64.tar.xz 2>/dev/null | head -n1)
  node_from=$(cat "$NODE_DIR/.tomlin-from" 2>/dev/null || true)
  if [ ! -x "$NODE_DIR/bin/node" ] || { [ -n "$tarball" ] && [ "$node_from" != "$(basename "$tarball")" ]; }; then
    [ -n "$tarball" ] || { say "Node.js is not on this stick: on the admin PC, press Mint again."; exit 1; }
    command -v xz >/dev/null 2>&1 || { say "Node.js on the stick is packed with xz, which this Debian lacks: apt install xz-utils, then run this again."; exit 1; }
    rm -rf "$NODE_DIR"
    mkdir -p "$NODE_DIR"
    tar --strip-components=1 -xJf "$tarball" -C "$NODE_DIR"
    basename "$tarball" > "$NODE_DIR/.tomlin-from"
  fi
fi

# This PC's own identity, once (kept when run again): made here, vouched for by the stick. In drive mode, the one the
# stick made for the drive (its own key pair, on the admin PC's list already: it links as a stick does).
if [ "$MODE" = drive ]; then
  [ -f "${TOMLIN_INSTALL_NODE:-}" ] || { say "No node config was given for this drive."; exit 1; }
  cp -f "$TOMLIN_INSTALL_NODE" "$STATE/tomlin-node.json"
elif [ ! -f "$STATE/tomlin-node.json" ]; then
  "$NODE_DIR/bin/node" "$MEDIUM/app/tools/installnode.ts" "$STICK_TOMLIN/tomlin-node.json" "$STATE/tomlin-node.json" "$PC_NAME"
fi
chmod 0600 "$STATE/tomlin-node.json"
# The start script reads the node's config from its medium: this PC's own, never the stick's.
cp -f "$STATE/tomlin-node.json" "$MEDIUM/tomlin-node.json"
chmod 0600 "$MEDIUM/tomlin-node.json"
mkdir -p "$STATE/models"

# The plain user the service runs as (its User= line). systemd looks that user up before it runs any step of the
# service, the root setup included, so it must be there before the first start: on a stick the boot hook (hook.sh)
# makes it; here nothing else would, and the service failed at once (status 217/USER).
id -u tomlin-node >/dev/null 2>&1 || useradd --system --no-create-home --home-dir "$STATE" --shell /usr/sbin/nologin tomlin-node

# The stick's chat models, only when the owner ticked "Also copy the stick's models to the drive" at Install onto a drive
# (never by itself: one install stick for many PCs would put a copy of every model on each). Each under a .part name
# first, so a copy cut short never looks like a whole model; one already there at its size is left.
if [ "$MODE" = drive ] && [ "${TOMLIN_INSTALL_MODELS:-0}" = 1 ] && [ -d "$STICK_TOMLIN/models" ]; then
  for f in "$STICK_TOMLIN"/models/*.gguf; do
    [ -f "$f" ] || continue
    n=$(basename "$f")
    [ -f "$STATE/models/$n" ] && [ "$(wc -c < "$STATE/models/$n")" = "$(wc -c < "$f")" ] && continue
    say "Copying the model $n from the stick to this drive..."
    cp "$f" "$STATE/models/$n.part" && mv -f "$STATE/models/$n.part" "$STATE/models/$n" || { rm -f "$STATE/models/$n.part"; say "  $n could not be copied: it is left off (the drive may be full)."; }
  done
  chown -R tomlin-node:tomlin-node "$STATE/models" 2>/dev/null || true
fi

# The service: the stick's own, pointed at the drive, with no need for the stick's boot entry.
sed -e 's#^ConditionKernelCommandLine=.*#\# Installed on this PC: no boot entry needed.#' \
    -e "s#/run/live/medium/tomlin/stick/start.sh#$MEDIUM/stick/start.sh#g" \
    -e "s#^Environment=TOMLIN_MODELS=.*#Environment=TOMLIN_MODELS=$STATE/models#" \
    -e "s#^Description=.*#Description=TOMLIN node (installed on this PC from an install stick)#" \
    "$MEDIUM/stick/tomlin-node.service" > "$UNIT"
# The medium for the start script, as an Environment line in [Service] (after the others).
sed -i "s#^Environment=TOMLIN_STATE=#Environment=TOMLIN_MEDIUM=$MEDIUM\nEnvironment=TOMLIN_STATE=#" "$UNIT"
# The node's screen takes tty1 (as the stick's boot hook does, tools/usbnode/hook.sh): no login prompt there while
# TOMLIN's service is on this PC (Alt+F2 still gives one). Only on a drive installed whole: a Debian of the owner's
# keeps its own tty1.
if [ "$MODE" = drive ]; then
  mkdir -p /etc/systemd/system/getty@tty1.service.d
  printf '[Unit]\nConditionPathExists=!%s\n' "$UNIT" > /etc/systemd/system/getty@tty1.service.d/tomlin-node.conf
fi
if [ "$CHROOT" = 1 ]; then
  # What "systemctl enable" makes, made by hand: systemd is not running inside a chroot.
  mkdir -p /etc/systemd/system/multi-user.target.wants
  ln -sf "$UNIT" /etc/systemd/system/multi-user.target.wants/tomlin-node-installed.service
  say "TOMLIN is copied onto this PC's Debian. Its service starts at the PC's next start from its own drive."
  exit 0
fi
systemctl daemon-reload
systemctl enable tomlin-node-installed.service >/dev/null 2>&1

# Said as installed only once it runs: before, a service that failed at its first start was reported as installed.
not_started() {
  say ""
  say "TOMLIN is copied onto this PC, but it did not start. What it said:"
  journalctl -u tomlin-node-installed.service -n 25 --no-pager 2>/dev/null || systemctl status tomlin-node-installed.service --no-pager 2>/dev/null || true
  if [ -f /var/log/tomlin-node-setup.log ]; then
    say ""
    say "The end of its setup log (/var/log/tomlin-node-setup.log):"
    tail -n 15 /var/log/tomlin-node-setup.log
  fi
  say ""
  say "Run this installer again once that is put right: it keeps this PC's identity."
  exit 1
}
say "Starting TOMLIN (its first start fetches a few packages from Debian: a minute or two)..."
systemctl restart tomlin-node-installed.service || not_started
# A start that fails a moment later shows as not active (systemd waits 30 s before it tries again).
sleep 15
systemctl is-active --quiet tomlin-node-installed.service || not_started

say ""
say "TOMLIN is installed on this PC as a node. It starts at every boot; the stick can be taken out."
say "On the admin PC: Settings, Add another PC, Find PCs on my network. This PC is listed as waiting: press Approve, then Add."
say "Its setup log: /var/log/tomlin-node-setup.log"
