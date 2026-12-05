#!/bin/sh
# TOMLIN node, installed on a PC's own Debian from an install stick (PLAN-INSTALLED-NODE.md phase 2; a first version,
# not yet run on a real PC). On the PC, with the stick plugged in:
#   sudo sh /media/<you>/<stick>/tomlin/stick/install.sh
# It copies what the stick carries onto the drive (/opt/tomlin-medium), writes this PC's own node identity with the
# stick's voucher (tools/installnode.ts: the stick's install key never leaves the stick), and adds a service that runs
# the same start script a stick runs (start.sh setup, then run), pointed at the drive. After it, the PC needs no stick:
# it starts the node at every boot, keeps its models on its drive, and waits on the admin PC for its owner's approval
# (Network, Find PCs on my network: Approve, then Add). Run again, it keeps this PC's identity and brings the stick's
# newer files.
set -eu
STICK_TOMLIN=$(cd "$(dirname "$0")/.." && pwd)
MEDIUM=/opt/tomlin-medium
STATE=/var/lib/tomlin-node
UNIT=/etc/systemd/system/tomlin-node-installed.service
say() { printf '%s\n' "$*"; }

# First, before anything else: what TOMLIN does and does not do to the drive.
say "TOMLIN never formats or partitions a drive. Installing Debian is yours to do, and it can wipe the drive it goes on: back up first."
say "This installer only adds TOMLIN to the Debian already on this PC (in $MEDIUM and $STATE)."
say ""
[ "$(id -u)" = 0 ] || { say "Run it as root: sudo sh $0"; exit 1; }
grep -q '^ID=debian' /etc/os-release 2>/dev/null || { say "This installs on Debian only."; exit 1; }
if grep -qw 'tomlin.node=1' /proc/cmdline 2>/dev/null || [ -d /run/live/medium ]; then
  say "This PC was started from the stick itself. Start it from its own drive (with Debian installed), plug the stick in, and run this again."
  exit 1
fi
[ -f "$STICK_TOMLIN/tomlin-node.json" ] || { say "No TOMLIN on this stick ($STICK_TOMLIN): mint it on the admin PC first."; exit 1; }
grep -q '"install"' "$STICK_TOMLIN/tomlin-node.json" || { say "This stick was minted as a live stick only. On the admin PC, mint it again with \"Also an install stick\" ticked."; exit 1; }

say "Copying TOMLIN from the stick onto this PC (a few minutes)..."
mkdir -p "$MEDIUM" "$STATE"
for part in app stick downloads; do
  [ -d "$STICK_TOMLIN/$part" ] || continue
  rm -rf "$MEDIUM/$part.new"
  cp -r "$STICK_TOMLIN/$part" "$MEDIUM/$part.new"
  rm -rf "$MEDIUM/$part"
  mv "$MEDIUM/$part.new" "$MEDIUM/$part"
done

# Node.js, unpacked once from what the stick carries, for the identity step (start.sh unpacks the rest at every start).
NODE_DIR=$MEDIUM/node
if [ ! -x "$NODE_DIR/bin/node" ]; then
  tarball=$(ls "$MEDIUM"/downloads/node-v*-linux-x64.tar.xz 2>/dev/null | head -n1)
  [ -n "$tarball" ] || { say "Node.js is not on this stick: on the admin PC, press Mint again."; exit 1; }
  mkdir -p "$NODE_DIR"
  tar --strip-components=1 -xJf "$tarball" -C "$NODE_DIR"
fi

# This PC's own identity, once (kept when run again): made here, vouched for by the stick.
if [ ! -f "$STATE/tomlin-node.json" ]; then
  "$NODE_DIR/bin/node" "$MEDIUM/app/tools/installnode.ts" "$STICK_TOMLIN/tomlin-node.json" "$STATE/tomlin-node.json" "$(hostname)"
fi
chmod 0600 "$STATE/tomlin-node.json"
# The start script reads the node's config from its medium: this PC's own, never the stick's.
cp -f "$STATE/tomlin-node.json" "$MEDIUM/tomlin-node.json"
chmod 0600 "$MEDIUM/tomlin-node.json"
mkdir -p "$STATE/models"

# The service: the stick's own, pointed at the drive, with no need for the stick's boot entry.
sed -e 's#^ConditionKernelCommandLine=.*#\# Installed on this PC: no boot entry needed.#' \
    -e "s#/run/live/medium/tomlin/stick/start.sh#$MEDIUM/stick/start.sh#g" \
    -e "s#^Environment=TOMLIN_MODELS=.*#Environment=TOMLIN_MODELS=$STATE/models#" \
    -e "s#^Description=.*#Description=TOMLIN node (installed on this PC from an install stick)#" \
    "$MEDIUM/stick/tomlin-node.service" > "$UNIT"
# The medium for the start script, as an Environment line in [Service] (after the others).
sed -i "s#^Environment=TOMLIN_STATE=#Environment=TOMLIN_MEDIUM=$MEDIUM\nEnvironment=TOMLIN_STATE=#" "$UNIT"
systemctl daemon-reload
systemctl enable tomlin-node-installed.service >/dev/null 2>&1
systemctl restart tomlin-node-installed.service || true

say ""
say "TOMLIN is installed on this PC as a node. It starts at every boot; the stick can be taken out."
say "On the admin PC: Network, Find PCs on my network. This PC is listed as waiting: press Approve, then Add."
say "Its setup log: /var/log/tomlin-node-setup.log"
