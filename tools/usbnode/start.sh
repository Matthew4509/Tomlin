#!/bin/sh
# TOMLIN node (Bootable USB): run by tomlin-node.service at every start. Unpacks what the stick carries (Node.js, the
# llama.cpp builds, TOMLIN itself) into /opt/tomlin when the stick has something new, gets a wired network, opens the
# node's ports to the home network only, installs the few packages the hardware reading and the Vulkan runner need,
# finds an NVIDIA card by itself and puts its driver in (built once, then loaded from a kept copy), sets the clock,
# then starts TOMLIN as a node. Everything it does is logged to /var/log/tomlin-node-setup.log.
#   start.sh setup   as root (the service's ExecStartPre=+): all of the above but TOMLIN itself
#   start.sh run     as the plain user tomlin-node (the service's ExecStart): TOMLIN, the minted copy or the newest
#                    good copy the admin PC sent (pick.sh)
# (The node here is TOMLIN itself, an ordinary linked PC.)
set -u
#   start.sh unpack  only the unpacking, into TOMLIN_OPT from TOMLIN_MEDIUM (a check of a minted stick, on any PC)
MEDIUM=${TOMLIN_MEDIUM:-/run/live/medium/tomlin}
OPT=${TOMLIN_OPT:-/opt/tomlin}
APP=$OPT/app
STATE=${TOMLIN_STATE:-/var/lib/tomlin-node}
LOG=${TOMLIN_SETUP_LOG:-/var/log/tomlin-node-setup.log}
NODE_USER=tomlin-node
MODE=${1:-}
SELF_DIR=$(dirname "$0")

# ---- The node's screen ----
# tty1 is TOMLIN's screen only where no one else's console is: a stick booted as a node (hook.sh) and a drive installed
# whole (install.sh's drive mode); both take tty1's login prompt away with this getty drop-in. On a Debian of the
# owner's with TOMLIN installed beside it, tty1 is the owner's console: it is not cleared, written to or given to the
# service user (who could then read what is typed there). There SCREEN is empty: no screen.
# OWN_PC (yes or no) says the same: a PC that is TOMLIN's own, not a Debian of the owner's.
SCREEN=
OWN_PC=no
if grep -qw 'tomlin.node=1' /proc/cmdline 2>/dev/null || [ -f /etc/systemd/system/getty@tty1.service.d/tomlin-node.conf ]; then SCREEN=/dev/tty1; OWN_PC=yes; fi

# ---- TOMLIN's own folder, kept in the stick's persistence file ----
# Debian's live system never takes persistence from the partition it started from (live-boot puts /run/live/medium on
# its blacklist). A stick made in Rufus without a persistent partition has only that one, so the persistence file made
# below was never used: everything written went to RAM (/run/live/overlay) and was gone at power-off (1 Dec 2026, 2.2.19:
# 6.4 GB of the stick's RAM, models "copied to its drive" among it). So the file is mounted here, and TOMLIN's folder
# (its links, the copies sent from the admin PC, copied models, its data) is kept in it. Linux itself and NVIDIA's driver
# still are not: a stick made in Rufus with a persistent partition keeps those too (live-boot uses that one, and this
# leaves it alone). What is in use goes in KEPT_AS for TOMLIN's log: live, file or none.
KEEP=/run/tomlin-node/keep
KEPT_AS=/run/tomlin-node/persistence
keep_own() {
  medium=${TOMLIN_STICK_ROOT:-/run/live/medium}
  mkdir -p "$(dirname "$KEPT_AS")"
  if grep -q '/run/live/persistence/' /proc/mounts; then echo live > "$KEPT_AS"; return 0; fi
  # Already done at this start (the service started again, or a handed start.sh runs setup after this one).
  mountpoint -q "$STATE" 2>/dev/null && return 0
  if [ ! -f "$medium/persistence" ]; then echo none > "$KEPT_AS"; return 1; fi
  mkdir -p "$KEEP" "$STATE"
  if ! mountpoint -q "$KEEP" 2>/dev/null; then
    if ! mount -o remount,rw "$medium" >> "$LOG" 2>&1; then echo none > "$KEPT_AS"; return 1; fi
    # A power cut can leave it unclean: mended first (exit 1 and 2 mean mended).
    e2fsck -p "$medium/persistence" >> "$LOG" 2>&1
    if ! mount -o loop,noatime "$medium/persistence" "$KEEP" >> "$LOG" 2>&1; then echo none > "$KEPT_AS"; return 1; fi
  fi
  mkdir -p "$KEEP/tomlin-node"
  # The first time: what this start has written to TOMLIN's folder so far goes with it.
  # Marked kept only once the copy went through: a failed copy is said in the log and the folder is not bound.
  if [ ! -e "$KEEP/tomlin-node/.kept" ]; then
    if ! cp -a "$STATE/." "$KEEP/tomlin-node/" >> "$LOG" 2>&1; then
      echo "$(date -Is) Could not copy TOMLIN's folder into the stick's persistence file, so it is not kept this start." >> "$LOG"
      echo none > "$KEPT_AS"; return 1
    fi
    touch "$KEEP/tomlin-node/.kept"
  fi
  if ! mount --bind "$KEEP/tomlin-node" "$STATE" >> "$LOG" 2>&1; then echo none > "$KEPT_AS"; return 1; fi
  echo file > "$KEPT_AS"
  return 0
}
# Before anything reads TOMLIN's folder (the start files a good copy carries are read just below), on the node entries only.
if [ "$MODE" = setup ] && [ "$(id -u)" = 0 ] && grep -qw 'tomlin.node=1' /proc/cmdline 2>/dev/null; then keep_own; fi

# ---- Melody on startup (Mint's tick, off unless ticked): the PC speaker says how this start went (tune.sh) ----
# Started first, before anything here can fail, so a start that never reaches TOMLIN is heard too. The watcher runs as
# a unit of its own: what this step (the service's ExecStartPre) leaves behind is killed when it ends. Already watching
# (a start again after a failure): the one running carries on. Copied to /run by a rename, never over a script running.
# The admin PC's switch (src/melodyswitch.ts) comes first: on or off in TOMLIN's home in the persistent part (TOMLIN runs
# as the plain user, and TOMLIN's folder itself is root's, so the switch could not be written there), read as a plain
# file only, its first few bytes; anything else there, or no file, leaves Mint's tick.
# tomlin:melody-switch (TOMLIN looks for this line: a start script without it cannot take the switch)
MELODY_SET=$STATE/home/melody
melody_wanted() {
  set_to=''
  if [ -f "$MELODY_SET" ] && [ ! -L "$MELODY_SET" ]; then set_to=$(head -c 8 "$MELODY_SET" 2>/dev/null | head -n1 | tr -d '\r ' || true); fi
  case "$set_to" in
    on|off) echo "$set_to" ;;
    *) if grep -q '"melody": *true' "$MEDIUM/tomlin-node.json" 2>/dev/null; then echo on; else echo minted-off; fi ;;
  esac
}
# A stick minted again starts on its new tick: the switch made for the mint before is dropped (its config is not the one
# kept at the last start, .minted below). The home is the plain user's: nothing is removed through a link there.
if [ "$MODE" = setup ] && [ "$(id -u)" = 0 ] && [ -f "$STATE/.minted" ] && [ ! -L "$STATE/.minted" ] && [ -d "$STATE/home" ] && [ ! -L "$STATE/home" ] \
  && ! cmp -s "$MEDIUM/tomlin-node.json" "$STATE/.minted"; then rm -f "$MELODY_SET"; fi
melody_now=''
[ "$MODE" = setup ] && melody_now=$(melody_wanted)
# Switched off: a watcher an older minted start script started before handing over to this one is stopped.
if [ "$MODE" = setup ] && [ "$(id -u)" = 0 ] && [ "$melody_now" = off ]; then systemctl stop tomlin-node-tune >/dev/null 2>&1 || true; fi
if [ "$MODE" = setup ] && [ "$(id -u)" = 0 ] && [ -f "$SELF_DIR/tune.sh" ] && [ "$melody_now" = on ]; then
  tune_unit=$(sed -n 's#^0::.*/\([^/]*\.service\)$#\1#p' /proc/self/cgroup 2>/dev/null | head -n1)
  tune_port=$(sed -n 's/.*"port": *\([0-9]*\).*/\1/p' "$MEDIUM/tomlin-node.json" 2>/dev/null | head -n1)
  if [ -n "$tune_unit" ] && tr -d '\r' < "$SELF_DIR/tune.sh" > /run/tomlin-node-tune.sh.new; then
    # A watcher an older start script started (the minted one, before it handed over to this one) runs its own tune.sh:
    # it is stopped, and this one's started, so a fix to the tune travels with an update too. The same tune.sh running
    # (a start again after a failure): it carries on.
    if ! cmp -s /run/tomlin-node-tune.sh.new /run/tomlin-node-tune.sh; then systemctl stop tomlin-node-tune >/dev/null 2>&1 || true; fi
    mv -f /run/tomlin-node-tune.sh.new /run/tomlin-node-tune.sh &&
    systemd-run --no-block --quiet --collect --unit=tomlin-node-tune --description='TOMLIN node: melody on startup' \
      /bin/sh /run/tomlin-node-tune.sh watch "$tune_unit" "${tune_port:-8741}" >/dev/null 2>&1 || true
  fi
fi

