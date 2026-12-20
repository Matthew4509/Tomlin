#!/bin/sh
# TOMLIN (Bootable USB, an install stick): the "Install TOMLIN onto this PC's Debian" boot entry's screen, on tty1. Started
# by the boot hook (hook.sh) when the kernel line has tomlin.install=1, as root, on the stick's live system (nothing of
# the live system is kept: that entry has no persistence). Unpacks Node.js from the stick into memory, runs
# tools/stickinstall.ts (the warning, the read-only scan, the install by chroot), then restarts or turns off the PC.
set -u
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH
MEDIUM=${TOMLIN_STICK_ROOT:-/run/live/medium}/tomlin
RUN=/run/tomlin-install
# Not in /run: the live system mounts it noexec, so Node.js unpacked there passed the -x test and was then refused
# (line 46, "Permission denied", on a real install entry). The live root (its overlay in RAM) may run programs, as the
# node entry's /opt/tomlin does.
NODE=${TOMLIN_INSTALL_NODE:-/opt/tomlin-install/node}
mkdir -p "$RUN"
printf '\033[2J\033[H'

finish() {
  echo ""
  echo "Take the stick out, then press Enter: the PC restarts. (Type off and press Enter to turn it off instead.)"
  read -r a || a=""
  case "$a" in
    off|OFF) systemctl poweroff ;;
    *) systemctl reboot ;;
  esac
  sleep 60
  exit 0
}

if [ ! -x "$NODE/bin/node" ]; then
  tarball=$(ls "$MEDIUM"/downloads/node-v*-linux-x64.tar.xz 2>/dev/null | head -n1)
  if [ -z "$tarball" ]; then
    echo "Node.js is not on this stick. On the admin PC: Settings, Bootable USB, Mint again (with \"Also an install stick\" ticked)."
    finish
  fi
  if [ ! -f "$MEDIUM/stick/install.sh" ] || ! grep -q '"install"' "$MEDIUM/tomlin-node.json" 2>/dev/null; then
    echo "This stick was minted as a live stick only. On the admin PC, mint it again with \"Also an install stick\" ticked."
    finish
  fi
  echo "Getting ready (a few seconds)..."
  mkdir -p "$NODE"
  if ! tar --strip-components=1 -xJf "$tarball" -C "$NODE" 2>> "$RUN/install.log"; then
    echo "Node.js could not be unpacked from the stick (see $RUN/install.log). Nothing was changed."
    finish
  fi
  printf '\033[2J\033[H'
fi

"$NODE/bin/node" "$MEDIUM/app/tools/stickinstall.ts"
finish