# ---- The start files travel with updates (src/stickupdate.ts), so a change to them never needs the stick minted again ----
# The copy of TOMLIN that last started well ("good", pick.sh) carries its own start.sh, pick.sh and service: they are
# used in place of the minted ones. "setup" prepares them for this start (line ends made plain, in /run, gone at power
# off) and runs them; "run" uses what setup prepared. Start files there that are the same as these, do not read as a
# shell script, or fail their setup are not used: the minted ones carry on, as before.
# The copies are the plain user's to write, and setup runs as root: so root first takes its own copy of each start
# file, then the minted copy of TOMLIN (the stick's, which the plain user cannot change) checks those against the
# release-signed list the copy came by (tools/usbnode/handed.ts). Not the release's as signed: not used.
HANDED=${TOMLIN_HANDED:-/run/tomlin-node/start-files}
HANDED_CHECK=${TOMLIN_HANDED_CHECK:-$MEDIUM/app/tools/usbnode/handed.ts}
handed_node=$OPT/node/bin/node
# The check runs on the Node.js the stick carries, unpacked by root into /opt (in RAM on a stick, so gone at every
# power-off): unpacked here, before the check, the same way as below (its marker makes the step below skip it).
handed_unpack_node() {
  [ -x "$handed_node" ] && return 0
  for f in "$MEDIUM"/downloads/node-v*-linux-x64.tar.xz; do
    [ -f "$f" ] || continue
    rm -rf "$OPT/node" && mkdir -p "$OPT/node" || return 1
    tar --strip-components=1 -xJf "$f" -C "$OPT/node" >> "$LOG" 2>&1 && touch "$OPT/node/.from-$(basename "$f")"
  done
  [ -x "$handed_node" ]
}
if [ -z "${TOMLIN_START_HANDED:-}" ] && [ "$MODE" = setup ]; then
  rm -rf "$HANDED"
  # A plain file only: the plain user could leave a link or a FIFO there (reading a FIFO would hold the start forever).
  g=''
  if [ -f "$STATE/apps/good" ] && [ ! -L "$STATE/apps/good" ]; then g=$(head -c 200 "$STATE/apps/good" 2>/dev/null | head -n1 || true); fi
  case "$g" in */*|*..*) g="" ;; tomlin-[0-9]*) ;; *) g="" ;; esac
  src="$STATE/apps/$g/tools/usbnode"
  if [ -n "$g" ] && [ -f "$src/start.sh" ] && [ -f "$src/pick.sh" ] && [ -f "$src/tomlin-node.service" ]; then
    mkdir -p "$HANDED/signed" && chmod 0700 "$HANDED"
    # Root's own copies, as they are (never through a link), then checked: what the plain user changes later is not read.
    for f in start.sh pick.sh tomlin-node.service driveinstall.sh install.sh tune.sh; do
      [ -f "$src/$f" ] && [ ! -L "$src/$f" ] && cp "$src/$f" "$HANDED/signed/$f"
    done
    [ -f "$STATE/apps/$g/stick-files.json" ] && [ ! -L "$STATE/apps/$g/stick-files.json" ] && cp "$STATE/apps/$g/stick-files.json" "$HANDED/signed/stick-files.json"
    if ! handed_unpack_node || [ ! -f "$HANDED_CHECK" ] || ! why=$("$handed_node" "$HANDED_CHECK" "$HANDED/signed" "$g" 2>&1); then
      echo "$(date -Is) The start files of $g are not used (${why:-the check could not run}): the minted ones are used." >> "$LOG"
      rm -rf "$HANDED"
    fi
  fi
  if [ -n "$g" ] && [ -f "$HANDED/signed/start.sh" ]; then
    for f in start.sh pick.sh tomlin-node.service; do tr -d '\r' < "$HANDED/signed/$f" > "$HANDED/$f"; done
    # Install onto a drive's script, the installer it runs in the drive and the startup melody go with them, when the copy has them.
    for f in driveinstall.sh install.sh tune.sh; do [ -f "$HANDED/signed/$f" ] && tr -d '\r' < "$HANDED/signed/$f" > "$HANDED/$f"; done
    rm -rf "$HANDED/signed"
    chmod 0755 "$HANDED"; chmod 0644 "$HANDED"/*
    if cmp -s "$HANDED/start.sh" "$0" || ! sh -n "$HANDED/start.sh" 2>/dev/null; then
      rm -rf "$HANDED"
    elif TOMLIN_START_HANDED=1 sh "$HANDED/start.sh" setup; then
      exit 0
    else
      echo "$(date -Is) The start files of $g failed their setup: the minted ones are used." >> /var/log/tomlin-node-setup.log
      rm -rf "$HANDED"
    fi
  fi
fi
if [ -z "${TOMLIN_START_HANDED:-}" ] && [ "$MODE" = run ] && [ -f "$HANDED/start.sh" ]; then
  export TOMLIN_START_HANDED=1
  exec sh "$HANDED/start.sh" run
fi

# The ports TOMLIN uses on a node: the link (8741), a cluster's RPC servers (50052 up) and Max mode's lending door.
LINK_PORT=$(sed -n 's/.*"port": *\([0-9]*\).*/\1/p' "$MEDIUM/tomlin-node.json" 2>/dev/null | head -n1)
LINK_PORT=${LINK_PORT:-8741}

# "run": the service's main step, as the plain user (the service ran "setup" as root just before).
if [ "$MODE" = run ]; then
  [ -x "$OPT/node/bin/node" ] || { echo "Node.js is not unpacked: see $LOG"; exit 1; }
  mkdir -p "$TOMLIN_HOME"
  # Copies of TOMLIN sent from the admin PC (src/stickupdate.ts) go here, on the persistent part, never over the minted
  # copy. pick.sh says which one starts; the minted copy when none is good, or when the last one sent never started.
  APPS=$STATE/apps
  mkdir -p "$APPS"
  export TOMLIN_STICK_APPS="$APPS"
  dir=$APP
  pick=$(sh "$(dirname "$0")/pick.sh" "$APPS")
  if [ -n "$pick" ]; then
    dir=$APPS/$pick
    export TOMLIN_STICK_COPY="$pick"
    # The model runners unpacked into the minted copy serve every copy (they are not sent with an update).
    [ -L "$dir/runtime" ] || { rm -rf "$dir/runtime"; ln -s "$APP/runtime" "$dir/runtime"; }
  fi
  cd "$dir" || exit 1
  # The models the stick carries are offered as a models folder (read where they are, never copied).
  [ -n "$SCREEN" ] && export TOMLIN_SCREEN="$SCREEN"
  exec "$OPT/node/bin/node" src/server.ts
fi
if [ "$MODE" = unpack ]; then LOG=${TOMLIN_LOG:-$OPT/setup.log}
elif [ "$(id -u)" != 0 ]; then echo "start.sh setup needs root."; exit 1; fi
mkdir -p "$OPT"
[ "$MODE" = unpack ] || mkdir -p "$STATE"

say() { echo "$*"; echo "$(date -Is) $*" >> "$LOG"; [ "$MODE" != unpack ] && [ -n "$SCREEN" ] && [ -w "$SCREEN" ] && echo "$*" > "$SCREEN"; return 0; }

# ---- What root runs or unpacks from TOMLIN's folder is root's alone, before anything here reads it ----
# The folder itself, the kept packages (debs, dpkg -i below), the kept NVIDIA driver (nvidia, unpacked over / below),
# the NVIDIA fix's installer (nvidia-fix), the mint stamps and an installed PC's own config. A link in place of any of
# its entries is taken away. Before 2.3.41 all of it was the plain user's to write: root's caches are dropped once (the
# packages are fetched again with a network, NVIDIA's driver built again), so nothing planted then is unpacked as root,
# and after that a link, or a file with more than one name (a hard link into the plain user's folders), is never kept.
# root-own: begin
if [ "$MODE" != unpack ]; then
  chown -h root:root "$STATE" && chmod 0755 "$STATE"
  for e in "$STATE"/* "$STATE"/.[!.]*; do [ -L "$e" ] && rm -f "$e"; done
  if [ ! -f "$STATE/.root-own" ]; then
    # The driver fix's mark that NVIDIA's own driver is in (read below: Debian's driver is never built over it) is made
    # again, root's own, holding only a version: without it a driver that stops loading would get Debian's built on top.
    nvfix_in=no nvfix_v=""
    if [ -f "$STATE/nvidia-fix/installed" ] && [ ! -L "$STATE/nvidia-fix" ] && [ ! -L "$STATE/nvidia-fix/installed" ]; then
      # Read for at most 5 s: the folder was the plain user's, and a pipe put in the file's place would never end.
      nvfix_v=$(timeout 5 head -c 20 "$STATE/nvidia-fix/installed" 2>/dev/null | sed -n '1s/^\([0-9][0-9]*\.[0-9][0-9.]*\).*/\1/p')
      # Only a mark holding a version is the driver fix's own (it writes NVIDIA's version there).
      [ -n "$nvfix_v" ] && nvfix_in=yes
    fi
    rm -rf "$STATE/debs" "$STATE/nvidia" "$STATE/nvidia-fix"
    if [ "$nvfix_in" = yes ]; then
      { mkdir "$STATE/nvidia-fix" && chmod 0700 "$STATE/nvidia-fix" && printf '%s\n' "$nvfix_v" > "$STATE/nvidia-fix/installed"; }
    fi
    : > "$STATE/.root-own"
    say "TOMLIN's kept packages and NVIDIA driver copy are made again once: they were not root's own before."
  fi
  for d in debs nvidia nvidia-fix; do
    [ -d "$STATE/$d" ] || continue
    find "$STATE/$d" \( -type l -o \( -type f -links +1 \) -o \( ! -type d ! -type f \) \) -delete 2>/dev/null
    chown -hR root:root "$STATE/$d"
  done
  for f in .minted .minted-app tomlin-node.json .kept .root-own; do [ -e "$STATE/$f" ] && chown -h root:root "$STATE/$f"; done
fi
# root-own: end
[ -n "$SCREEN" ] && [ -w "$SCREEN" ] && printf '\033[2J\033[H' > "$SCREEN"
say "TOMLIN node: starting"

# ---- Unpack: each archive once (a marker per file name, so a stick minted again with new files is unpacked again) ----
# unpack-fns: begin
unpack() { # $1 archive, $2 folder, $3 tar options
  name=$(basename "$1")
  [ -f "$2/.from-$name" ] && return 0
  say "Unpacking $name"
  # Beside the old folder first, then swapped (T66): an archive that cannot be read leaves the old folder as it was.
  rm -rf "$2.new"; mkdir -p "$2.new"
  if tar $3 "$1" -C "$2.new" >> "$LOG" 2>&1 && touch "$2.new/.from-$name"; then rm -rf "$2"; mv "$2.new" "$2"
  else rm -rf "$2.new"; say "  could not unpack $name"; fi
}
# A llama.cpp build into TOMLIN's runtime/<id>: the folder holding llama-server is laid flat there, so TOMLIN finds it
# as it finds the Windows builds (src/runtimes.ts looks in the folder and one folder inside it).
runner() { # $1 archive, $2 runtime id
  dest="$APP/runtime/$2"
  name=$(basename "$1")
  [ -f "$OPT/runners/.from-$2-$name" ] && [ -x "$dest/llama-server" ] && return 0
  say "Unpacking $name"
  tmp="$OPT/runners/tmp-$2"
  rm -rf "$tmp" "$dest.new"; mkdir -p "$tmp" "$dest.new"
  if tar -xzf "$1" -C "$tmp" >> "$LOG" 2>&1; then
    bin=$(dirname "$(find "$tmp" -name llama-server -type f | head -n1)")
    if [ -n "$bin" ] && [ "$bin" != "." ]; then
      # Laid out beside the old build, then swapped (T66): a copy that fails leaves the old build working.
      if cp -a "$bin"/. "$dest.new"/; then rm -rf "$dest"; mv "$dest.new" "$dest" && touch "$OPT/runners/.from-$2-$name"
      else say "  could not unpack $name"; fi
    else say "  $name has no llama-server in it"; fi
  else say "  could not unpack $name"; fi
  rm -rf "$tmp" "$dest.new"
}
# unpack-fns: end

# TOMLIN itself, fresh from the stick each start (a stick minted again brings the new version). Stamped by the stick's
# config and its TOMLIN's package.json: on a PC with Debian installed the config stays the PC's own, so install.sh run
# again with a newer stick is told by the new TOMLIN alone.
# medium-app: begin
app_stamp() { cat "$MEDIUM/tomlin-node.json" "$MEDIUM/app/package.json" 2>/dev/null; }
if [ ! -f "$OPT/.app-stamp" ] || ! app_stamp | cmp -s - "$OPT/.app-stamp"; then
  say "Copying TOMLIN from the stick"
  # Copied beside the old app, then swapped (T66): on a drive install a stick that cannot be read leaves the PC its
  # old TOMLIN, not none.
  rm -rf "$APP.new" "$APP.old"
  if cp -r "$MEDIUM/app" "$APP.new"; then
    { [ ! -e "$APP" ] || mv "$APP" "$APP.old"; } && mv "$APP.new" "$APP" && app_stamp > "$OPT/.app-stamp"
    [ -e "$APP" ] || mv "$APP.old" "$APP"
    rm -rf "$APP.new" "$APP.old"
  else rm -rf "$APP.new"; say "Could not copy TOMLIN from the stick (the stick may be damaged or full): it is copied again at the next start."; fi
fi
# medium-app: end
# A stick minted again starts on what was minted: copies sent from the admin PC before that are removed. Told by the
# stamp kept in TOMLIN's folder, not the one in /opt (in RAM, gone at every start): with TOMLIN's folder kept, that one
# would have removed every copy sent, at every start.
if [ "$MODE" != unpack ] && ! cmp -s "$MEDIUM/tomlin-node.json" "$STATE/.minted"; then
  rm -rf "$STATE/apps"
  cp -f "$MEDIUM/tomlin-node.json" "$STATE/.minted"
fi
# The same for install.sh run again with a stick carrying another TOMLIN (the config, so .minted, stays the PC's own):
# the copies sent before are removed, so the stick's TOMLIN starts, as install.sh says. The first start that keeps this
# stamp only writes it (nothing sent before it is removed then).
# minted-app: begin
minted_app=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$MEDIUM/app/package.json" 2>/dev/null | head -n1)
if [ "$MODE" != unpack ] && [ -n "$minted_app" ]; then
  if [ -f "$STATE/.minted-app" ] && [ "$(head -n1 "$STATE/.minted-app")" != "$minted_app" ] && [ -d "$STATE/apps" ]; then
    rm -rf "$STATE/apps"
    say "This PC's TOMLIN is now the stick's $minted_app: the copies the admin PC sent before are removed."
  fi
  printf '%s\n' "$minted_app" > "$STATE/.minted-app"
fi
# minted-app: end
cp -f "$MEDIUM/tomlin-node.json" "$OPT/tomlin-node.json"
mkdir -p "$OPT/runners"
for f in "$MEDIUM"/downloads/node-v*-linux-x64.tar.xz; do [ -f "$f" ] && unpack "$f" "$OPT/node" "--strip-components=1 -xJf"; done
# Two CPU builds, each into the runtime id that pins it (runtimes.json): b12977 reads Qwen 4, the older one all else.
for f in "$MEDIUM"/downloads/llama-*-bin-ubuntu-x64.tar.gz; do
  [ -f "$f" ] || continue
  case "$(basename "$f")" in
    llama-b12977-*) runner "$f" llama-cpu2 ;;
    *) runner "$f" llama-cpu ;;
  esac
done
# Two Vulkan builds, each into the runtime id that pins it (runtimes.json): b12977 reads Qwen 4, the older one all else.
for f in "$MEDIUM"/downloads/llama-*-bin-ubuntu-vulkan-x64.tar.gz; do
  [ -f "$f" ] || continue
  case "$(basename "$f")" in
    llama-b12977-*) runner "$f" llama-vulkan2 ;;
    *) runner "$f" llama-vulkan ;;
  esac
done
for f in "$MEDIUM"/downloads/llama-*-bin-ubuntu-cuda-*-x64.tar.gz; do
  [ -f "$f" ] || continue
  runner "$f" llama-cuda
  for r in "$MEDIUM"/downloads/cudart-llama-*-ubuntu-cuda-*-x64.tar.gz; do
    [ -f "$r" ] || continue
    # The CUDA runtime goes next to the programs (they find their libraries in their own folder).
    [ -f "$APP/runtime/llama-cuda/.from-$(basename "$r")" ] || { tar -xzf "$r" -C "$APP/runtime/llama-cuda" --strip-components=1 >> "$LOG" 2>&1 && touch "$APP/runtime/llama-cuda/.from-$(basename "$r")"; }
  done
done
find "$APP/runtime" -type f \( -name 'llama-*' -o -name '*rpc-server' \) -exec chmod 0755 {} + 2>/dev/null
[ "$MODE" = unpack ] && { say "Unpacked into $OPT"; exit 0; }
if [ ! -x "$OPT/node/bin/node" ]; then say "Node.js is not on this stick: on the admin PC, Settings, Bootable USB, press Mint again."; sleep 600; exit 1; fi
# A stick minted again, or start files sent with an update (above), may carry a changed service: put it in place for the
# next start. It is the one beside this script: the minted one, or the one the good copy carries.
SERVICE="$SELF_DIR/tomlin-node.service"
[ -f "$SERVICE" ] || SERVICE="$MEDIUM/stick/tomlin-node.service"
if ! cmp -s "$SERVICE" /etc/systemd/system/tomlin-node.service; then
  cp -f "$SERVICE" /etc/systemd/system/tomlin-node.service && systemctl daemon-reload >> "$LOG" 2>&1
fi

# ---- Persistence: a file on the stick, made once ----
# The node entries already ask for persistence (src/usbmenu.ts). A stick made in Rufus with no persistent partition has
# none, so the node would forget its links, its updates and copied models at every power-off. A file called
# "persistence" (a Linux file system in a file) is made here in the stick's free space, once, and TOMLIN's own folder is
# kept in it (keep_own, at the top: Debian's live system itself never uses a file on the partition it started from).
# FAT32 (Rufus's usual choice) holds at most 4 GB in one file: models copied to the stick's drive must fit in that;
# streamed models are held in RAM anyway.
ROOT=${TOMLIN_STICK_ROOT:-/run/live/medium}
make_persistence() {
  fs=$(findmnt -no FSTYPE "$ROOT" 2>/dev/null)
  case "$fs" in
    vfat) cap=4095 ;;
    exfat|ntfs|ntfs3|fuseblk|ext2|ext3|ext4) cap=16384 ;;
    *) say "Persistence: this stick's file system (${fs:-not known}) cannot hold a persistence file. Make the stick again in Rufus with a persistent partition."; return 0 ;;
  esac
  if ! mount -o remount,rw "$ROOT" >> "$LOG" 2>&1; then
    say "Persistence: the stick could not be written to here (written in DD mode?). Make the stick again in Rufus with a persistent partition."
    return 0
  fi
  free=$(df -B1M --output=avail "$ROOT" 2>/dev/null | tail -n1 | tr -d ' ')
  size=$(( ${free:-0} - 512 ))
  [ "$size" -gt "$cap" ] && size=$cap
  if [ "$size" -lt 2048 ]; then
    say "Persistence: only ${free:-0} MB free on the stick, and it needs about 2.5 GB. Free some room on the stick (or use a bigger one), then start again."
    mount -o remount,ro "$ROOT" >> "$LOG" 2>&1
    return 0
  fi
  say "Making this stick keep its links, updates and drivers over a power-off: a persistence file of $(( size / 1024 )) GB (once, a few minutes)..."
  part="$ROOT/persistence.part"
  rm -f "$part"
  mnt=$(mktemp -d)
  if dd if=/dev/zero of="$part" bs=1M count="$size" conv=fsync status=none >> "$LOG" 2>&1 \
    && mkfs.ext4 -q -F -L persistence "$part" >> "$LOG" 2>&1 \
    && mount -o loop "$part" "$mnt" >> "$LOG" 2>&1; then
    echo '/ union' > "$mnt/persistence.conf"
    umount "$mnt"
    mv -f "$part" "$ROOT/persistence" && sync
    rmdir "$mnt"
    # Used at once: nothing needs a restart, since Debian's live system would not take it anyway.
    if keep_own; then say "Persistence file made: TOMLIN's own folder is kept in it from now on."
    else say "Persistence file made, but it could not be opened here (see $LOG). TOMLIN starts without it."; fi
    return 0
  fi
  rm -f "$part"
  rmdir "$mnt" 2>/dev/null
  mount -o remount,ro "$ROOT" >> "$LOG" 2>&1
  say "Persistence: the file could not be made (see $LOG). TOMLIN starts without it."
}
if grep -q '/run/live/persistence/' /proc/mounts; then
  say "Persistence: on (links, updates, copied models and drivers are kept over a power-off)."
elif ! grep -qw persistence /proc/cmdline; then
  : # Not a TOMLIN node entry: the stick's own entries are left as they are.
elif [ -e "$ROOT/persistence" ]; then
  if [ "$(cat "$KEPT_AS" 2>/dev/null)" = file ]; then
    say "Persistence: TOMLIN's own folder is kept in the stick's persistence file (links, updates, its data, models copied to the stick up to about 4 GB, and copies of the packages and NVIDIA's driver it put in, put back at each start). Linux updates are not kept: for those, make the stick in Rufus with a persistent partition."
  else
    say "Persistence: this stick has a persistence file, but it could not be opened at this start (see $LOG). The node forgets what was copied to it at power-off."
  fi
else
  make_persistence
fi

# ---- Network: a wired card with DHCP ----
# tomlin-wired: begin
# An earlier start.sh wrote this file on every kind of PC when no address came (T9-03). On a Debian of the owner's
# (not a stick node, not a drive installed whole) it is taken away again at this start, only when it is TOMLIN's own
# (a plain file, word for word what start.sh wrote), and the log says so. systemd-networkd, if it runs, stops using it
# at its next start; this PC's own network setup carries on as it was.
if [ "$OWN_PC" = no ] && [ -f /etc/systemd/network/20-tomlin-wired.network ] && [ ! -L /etc/systemd/network/20-tomlin-wired.network ] \
  && printf '[Match]\nName=en* eth*\n\n[Network]\nDHCP=yes\n' | cmp -s - /etc/systemd/network/20-tomlin-wired.network; then
  rm -f /etc/systemd/network/20-tomlin-wired.network \
    && echo "$(date -Is) Removed /etc/systemd/network/20-tomlin-wired.network, written by an earlier TOMLIN: this PC's own network setup looks after its network." >> "$LOG"
fi
# tomlin-wired: end
have_ip() { ip -4 -o addr show scope global 2>/dev/null | grep -q inet; }
# live-boot sets the wired cards to DHCP itself (ifupdown): give it time before starting a DHCP client of our own,
# so two clients never fight over one card.
if ! have_ip; then
  say "Looking for a network (cable)..."
  for i in $(seq 1 45); do have_ip && break; sleep 1; done
fi
# Only on a PC that is TOMLIN's own (OWN_PC: a stick booted as a node, or a drive installed whole). On a Debian of the
# owner's the network is its own (NetworkManager or ifupdown, Wi-Fi perhaps): no networkd file is written and no
# networkd or DHCP client is started beside them.
if ! have_ip && [ "$OWN_PC" = no ]; then
  echo "$(date -Is) No address in 45 s: this PC's own network setup is left to bring one (no networkd started)." >> "$LOG"
elif ! have_ip; then
  mkdir -p /etc/systemd/network
  printf '[Match]\nName=en* eth*\n\n[Network]\nDHCP=yes\n' > /etc/systemd/network/20-tomlin-wired.network
  systemctl start systemd-networkd >> "$LOG" 2>&1 || true
  for i in $(seq 1 30); do have_ip && break; sleep 1; done
  if ! have_ip; then
    for dev in $(ls /sys/class/net | grep -E '^(en|eth)'); do
      ip link set "$dev" up 2>/dev/null
      if command -v dhclient >/dev/null; then dhclient -1 "$dev" >> "$LOG" 2>&1 &
      elif command -v dhcpcd >/dev/null; then dhcpcd -1 "$dev" >> "$LOG" 2>&1 &
      fi
    done
    for i in $(seq 1 20); do have_ip && break; sleep 1; done
  fi
  # systemd-networkd does not write /etc/resolv.conf here (no systemd-resolved): take the name servers from its lease.
  if have_ip && ! grep -q '^nameserver' /etc/resolv.conf 2>/dev/null; then
    dns=$(grep -h '^DNS=' /run/systemd/netif/leases/* 2>/dev/null | head -n1 | cut -d= -f2)
    [ -n "$dns" ] && for d in $dns; do echo "nameserver $d"; done > /etc/resolv.conf
  fi
fi
have_ip && say "Network: $(ip -4 -o addr show scope global | awk '{print $4}' | tr '\n' ' ')" || say "No network yet: plug in a cable. TOMLIN starts anyway."

# ---- The clock ----
# Linked PCs refuse sealed requests when the two clocks differ by over 10 minutes, and a PC that also runs Windows
# keeps its hardware clock in local time. So the clock is set once from the network (from a web server's Date line;
# the hardware clock is not written, so Windows' own time stays as it was). Without the internet, the admin PC follows
# this node's clock (src/link.ts learnClock).
if have_ip && getent hosts deb.debian.org >/dev/null 2>&1; then
  d=$("$OPT/node/bin/node" -e "fetch('http://deb.debian.org/', { method: 'HEAD', signal: AbortSignal.timeout(8000) }).then(r => console.log(r.headers.get('date') ?? '')).catch(() => undefined)" 2>/dev/null)
  if [ -n "$d" ] && date -u -s "$d" >/dev/null 2>&1; then say "Clock set from the network: $(date -u '+%Y-%m-%d %H:%M') UTC"
  else say "  the clock could not be set from the network: the admin PC follows this node's clock."; fi
fi

# ---- Packages: the hardware reading, Vulkan and the firewall ----
# Marked done in the system itself (/var/lib), not in TOMLIN's folder: a stick with only a persistence file keeps
# TOMLIN's folder but loses the packages at power-off, and a mark kept there said "done" at every start after the first
# (2 Dec 2026: no firewall, no Vulkan and no pciutils from the second start on). The packages fetched are kept in
# TOMLIN's folder, so a later start puts them back in seconds, with no network.
online() { have_ip && getent hosts deb.debian.org >/dev/null 2>&1; }
# This stick's image: its kernel and a sum of the live image's package list (a newer Debian point release can keep the
# kernel's name but carry newer libraries). Copies kept for another image are not used.
IMAGE=$(uname -r)-$(cksum < "$ROOT/live/filesystem.packages" 2>/dev/null | cut -d' ' -f1)
[ "$IMAGE" = "$(uname -r)-" ] && IMAGE=$(uname -r)-$(tr -c 'a-z0-9.' '_' < /etc/debian_version 2>/dev/null)
PKG_MARK=/var/lib/tomlin-packages-1
# Kept per image: a stick minted again from a newer Debian image fetches its own (the old ones are removed then).
PKG_KEPT=$STATE/debs/packages-1-$IMAGE
PKGS="pciutils dmidecode libgomp1 libvulkan1 mesa-vulkan-drivers vulkan-tools nftables"
if [ ! -f "$PKG_MARK" ]; then
  export DEBIAN_FRONTEND=noninteractive
  put_back=no
  if ls "$PKG_KEPT"/*.deb >/dev/null 2>&1; then
    if dpkg -i "$PKG_KEPT"/*.deb >> "$LOG" 2>&1; then put_back=yes
    else
      # They no longer fit this system: dropped, and whatever dpkg left half-done is mended below with a network.
      say "  the kept packages did not fit this system (see $LOG): fetched again."
      rm -rf "$PKG_KEPT"
    fi
  fi
  if [ "$put_back" = yes ]; then
    touch "$PKG_MARK"
    say "Hardware reading, Vulkan and firewall packages put back from the stick's kept copy."
  elif online; then
    say "Installing the hardware reading, Vulkan and firewall packages (a minute or two)..."
    apt-get clean >> "$LOG" 2>&1
    apt-get -y -f install >> "$LOG" 2>&1
    if apt-get update >> "$LOG" 2>&1 && apt-get install -y --no-install-recommends -o APT::Keep-Downloaded-Packages=true $PKGS >> "$LOG" 2>&1; then
      touch "$PKG_MARK"
      if ls /var/cache/apt/archives/*.deb >/dev/null 2>&1; then
        rm -rf "$PKG_KEPT.part"; mkdir -p "$PKG_KEPT.part"
        if cp /var/cache/apt/archives/*.deb "$PKG_KEPT.part/" 2>> "$LOG"; then for o in "$STATE"/debs/packages-1*; do case "$o" in *.part) ;; *) rm -rf "$o" ;; esac; done; mv "$PKG_KEPT.part" "$PKG_KEPT"; else rm -rf "$PKG_KEPT.part"; fi
      fi
    else say "  the packages did not install (see $LOG): TOMLIN runs on the CPU until they do."; fi
  else say "No network for the hardware reading, Vulkan and firewall packages: TOMLIN runs on the CPU, and only TOMLIN itself guards its ports, until a start with a cable."; fi
fi

# ---- The firewall: the node's ports answer the home network only (after the packages: nftables comes with them) ----
# Debian's live system has no firewall rules of its own (everything is let in). TOMLIN's link port and a cluster's RPC
# servers are let in from home-network addresses only; everything else stays as Debian has it. TOMLIN itself also
# refuses any address that is not on the home network (src/share.ts isPrivateAddress).
if command -v nft >/dev/null 2>&1; then
  nft delete table inet tomlin 2>/dev/null
  if nft -f - >> "$LOG" 2>&1 <<EOF
table inet tomlin {
  set home4 { type ipv4_addr; flags interval; elements = { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16, 127.0.0.0/8 } }
  chain input {
    type filter hook input priority 0; policy accept;
    tcp dport { $LINK_PORT, 50052-50099 } ip saddr != @home4 drop
    tcp dport { $LINK_PORT, 50052-50099 } ip6 saddr != { fe80::/10, fc00::/7, ::1 } drop
  }
}
EOF
  then say "Firewall: port $LINK_PORT and 50052-50099 open to the home network only."
  else say "  the firewall rules did not load (see $LOG): TOMLIN still refuses addresses outside the home network."; fi
fi

# ---- An NVIDIA card: found at every start, its driver built once and then loaded from a kept copy ----
# One boot entry for every PC (2 Dec 2026; before, a second entry had to be picked by hand, and the driver built there
# was lost at power-off on a stick with only a persistence file). A card is looked for on the PCI bus (vendor 10de, a
# display device: no package needed). With no driver loaded:
#  - a kept copy for this kernel (TOMLIN's folder, or one put on the stick in nvidia/) is unpacked and loaded: seconds;
#  - else, with a network, Debian's driver is built once in the background (below, 10-20 minutes) while
#    TOMLIN starts on the CPU and Vulkan; what the build added to the system is kept as that copy, and TOMLIN restarts
#    to use the card;
#  - Secure Boot on: the driver built here is unsigned and would not load, so nothing is tried.
# Sticks minted from one Debian image share its kernel (held, never updated), so one copy fits them all.
# nvidia-own: begin
# NVIDIA's own driver, put in by the driver fix (below), is in: its mark, or the uninstaller NVIDIA's installer leaves (a
# PC whose first 2.3.41 start dropped the mark). Says the driver's version when it is known; false when neither is there.
NV_UNINSTALL=${NV_UNINSTALL:-/usr/bin/nvidia-uninstall}
nvidia_own() {
  if [ -f "$STATE/nvidia-fix/installed" ]; then
    timeout 5 head -c 20 "$STATE/nvidia-fix/installed" 2>/dev/null | sed -n '1s/^\([0-9][0-9]*\.[0-9][0-9.]*\).*/\1/p'
  elif [ -x "$NV_UNINSTALL" ]; then
    modinfo -F version nvidia 2>/dev/null | sed -n '1s/^\([0-9][0-9]*\.[0-9][0-9.]*\).*/\1/p'
  else
    return 1
  fi
  return 0
}
# nvidia-own: end
NV_KERNEL=$(uname -r)
NV_NAME=nvidia-driver-$IMAGE.tar.gz
NV_KEPT=$STATE/nvidia/$NV_NAME
# A build that failed for this image is not tried again at every start (10-20 minutes each): only after 7 days, or on a
# stick minted again. Deleting the file tries again at the next start.
NV_FAILED=$STATE/nvidia/failed-$IMAGE
NV_RUN=/run/tomlin-node/nvidia
nvidia_card() {
  for d in "${TOMLIN_PCI:-/sys/bus/pci/devices}"/*; do
    [ "$(cat "$d/vendor" 2>/dev/null)" = 0x10de ] || continue
    case "$(cat "$d/class" 2>/dev/null)" in 0x03*) return 0 ;; esac
  done
  return 1
}
nvidia_nodes() {
  modprobe nvidia_uvm >> "$LOG" 2>&1
  modprobe nvidia_modeset >> "$LOG" 2>&1
  # The device files CUDA and Vulkan open (/dev/nvidia0, nvidiactl, nvidia-uvm): made as root here.
  command -v nvidia-modprobe >/dev/null 2>&1 && nvidia-modprobe -u -c=0 >> "$LOG" 2>&1
  command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L >> "$LOG" 2>&1
  return 0
}
nvidia_restore() { # $1 the kept copy
  t0=$(date +%s)
  tar -xzpf "$1" -C / >> "$LOG" 2>&1 || return 1
  depmod -a "$NV_KERNEL" >> "$LOG" 2>&1
  ldconfig >> "$LOG" 2>&1
  # nouveau holds the card on an installed Debian; on a live stick it is not loaded and this does nothing.
  modprobe -r nouveau >> "$LOG" 2>&1
  modprobe nvidia >> "$LOG" 2>&1 || return 1
  nvidia_nodes
  say "NVIDIA's driver loaded from the kept copy in $(( $(date +%s) - t0 )) s."
}
# The background build (systemd-run, as root): Debian's driver from contrib and non-free, then what it added to the
# system (/etc and /usr, found by the live system's overlay: files made since the build began) kept as one copy in
# TOMLIN's folder, so later starts unpack it in seconds with no network. Kernel headers, compilers, docs and apt's and
# dpkg's own state are left out (the copy is a few hundred MB of the persistence file's 4 GB).
cat > /run/tomlin-nvidia-build.sh <<'NVBUILD'
#!/bin/sh
OUT=$1
# How the stick keeps things (KEPT_AS): file (the copy goes in TOMLIN's folder), live (a persistent partition keeps the
# driver itself), none (nothing is kept).
KEPT=$2
# Where a failure is remembered (with KEPT file only: elsewhere it would be in RAM, gone at power-off anyway).
FAILED=$3
# The node's screen (start.sh's SCREEN), or empty for none (TOMLIN installed on a Debian of the owner's).
SCREEN=${4:-}
K=$(uname -r)
LOG=${TOMLIN_SETUP_LOG:-/var/log/tomlin-node-setup.log}
R=/run/tomlin-node/nvidia
say() { echo "$(date -Is) NVIDIA: $*" >> "$LOG"; [ -n "$SCREEN" ] && [ -w "$SCREEN" ] && echo "NVIDIA: $*" > "$SCREEN"; return 0; }
fail() {
  echo failed > "$R/state"
  say "$*"
  [ "$KEPT" = file ] && [ -n "$FAILED" ] && { mkdir -p "$(dirname "$FAILED")"; echo "$*" > "$FAILED"; }
  exit 0
}
# Debian's live tools can make update-initramfs write the stick's own /live/initrd.img (the medium is writable while
# the persistence file is open): a power cut then, or a bad initrd, and the stick would not start. The driver needs no
# new initrd (nouveau is kept off on the boot line), so it is a no-op while the build runs, and put back after.
# On a live stick only: a PC with Debian installed (install.sh) needs its own initrd made again, as Debian does it.
UI=/usr/sbin/update-initramfs
LIVE=no
[ -d "${TOMLIN_STICK_ROOT:-/run/live/medium}" ] && LIVE=yes
if [ "$LIVE" = yes ] && [ -f "$UI" ] && [ ! -f "$UI.tomlin-real" ]; then
  mv "$UI" "$UI.tomlin-real" && printf '#!/bin/sh\nexit 0\n' > "$UI" && chmod 0755 "$UI"
fi
put_ui_back() { [ -f "$UI.tomlin-real" ] && mv -f "$UI.tomlin-real" "$UI"; }
trap put_ui_back EXIT
export DEBIAN_FRONTEND=noninteractive
stamp=$R/build-began
: > "$stamp"
sleep 1
for f in /etc/apt/sources.list.d/debian.sources /etc/apt/sources.list; do
  [ -f "$f" ] && sed -i -E '/^(Components:|deb )/ { / contrib( |$)/! s/ main( |$)/ main contrib\1/; / non-free( |$)/! s/ main contrib( |$)/ main contrib non-free\1/; / non-free-firmware( |$)/! s/ non-free( |$)/ non-free non-free-firmware\1/ }' "$f"
done
apt-get update >> "$LOG" 2>&1
# A stick's kernel is fixed until it is minted again; a PC with Debian installed updates its own.
if [ "$LIVE" = yes ]; then
  apt-cache show "linux-headers-$K" >/dev/null 2>&1 || fail "Debian has moved past this stick's kernel ($K), so the driver cannot be built for it. Write the newest Debian live image to the stick with Rufus and mint it again."
else
  apt-cache show "linux-headers-$K" >/dev/null 2>&1 || fail "Debian has moved past this PC's kernel ($K), so the driver cannot be built for it. Update this Debian (as root: apt update, then apt full-upgrade) and restart: the driver is built for the new kernel."
fi
say "building Debian's driver for kernel $K (10-20 minutes)..."
base="linux-headers-$K nvidia-driver nvidia-vulkan-icd nvidia-smi firmware-misc-nonfree"
# libcuda1 (CUDA), nvidia-modprobe (the device files) and the GSP firmware (newer cards) by name; no recommended extras
# (nvidia-settings, a desktop's parts). A Debian without some of these names gets the rest.
NR="--no-install-recommends"
apt-get install -y $NR $base libcuda1 nvidia-modprobe firmware-nvidia-gsp >> "$LOG" 2>&1 \
  || apt-get install -y $NR $base libcuda1 nvidia-modprobe >> "$LOG" 2>&1 \
  || apt-get install -y $base >> "$LOG" 2>&1 \
  || fail "the driver did not install (see $LOG)."
apt-get clean >> "$LOG" 2>&1
put_ui_back
modprobe -r nouveau >> "$LOG" 2>&1
if ! modprobe nvidia >> "$LOG" 2>&1; then
  # A PC with Debian installed has its desktop on nouveau until it starts again (nouveau is not kept off on its boot line).
  [ "$LIVE" = no ] && { echo restart > "$R/state"; say "the driver is installed: restart this PC once to use the card."; exit 0; }
  fail "the driver installed but did not load (see $LOG): Secure Boot on, or a card Debian's driver no longer supports"
fi
modprobe nvidia_uvm >> "$LOG" 2>&1
command -v nvidia-modprobe >/dev/null 2>&1 && nvidia-modprobe -u -c=0 >> "$LOG" 2>&1
nvidia-smi -L >> "$LOG" 2>&1
echo loaded > "$R/state"
upper=$(awk '$2 == "/" && $3 == "overlay" { print $4 }' /proc/mounts | tr ',' '\n' | sed -n 's/^upperdir=//p' | head -n1)
if [ "$KEPT" = live ]; then
  say "the driver is in, and the stick's persistent partition keeps it."
elif [ "$KEPT" != file ] || [ -z "$OUT" ] || [ -z "$upper" ] || [ ! -d "$upper" ]; then
  say "the driver is in for this start; no copy could be kept (no persistence file here), so it is built again at the next start."
else
  (cd "$upper" && find ./etc ./usr ./lib -cnewer "$stamp" \( -type f -o -type l \) 2>/dev/null) \
    | grep -Ev '^\./(etc/apt|usr/src|usr/include|usr/lib/gcc|usr/libexec/gcc|usr/share/doc|usr/share/man|usr/share/locale|usr/share/info)/' \
    | grep -Ev '^\./etc/((passwd|group|shadow|gshadow|subuid|subgid)-?|resolv\.conf|ld\.so\.cache|machine-id|adjtime)$|^\./usr/sbin/update-initramfs' > "$R/files"
  mkdir -p "$(dirname "$OUT")"
  # Written whole, and only while a quarter of a GB stays free for TOMLIN's own folder (its models share the file).
  if [ -s "$R/files" ] && tar -czf "$OUT.part" -C / -T "$R/files" >> "$LOG" 2>&1 \
    && [ "$(df -B1M --output=avail "$(dirname "$OUT")" 2>/dev/null | tail -n1 | tr -d ' ')" -ge 256 ] 2>/dev/null \
    && mv -f "$OUT.part" "$OUT"; then
    # A copy for an older kernel (the stick minted again since) is no use any more.
    find "$(dirname "$OUT")" -maxdepth 1 \( -name 'nvidia-driver-*.tar.gz' ! -name "$(basename "$OUT")" -o -name 'failed-*' \) -delete 2>/dev/null
    say "kept a copy of the driver ($(( $(stat -c %s "$OUT") / 1048576 )) MB, $(grep -c . "$R/files") files): later starts load it in seconds, with no network."
  else
    rm -f "$OUT.part"
    say "the driver is in for this start, but its copy could not be kept (see $LOG; the persistence file may be full): it is built again at the next start."
  fi
fi
say "restarting TOMLIN to use the card."
# The stick's service, or the one install.sh made on a PC with Debian installed.
for u in tomlin-node tomlin-node-installed; do
  systemctl is-active --quiet "$u" && systemctl restart "$u" >> "$LOG" 2>&1
done
NVBUILD
chmod 0700 /run/tomlin-nvidia-build.sh
mkdir -p "$NV_RUN"
if nvidia_card && [ ! -e /proc/driver/nvidia/version ]; then
  sb=$(od -An -t u1 /sys/firmware/efi/efivars/SecureBoot-* 2>/dev/null | awk '{print $NF}')
  found=""
  for f in "$NV_KEPT" "$MEDIUM/nvidia/$NV_NAME"; do [ -f "$f" ] && { found=$f; break; }; done
  # nvidia-pick: begin
  nv_own=""
  if [ "$sb" = "1" ]; then
    echo secureboot > "$NV_RUN/state"
    say "An NVIDIA card is in this PC, but Secure Boot is on: NVIDIA's driver built here is not signed and would not load. Turn Secure Boot off in this PC's firmware once; until then the card is not used (its processor and memory are lent)."
  elif nv_v=$(nvidia_own); then
    # NVIDIA's own driver, put in by the driver fix (below): neither a kept copy of Debian's driver (made before the fix)
    # is unpacked over it, nor Debian's built.
    nv_own=yes
    # Installed but not loaded yet (the fix put it in without a restart, say): loaded once now.
    if modprobe nvidia >> "$LOG" 2>&1; then
      nvidia_nodes
      echo loaded > "$NV_RUN/state"
    else
      echo failed > "$NV_RUN/state"
      say "NVIDIA's own driver${nv_v:+ $nv_v} is installed here but did not load (a new kernel DKMS could not build it for, or Secure Boot). See $LOG; the admin PC's Graphics card check says more."
    fi
  elif [ -n "$found" ]; then
    if nvidia_restore "$found"; then echo loaded > "$NV_RUN/state"
    else
      say "  the kept copy of NVIDIA's driver did not load (see $LOG): it is built again."
      [ "$found" = "$NV_KEPT" ] && rm -f "$NV_KEPT"
      found=""
    fi
  fi
  if [ "$sb" != "1" ] && [ -z "$found" ] && [ -z "$nv_own" ]; then
    if systemctl is-active --quiet tomlin-nvidia-build 2>/dev/null; then
      echo building > "$NV_RUN/state"
      say "NVIDIA's driver is still being built in the background."
    elif [ -f "$NV_FAILED" ] && [ -n "$(find "$NV_FAILED" -mtime -7 2>/dev/null)" ]; then
      echo failed > "$NV_RUN/state"
      say "An NVIDIA card is in this PC, but building its driver failed at an earlier start ($(head -c 300 "$NV_FAILED")). It is tried again after 7 days, or on a stick minted again."
    elif online; then
      if systemd-run --unit=tomlin-nvidia-build --collect --no-block --property=Nice=10 /bin/sh /run/tomlin-nvidia-build.sh "$NV_KEPT" "$(cat "$KEPT_AS" 2>/dev/null)" "$NV_FAILED" "$SCREEN" >> "$LOG" 2>&1; then
        echo building > "$NV_RUN/state"
        say "An NVIDIA card is in this PC: its driver is being built once in the background (10-20 minutes). TOMLIN starts now on the CPU and restarts by itself to use the card when the driver is in."
      else
        echo failed > "$NV_RUN/state"
        say "  the build of NVIDIA's driver could not be started (see $LOG)."
      fi
    else
      echo offline > "$NV_RUN/state"
      say "An NVIDIA card is in this PC, but its driver is not here yet and there is no network to fetch it: plug in a cable and start again (once). Until then the card is not used."
    fi
  fi
  # nvidia-pick: end
elif [ -e /proc/driver/nvidia/version ]; then
  echo loaded > "$NV_RUN/state"
  nvidia_nodes
fi

# ---- The plain user TOMLIN runs as, its folders, and what only root can read ----
id -u "$NODE_USER" >/dev/null 2>&1 || useradd --system --no-create-home --home-dir "$STATE" --shell /usr/sbin/nologin "$NODE_USER" >> "$LOG" 2>&1
# The graphics cards: Vulkan and CUDA open /dev/dri and /dev/nvidia*.
for g in video render; do getent group "$g" >/dev/null 2>&1 && usermod -aG "$g" "$NODE_USER" >> "$LOG" 2>&1; done
# TOMLIN's folder is root's, and so is what root runs or unpacks from it (made so near the start, "root-own" above).
# Everything else in it is the plain user's: its home (chats, models, backups), the copies sent from the admin PC
# (apps), the models copied in (models), Linux updates' copy (linux-mirror) and the caches the runners keep in its home
# folder (Mesa's, CUDA's).
# owned: begin
mkdir -p "$STATE/home" "$STATE/apps" "$STATE/linux-mirror" "$STATE/.cache" "$STATE/.nv"
for e in "$STATE"/* "$STATE"/.[!.]*; do
  [ -e "$e" ] && [ ! -L "$e" ] || continue
  case "${e##*/}" in debs|nvidia|nvidia-fix|.minted|.minted-app|tomlin-node.json|.kept|.root-own|lost+found) ;; *) chown -hR "$NODE_USER:$NODE_USER" "$e" ;; esac
done
chown -hR "$NODE_USER:$NODE_USER" "$APP"
# owned: end
# The admin key is read by TOMLIN only.
chown "$NODE_USER:$NODE_USER" "$OPT/tomlin-node.json" && chmod 0600 "$OPT/tomlin-node.json"
# "Allow host to turn this PC off": TOMLIN (the plain user) may power the PC off through logind, nothing else.
# "clock outdate sync [auto]" (src/clocksync.ts): it may also set the time with timedated ("timedatectl set-time"), that
# one action by its exact name only: not the time zone, the network time switch or the hardware clock's mode.
if [ -d /etc/polkit-1 ] || [ -d /usr/share/polkit-1 ]; then
  mkdir -p /etc/polkit-1/rules.d
  printf '%s\n' 'polkit.addRule(function (action, subject) {' \
    '  if (subject.user == "tomlin-node" && action.id.indexOf("org.freedesktop.login1.power-off") == 0) return polkit.Result.YES;' \
    '  if (subject.user == "tomlin-node" && action.id == "org.freedesktop.timedate1.set-time") return polkit.Result.YES;' \
    '});' > /etc/polkit-1/rules.d/50-tomlin-node.rules
fi
# The same turn-off with no polkit in it (a live Debian may carry none, and "systemctl poweroff" is then refused to a
# plain user): systemd, as root, powers the PC off when TOMLIN makes the file /run/tomlin-node/poweroff. TOMLIN reads
# off-door to know this is here (src/poweroff.ts).
mkdir -p /run/tomlin-node /run/systemd/system
rm -f /run/tomlin-node/poweroff /run/tomlin-node/off-door
printf '%s\n' '[Unit]' 'Description=TOMLIN node: turn this PC off when TOMLIN asks' '' '[Path]' 'PathExists=/run/tomlin-node/poweroff' > /run/systemd/system/tomlin-node-off.path
printf '%s\n' '[Unit]' 'Description=TOMLIN node: turn this PC off' '' '[Service]' 'Type=oneshot' 'ExecStart=/bin/systemctl --no-block poweroff' > /run/systemd/system/tomlin-node-off.service
if systemctl daemon-reload >> "$LOG" 2>&1 && systemctl --no-block start tomlin-node-off.path >> "$LOG" 2>&1; then
  : > /run/tomlin-node/off-door
else
  say "Turning this PC off from the admin PC may not work on this stick (see $LOG)."
fi
# The node's screen: tty1 (no login prompt there on the node entries), written by TOMLIN (src/usbscreen.ts). Only where
# it is TOMLIN's (SCREEN, above): an owner's own tty1 is never given to the service user.
[ -n "$SCREEN" ] && chown "$NODE_USER" "$SCREEN" 2>/dev/null
mkdir -p /run/tomlin-node && chown "$NODE_USER:$NODE_USER" /run/tomlin-node
# Models streamed here from the admin PC ("Stream on demand") are held in RAM, never written to the stick: a tmpfs of up
# to 80% of the RAM (it takes memory only as files come; /dev/shm, the fallback in src/memmodels.ts, stops at half).
mkdir -p /run/tomlin-node/models
grep -q ' /run/tomlin-node/models tmpfs ' /proc/mounts || mount -t tmpfs -o size=80%,mode=0700,uid="$(id -u "$NODE_USER")",gid="$(id -g "$NODE_USER")" tomlin-models /run/tomlin-node/models >> "$LOG" 2>&1 || say "No memory folder for streamed models: /dev/shm is used instead."
# dmidecode (the RAM's speed, for the hardware kind) needs root: read once here for TOMLIN.
command -v dmidecode >/dev/null 2>&1 && dmidecode -t memory > /run/tomlin-node/dmi-memory.txt 2>> "$LOG"

# ---- RAM errors the kernel reports, for TOMLIN's log (src/ramwatch.ts) ----
# A plain user cannot read the kernel's log on Debian (dmesg_restrict), so root keeps the lines about memory errors for
# TOMLIN: those of this boot so far (the early memory test when memtest is on the kernel line, EDAC's and the machine
# check's reports) and each one after, as the kernel writes it. Only those lines, at most 2000, in a folder of root's
# (/run/tomlin-node is the plain user's, who could put a link there for root to write through). Started once a boot.
# Part of TOMLIN's service: it stops with it (uninstall.sh stops that), and the next start reads the boot's lines again.
# ramwatch: begin
RAMW=${TOMLIN_RAM_WATCH:-/run/tomlin-ram}
mkdir -p "$RAMW" && chown root:root "$RAMW" && chmod 0755 "$RAMW"
if ! systemctl is-active --quiet tomlin-node-ramwatch 2>/dev/null; then
  rm -f "$RAMW/kernel.log" "$RAMW/watching"
  if dmesg >/dev/null 2>&1 && systemd-run --no-block --quiet --collect --unit=tomlin-node-ramwatch --property=PartOf=tomlin-node.service --description='TOMLIN node: memory error lines of the kernel log' \
      /bin/sh -c "dmesg -w 2>/dev/null | grep --line-buffered -E 'early_memtest|bad mem addr|EDAC|Hardware Error|[Mm]achine [Cc]heck|Memory failure' | head -n 2000 > $RAMW/kernel.log" >/dev/null 2>&1; then
    date -Is > "$RAMW/watching"
  else
    echo "$(date -Is) The kernel's log could not be watched for memory errors (no dmesg, or no systemd-run): TOMLIN's log says so." >> "$LOG"
  fi
fi
# ramwatch: end

# ---- Linux updates, only when the admin PC's owner asks (src/linuxupdate.ts) ----
# The stick never fetches them itself: the admin PC sends Debian's signed lists and packages into the local copy
# ($STATE/linux-mirror). TOMLIN (a plain user) can only write files there and ask this root helper for one of two jobs
# by writing "plan" or "install" to /run/tomlin-node/linux/ask. The helper reads the copy with apt, with its own list
# folder (the system's own sources are left alone), trusting Debian's key only, the kernel and NVIDIA's driver held.
# On a live stick only, as the drive helper is (and the NVIDIA fix the other way round): a PC with Debian installed keeps
# its own updates (apt, its owner's), and holding every kernel and NVIDIA package there kept them from it for good (T9-01).
# With no door, the stick's hello does not offer it, and the admin PC says so in words (src/jobrun/copies.ts linuxOn).
LINUX_RUN=/run/tomlin-node/linux
rm -f "$LINUX_RUN/ask" "$LINUX_RUN/door"
if [ -d "${TOMLIN_STICK_ROOT:-/run/live/medium}" ]; then
mkdir -p "$LINUX_RUN" && chown "$NODE_USER:$NODE_USER" "$LINUX_RUN"
(. /etc/os-release 2>/dev/null; echo "${VERSION_CODENAME:-}") > "$LINUX_RUN/codename"
cat > /run/tomlin-node-linux.sh <<'LINUX'
#!/bin/sh
R=${TOMLIN_LINUX_RUN:-/run/tomlin-node/linux}
MIR=${TOMLIN_LINUX_MIRROR:-/var/lib/tomlin-node/linux-mirror}
L=${TOMLIN_LINUX_APT:-/var/lib/tomlin-apt}
U=${TOMLIN_LINUX_USER:-tomlin-node}
LOG=${TOMLIN_SETUP_LOG:-/var/log/tomlin-node-setup.log}
[ -d "$R" ] && [ ! -L "$R" ] || exit 0
job=$(cat "$R/ask" 2>/dev/null)
rm -f "$R/ask"
# Its folder is the plain user's: a link put in its place is not followed, and each file is made new under a name no one
# knows yet (set -C: never opened through a link left there) and moved over the old name (mv -T: a link is replaced).
put() { t=$(mktemp -u "$R/.put.XXXXXX") || return 1; (set -C; printf '%s\n' "$2" > "$t") 2>/dev/null || return 1; chown -h "$U" "$t" 2>/dev/null; mv -fT "$t" "$R/$1"; }
said() { put said "$*"; echo "$(date -Is) Linux updates: $*" >> "$LOG"; }
c=$(cat "$R/codename" 2>/dev/null)
case "$c" in ''|*[!a-z]*) put state failed; said "This stick's Debian release could not be read."; exit 0 ;; esac
K=/usr/share/keyrings/debian-archive-keyring.gpg
mkdir -p "$L/lists/partial" "$L/archives/partial"
for s in "debian $c" "debian $c-updates" "debian-security $c-security"; do
  set -- $s
  # copy:, not file: the copy is the plain user's folder, so apt copies each list and package into its own folder
  # ($L, root's) and checks that copy; a file swapped in the copy after apt's check is never the one dpkg unpacks.
  echo "deb [signed-by=$K] copy:$MIR/$1 $2 main contrib non-free non-free-firmware"
done > "$L/sources.list"
A="-o Dir::Etc::sourcelist=$L/sources.list -o Dir::Etc::sourceparts=/nonexistent -o Dir::State::Lists=$L/lists -o Dir::Cache::Archives=$L/archives -o Acquire::Languages=none -o Acquire::By-Hash=no -o APT::Get::List-Cleanup=false -o APT::Sandbox::User=root"
export DEBIAN_FRONTEND=noninteractive
held=$(dpkg-query -W -f '${Package}\n' 'linux-image-*' 'linux-headers-*' 'linux-kbuild-*' 'nvidia-*' 'libnvidia-*' 'firmware-nvidia-*' 2>/dev/null | grep -v '^$')
[ -n "$held" ] && apt-mark hold $held >> "$LOG" 2>&1
case "$job" in
  plan)
    if ! apt-get $A update >> "$LOG" 2>&1; then
      put state failed; said "Debian's lists could not be read here (their signature did not check, or a file is missing). Press Check again."; exit 0
    fi
    # Written as put writes a file: new, under a name no one knows yet, then moved over the plan.
    t=$(mktemp -u "$R/.plan.XXXXXX") || exit 0
    (set -C; apt-get $A -s upgrade 2>/dev/null | sed -n 's/^Inst \([^ ]*\) .*(\([^ ]*\) .*/\1 \2/p' | while read -r p v; do
      apt-cache $A show "$p=$v" 2>/dev/null | awk -v pv="$p=$v" '/^Filename:/{f=$2} /^Size:/{s=$2} /^SHA256:/{h=$2} /^$/{if(f)exit} END{if(f)print f" "s" "h" "pv}'
    done > "$t") 2>/dev/null || { put state failed; said "The list of updates could not be written here. Press Check again."; exit 0; }
    chown -h "$U" "$t" 2>/dev/null; mv -fT "$t" "$R/plan"
    put state planned; said "$(grep -c . "$R/plan") packages to update." ;;
  install)
    if apt-get $A -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold upgrade >> "$LOG" 2>&1; then
      # The copy is the plain user's folder: a part of it that is a link is not followed.
      # As the plain user, whose folder it is: a link left in it can lead root nowhere.
      for m in debian debian-security; do [ -L "$MIR/$m" ] || [ -L "$MIR/$m/pool" ] || runuser -u "$U" -- rm -rf "$MIR/$m/pool" >> "$LOG" 2>&1; done
      apt-get $A clean >> "$LOG" 2>&1
      put state installed; said "Installed $(grep -c . "$R/plan" 2>/dev/null) packages. The kernel and NVIDIA's driver are held (a new kernel comes with a new Mint)."
    else
      put state failed; said "Not all of them installed (see /var/log/tomlin-node-setup.log on the stick). Press Check again."
    fi ;;
esac
LINUX
chmod 0700 /run/tomlin-node-linux.sh
printf '%s\n' '[Unit]' 'Description=TOMLIN node: Linux updates when the admin PC asks' '' '[Path]' "PathExists=$LINUX_RUN/ask" > /run/systemd/system/tomlin-node-linux.path
printf '%s\n' '[Unit]' 'Description=TOMLIN node: Linux updates' '' '[Service]' 'Type=oneshot' 'TimeoutStartSec=infinity' 'Nice=10' 'ExecStart=/bin/sh /run/tomlin-node-linux.sh' > /run/systemd/system/tomlin-node-linux.service
if systemctl daemon-reload >> "$LOG" 2>&1 && systemctl --no-block start tomlin-node-linux.path >> "$LOG" 2>&1; then
  : > "$LINUX_RUN/door"
else
  say "Linux updates from the admin PC may not work on this stick (see $LOG)."
fi
else
# Installed: a helper an earlier start set up this boot (TOMLIN started again) is taken off too.
systemctl stop tomlin-node-linux.path >> "$LOG" 2>&1
rm -f /run/systemd/system/tomlin-node-linux.path /run/systemd/system/tomlin-node-linux.service /run/tomlin-node-linux.sh
# holds-release: begin
# An older start set that helper up here as well, and it held every kernel, header and NVIDIA package at each job and
# never let them go (T9-01). Only a PC with its folder ($OLD_APT) ever had those holds, and they covered any hold of the
# owner's on the same packages. They are let go once: each name logged and kept in $OLD_APT/released (the graphics card
# check reads it for the admin PC, src/nvfix.ts readReleased), then never again. A name that could not be let go now (apt
# busy) is tried again at the next start, the ones let go kept meanwhile in released.part.
OLD_APT=${TOMLIN_LINUX_APT:-/var/lib/tomlin-apt}
if [ -d "$OLD_APT" ] && [ ! -L "$OLD_APT" ] && [ ! -e "$OLD_APT/released" ] && [ ! -L "$OLD_APT/released" ] && command -v apt-mark >/dev/null 2>&1 && all=$(apt-mark showhold 2>> "$LOG"); then
  left=0
  for p in $(printf '%s\n' "$all" | grep -E '^(linux-image-|linux-headers-|linux-kbuild-|nvidia-|libnvidia-|firmware-nvidia-)'); do
    if apt-mark unhold "$p" >> "$LOG" 2>&1; then
      echo "$(date -Is) Released TOMLIN's old hold on $p" >> "$LOG"
      echo "$p" >> "$OLD_APT/released.part"
    else
      left=1
      echo "$(date -Is) TOMLIN's old hold on $p could not be released now: tried again at the next start." >> "$LOG"
    fi
  done
  if [ "$left" = 0 ] && touch "$OLD_APT/released.part" && chmod 0644 "$OLD_APT/released.part" && mv -f "$OLD_APT/released.part" "$OLD_APT/released"; then
    [ -s "$OLD_APT/released" ] && say "TOMLIN released its old holds on: $(echo $(cat "$OLD_APT/released")). Hold any again with: sudo apt-mark hold <name>"
  fi
fi
# holds-release: end
fi

# ---- NVIDIA driver fix, only when the admin PC's owner asks (src/nvfix.ts) ----
# On a PC with Debian installed only (a stick's driver is Debian's own, built at its start). A card older than RTX 20
# needs a driver of 570.26 or newer for the Linux CUDA build; Debian 13 has 550, and NVIDIA's Debian repo starts at 590,
# which has only open kernel modules (Turing and newer). So the fix is NVIDIA's own 580 installer, its proprietary
# modules registered with DKMS. TOMLIN (a plain user) only writes "fix" to /run/tomlin-node/nvfix/ask: the address and
# SHA-256 of the installer are this script's own (NVFIX_V, NVFIX_SUM; src/nvfix.ts FIX_DRIVER must match), never sent.
NVFIX_RUN=/run/tomlin-node/nvfix
if [ ! -d "${TOMLIN_STICK_ROOT:-/run/live/medium}" ] && [ "$(uname -m)" = x86_64 ]; then
mkdir -p "$NVFIX_RUN" && chown "$NODE_USER:$NODE_USER" "$NVFIX_RUN"
rm -f "$NVFIX_RUN/ask" "$NVFIX_RUN/door"
# A fix that was cut off (a power cut) is not left saying it runs.
case "$(cat "$NVFIX_RUN/state" 2>/dev/null)" in starting|running) echo failed > "$NVFIX_RUN/state"; echo "The driver fix was cut off before it ended (the PC stopped or restarted). Check again." > "$NVFIX_RUN/said" ;; esac
cat > /run/tomlin-node-nvfix.sh.new <<'NVFIX'
#!/bin/sh
NVFIX_V=580.196.11
NVFIX_SUM=ffc99e852d31cc0d01d246a35374c8ff18035b4adb328ead4cd06ef878dac57e
NVFIX_URL=https://download.nvidia.com/XFree86/Linux-x86_64/$NVFIX_V/NVIDIA-Linux-x86_64-$NVFIX_V.run
R=${TOMLIN_NVFIX_RUN:-/run/tomlin-node/nvfix}
D=${TOMLIN_NVFIX_DIR:-/var/lib/tomlin-node/nvidia-fix}
U=${TOMLIN_NVFIX_USER:-tomlin-node}
LOG=${TOMLIN_SETUP_LOG:-/var/log/tomlin-node-setup.log}
NVR=${TOMLIN_NV_RUN:-/run/tomlin-node/nvidia}
[ -d "$R" ] && [ ! -L "$R" ] || exit 0
job=$(cat "$R/ask" 2>/dev/null)
rm -f "$R/ask"
[ "$job" = fix ] || exit 0
# Its folder is the plain user's: a link put in its place is not followed, and each file is made new under a name no one
# knows yet (set -C: never opened through a link left there) and moved over the old name (mv -T: a link is replaced).
put() { t=$(mktemp -u "$R/.put.XXXXXX") || return 1; (set -C; printf '%s\n' "$2" > "$t") 2>/dev/null || return 1; chown -h "$U" "$t" 2>/dev/null; mv -fT "$t" "$R/$1"; }
# A file kept in another folder the plain user can write (TOMLIN's own, the driver's state): the same way, and never
# in a folder that is a link.
keep() { [ -L "$(dirname "$1")" ] && return 1; t=$(mktemp -u "$1.XXXXXX") || return 1; (set -C; printf '%s\n' "$2" > "$t") 2>/dev/null || return 1; mv -fT "$t" "$1"; }
said() { put said "$*"; echo "$(date -Is) NVIDIA fix: $*" >> "$LOG"; }
step() { put step "$1"; said "$2"; }
tomlin_up() { for u in tomlin-node-installed tomlin-node; do systemctl cat "$u" >/dev/null 2>&1 && systemctl --no-block start "$u" >> "$LOG" 2>&1; done; }
stopped=no
fail() { put state failed; said "$*"; [ "$stopped" = yes ] && tomlin_up; exit 0; }
put state running
K=$(uname -r)
sb=$(od -An -t u1 /sys/firmware/efi/efivars/SecureBoot-* 2>/dev/null | awk '{print $NF}')
[ "$sb" = 1 ] && fail "Secure Boot is on: a driver built here is not signed and would not load. Turn Secure Boot off in this PC's firmware, then try again."
[ -L "$D" ] && fail "The driver fix's folder ($D) is a link, not a folder, so nothing was done."
mkdir -p "$D" && chmod 0700 "$D"
RUNF=$D/NVIDIA-Linux-x86_64-$NVFIX_V.run
export DEBIAN_FRONTEND=noninteractive
if ! { [ -f "$RUNF" ] && [ "$(sha256sum "$RUNF" | cut -d' ' -f1)" = "$NVFIX_SUM" ]; }; then
  step get "Downloading NVIDIA's driver $NVFIX_V (380 MB) from download.nvidia.com..."
  rm -f "$RUNF" "$RUNF.part"
  # Downloaded under a name no one knows yet, so it is never written through a link left in the folder.
  PART=$(mktemp -u "$D/.get.XXXXXX") || fail "No name could be made for the download. Nothing was changed."
  command -v wget >/dev/null 2>&1 || command -v curl >/dev/null 2>&1 || { apt-get update >> "$LOG" 2>&1; apt-get install -y --no-install-recommends wget >> "$LOG" 2>&1; }
  if command -v wget >/dev/null 2>&1; then wget -q -O "$PART" "$NVFIX_URL" >> "$LOG" 2>&1
  else curl -fsSL -o "$PART" "$NVFIX_URL" >> "$LOG" 2>&1; fi || { rm -f "$PART"; fail "NVIDIA's driver could not be downloaded (no internet on this PC, or download.nvidia.com did not answer). Nothing was changed."; }
  got=$(sha256sum "$PART" | cut -d' ' -f1)
  [ "$got" = "$NVFIX_SUM" ] || { rm -f "$PART"; fail "The downloaded driver did not match NVIDIA's SHA-256, so it was thrown away. Nothing was changed."; }
  mv -fT "$PART" "$RUNF"
fi
step tools "Putting in what the installer needs from Debian (the kernel's headers, a compiler, DKMS)..."
apt-get update >> "$LOG" 2>&1
apt-get install -y --no-install-recommends "linux-headers-$K" dkms build-essential pkg-config libglvnd-dev >> "$LOG" 2>&1 \
  || fail "Debian's kernel headers or compiler did not install for kernel $K (see $LOG). Update this Debian (apt full-upgrade), restart, and try again. Nothing was changed."
# The installer's own options, each used only when this installer has it (its README does not list them all).
help=$(sh "$RUNF" --advanced-options 2>/dev/null)
opts="--silent"
for o in --dkms --no-x-check --disable-nouveau --no-nouveau-check --no-questions --ui=none; do
  printf '%s' "$help" | grep -q -- "${o%%=*}" && opts="$opts $o"
done
printf '%s' "$help" | grep -q -- '--kernel-module-type' && opts="$opts --kernel-module-type=proprietary"
step stop "Stopping TOMLIN on this PC while the driver changes (it starts again by itself)..."
stopped=yes
for u in tomlin-node-installed tomlin-node; do systemctl stop "$u" >> "$LOG" 2>&1; done
step remove "Taking out Debian's NVIDIA driver..."
# The driver's own packages only: the CUDA toolkit's (nvidia-cuda-toolkit, nvidia-cuda-dev, libnvidia-ml-dev, the
# profilers), cuDNN's and the container toolkit's share the names' start but are not the driver, and stay.
old=$(dpkg-query -W -f '${Package} ${db:Status-Status}\n' 2>/dev/null | awk '$2 == "installed" && $1 ~ /^(nvidia-|libnvidia-|libcuda1|libnvcuvid1|libnvidia|libgl1-nvidia|libegl-nvidia|libgles-nvidia|libglx-nvidia|xserver-xorg-video-nvidia|firmware-nvidia-)/ && $1 !~ /(-dev|-doc)$|cuda-toolkit|cuda-gdb|profiler|nsight|openjdk|container|cudnn/ { print $1 }' | tr '\n' ' ')
keep "$D/debian-packages" "$old"
put_back() {
  [ -n "$old" ] || return 0
  say_back="Debian's driver was put back"
  apt-get install -y --no-install-recommends $old >> "$LOG" 2>&1 || say_back="Debian's driver could not be put back (see $LOG): the card is not used until it is"
}
[ -n "$old" ] && { apt-get purge -y $old >> "$LOG" 2>&1 || { put_back; fail "Debian's driver could not be taken out (see $LOG). $say_back."; }; }
for m in nvidia_uvm nvidia_drm nvidia_modeset nvidia; do modprobe -r "$m" >> "$LOG" 2>&1; done
step install "Installing NVIDIA's driver $NVFIX_V (10 to 20 minutes)..."
if ! sh "$RUNF" $opts >> "$LOG" 2>&1; then
  sh "$RUNF" --uninstall --silent >> "$LOG" 2>&1
  put_back
  fail "NVIDIA's installer failed (see /var/log/nvidia-installer.log on this PC). $say_back."
fi
keep "$D/installed" "$NVFIX_V"
mkdir -p "$NVR"
if modprobe nvidia >> "$LOG" 2>&1; then
  modprobe nvidia_uvm >> "$LOG" 2>&1
  command -v nvidia-modprobe >/dev/null 2>&1 && nvidia-modprobe -u -c=0 >> "$LOG" 2>&1
  nvidia-smi -L >> "$LOG" 2>&1
  keep "$NVR/state" loaded
  put state done
  said "NVIDIA's driver $NVFIX_V is in and loaded: TOMLIN can use CUDA on this card."
else
  keep "$NVR/state" restart
  put state restart
  said "NVIDIA's driver $NVFIX_V is installed: restart this PC once to load it."
fi
tomlin_up
NVFIX
chmod 0700 /run/tomlin-node-nvfix.sh.new && mv -f /run/tomlin-node-nvfix.sh.new /run/tomlin-node-nvfix.sh
printf '%s\n' '[Unit]' 'Description=TOMLIN node: NVIDIA driver fix when the admin PC asks' '' '[Path]' "PathExists=$NVFIX_RUN/ask" > /run/systemd/system/tomlin-node-nvfix.path
printf '%s\n' '[Unit]' 'Description=TOMLIN node: NVIDIA driver fix' '' '[Service]' 'Type=oneshot' 'TimeoutStartSec=infinity' 'ExecStart=/bin/sh /run/tomlin-node-nvfix.sh' > /run/systemd/system/tomlin-node-nvfix.service
if systemctl daemon-reload >> "$LOG" 2>&1 && systemctl --no-block start tomlin-node-nvfix.path >> "$LOG" 2>&1; then
  : > "$NVFIX_RUN/door"
else
  say "The NVIDIA driver fix from the admin PC may not work on this PC (see $LOG)."
fi
fi

# ---- Install onto a drive, only when the admin PC's owner asks (src/driveinstall.ts) ----
# On a live stick only (never on a PC that has TOMLIN installed). TOMLIN (a plain user) cannot read every drive's
# serial number or wipe one, so it asks this root helper by writing to /run/tomlin-node/drive/ask: "list" writes the
# PC's drives (lsblk), the stick's own device, UEFI or not and Secure Boot to list.json; "install" is the install itself:
# tools/usbnode/driveinstall.sh (wipe, copy the stick's Debian, GRUB with --no-nvram, TOMLIN), with the request TOMLIN
# wrote after eraseall was typed on the admin PC. That script and the installer it runs inside the drive are copied here,
# into a folder only root reads, from beside this start script (the minted ones, or those of the copy that started well).
DRIVE_RUN=/run/tomlin-node/drive
DRIVE_BIN=/run/tomlin-node-drive
rm -f "$DRIVE_RUN/ask" "$DRIVE_RUN/door"
if [ -d "${TOMLIN_STICK_ROOT:-/run/live/medium}" ]; then
mkdir -p "$DRIVE_RUN" && chown "$NODE_USER:$NODE_USER" "$DRIVE_RUN"
# TOMLIN's service started again while an install goes on (the helper is its own service): the install is left alone.
if ! systemctl is-active --quiet tomlin-node-drive.service 2>/dev/null; then
  rm -rf "$DRIVE_BIN" && mkdir -m 0700 "$DRIVE_BIN"
  DRIVE_FROM=$SELF_DIR
  [ -f "$DRIVE_FROM/driveinstall.sh" ] && [ -f "$DRIVE_FROM/install.sh" ] || DRIVE_FROM=$MEDIUM/stick
  for f in driveinstall.sh install.sh; do [ -f "$DRIVE_FROM/$f" ] && tr -d '\r' < "$DRIVE_FROM/$f" > "$DRIVE_BIN/$f" && chmod 0600 "$DRIVE_BIN/$f"; done
  echo idle > "$DRIVE_RUN/state" && chown "$NODE_USER" "$DRIVE_RUN/state"
fi
# Written beside and moved into place: a helper running now keeps reading the one it started with.
cat > /run/tomlin-node-drive.sh.new <<'DRIVE'
#!/bin/sh
R=${TOMLIN_DRIVE_RUN:-/run/tomlin-node/drive}
U=${TOMLIN_DRIVE_USER:-tomlin-node}
LOG=${TOMLIN_SETUP_LOG:-/var/log/tomlin-node-setup.log}
MEDIUM=${TOMLIN_DRIVE_MEDIUM:-/run/live/medium}
EFI=${TOMLIN_DRIVE_EFI:-/sys/firmware/efi}
[ -d "$R" ] && [ ! -L "$R" ] || exit 0
job=$(cat "$R/ask" 2>/dev/null)
rm -f "$R/ask"
# Its folder is the plain user's: a link put in its place is not followed, and each file is made new under a name no one
# knows yet (set -C: never opened through a link left there) and moved over the old name (mv -T: a link is replaced).
put() { t=$(mktemp -u "$R/.put.XXXXXX") || return 1; (set -C; printf '%s\n' "$2" > "$t") 2>/dev/null || return 1; chown -h "$U" "$t" 2>/dev/null; mv -fT "$t" "$R/$1"; }
said() { put said "$*"; echo "$(date -Is) Install onto a drive: $*" >> "$LOG"; }
case "$job" in
  list)
    uefi=false; [ -d "$EFI" ] && uefi=true
    sb=null
    for f in "$EFI"/efivars/SecureBoot-*; do
      [ -r "$f" ] || continue
      case "$(od -An -t u1 -j 4 -N 1 "$f" 2>/dev/null | tr -d ' \n')" in 1) sb=true ;; 0) sb=false ;; esac
    done
    stick=$(findmnt -n -o SOURCE "$MEDIUM" 2>/dev/null | head -n 1 | sed 's/\[.*\]$//')
    case "$stick" in *[!A-Za-z0-9/_.:-]*) stick= ;; esac
    if tree=$(lsblk -J -b -o NAME,PATH,PKNAME,TYPE,FSTYPE,SIZE,LABEL,UUID,MODEL,SERIAL,TRAN,RM,HOTPLUG,MOUNTPOINTS 2>> "$LOG") && [ -n "$tree" ]; then
      t=$(mktemp -u "$R/.list.XXXXXX") && (set -C; printf '{"uefi":%s,"secureBoot":%s,"stick":"%s","lsblk":%s}\n' "$uefi" "$sb" "$stick" "$tree" > "$t") 2>/dev/null && { chown -h "$U" "$t" 2>/dev/null; mv -fT "$t" "$R/list.json"; }
      put said ''; put state listed
    else
      said "This PC's drives could not be read (lsblk failed, see $LOG)."; put state failed
    fi ;;
  install)
    # The install itself (tools/usbnode/driveinstall.sh): it checks the word and the drive's serial again, as root.
    S=${TOMLIN_DRIVE_SCRIPT:-/run/tomlin-node-drive/driveinstall.sh}
    if [ -f "$S" ]; then
      TOMLIN_DRIVE_RUN="$R" TOMLIN_DRIVE_USER="$U" TOMLIN_DRIVE_MEDIUM="$MEDIUM" TOMLIN_DRIVE_EFI="$EFI" sh "$S"
    else
      said "This stick has no script for installing onto a drive: mint it again (Settings, Bootable USB)."; put state failed
    fi ;;
esac
DRIVE
chmod 0700 /run/tomlin-node-drive.sh.new && mv -f /run/tomlin-node-drive.sh.new /run/tomlin-node-drive.sh
printf '%s\n' '[Unit]' 'Description=TOMLIN node: install onto a drive when the admin PC asks' '' '[Path]' "PathExists=$DRIVE_RUN/ask" > /run/systemd/system/tomlin-node-drive.path
printf '%s\n' '[Unit]' 'Description=TOMLIN node: install onto a drive' '' '[Service]' 'Type=oneshot' 'TimeoutStartSec=infinity' 'ExecStart=/bin/sh /run/tomlin-node-drive.sh' > /run/systemd/system/tomlin-node-drive.service
# The door (the stick's hello says DRIVE_CAN) only with the helper running and the install's scripts in place.
if [ ! -f "$DRIVE_BIN/driveinstall.sh" ] || [ ! -f "$DRIVE_BIN/install.sh" ]; then
  say "Installing TOMLIN onto a drive from the admin PC is not on this stick (its scripts are missing): mint it again."
elif systemctl daemon-reload >> "$LOG" 2>&1 && systemctl --no-block start tomlin-node-drive.path >> "$LOG" 2>&1; then
  : > "$DRIVE_RUN/door"
else
  say "Installing TOMLIN onto a drive from the admin PC may not work on this stick (see $LOG)."
fi
fi

say "Starting TOMLIN..."
exit 0
