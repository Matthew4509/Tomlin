#!/bin/sh
# TOMLIN node, installed on a PC's own Debian (tools/usbnode/install.sh): takes it off again. A first version, not yet
# run on a real PC.
#   sudo sh /opt/tomlin-medium/stick/uninstall.sh            asks whether to keep the models
#   sudo sh /opt/tomlin-medium/stick/uninstall.sh --keep-models
#   sudo sh /opt/tomlin-medium/stick/uninstall.sh --remove-models
# Removes the service, the plain user, the firewall rules and the folders TOMLIN made, and lets go of the kernel and
# NVIDIA package holds an earlier TOMLIN put on (each named). The models are kept in
# /var/lib/tomlin-models-kept unless the person says to remove them: the ones copied in at install
# (/var/lib/tomlin-node/models), the ones TOMLIN downloaded or was sent (its home's models, TOMLIN_HOME in
# tomlin-node.service) and the backups kept there. On the admin PC, the PC is removed from the list with the bin on its
# row (it would no longer answer anyway).
set -u
MEDIUM=/opt/tomlin-medium
OPT=/opt/tomlin
STATE=/var/lib/tomlin-node
KEPT=/var/lib/tomlin-models-kept
NODE_USER=tomlin-node
say() { printf '%s\n' "$*"; }

[ "$(id -u)" = 0 ] || { say "Run it as root: sudo sh $0"; exit 1; }
[ -d "$MEDIUM" ] || [ -f /etc/systemd/system/tomlin-node-installed.service ] || { say "TOMLIN is not installed on this PC."; exit 1; }

keep=''
case "${1:-}" in
  --keep-models) keep=yes ;;
  --remove-models) keep=no ;;
  '') ;;
  *) say "Unknown choice: $1 (use --keep-models or --remove-models)"; exit 1 ;;
esac
# ask: begin
# What "keep the models" keeps, each with the folder it goes to under $KEPT: the models copied in at install (to $KEPT
# itself, as before), the models TOMLIN downloaded or was sent (its home's models) and the backups kept in its home.
KEEP_LIST="$STATE/models|
$STATE/home/models|downloaded
$STATE/home/backups|backups"
held=no
while IFS='|' read -r d sub; do
  [ -d "$d" ] && [ -n "$(ls -A "$d" 2>/dev/null)" ] && held=yes
done <<EOF
$KEEP_LIST
EOF
if [ -z "$keep" ] && [ "$held" = yes ]; then
  size=$(du -sch "$STATE/models" "$STATE/home/models" "$STATE/home/backups" 2>/dev/null | tail -n 1 | cut -f1)
  printf 'Keep the models and backups on this PC (%s)? [Y/n] ' "$size"
  read -r answer || answer=''
  case "$answer" in n|N|no|No) keep=no ;; *) keep=yes ;; esac
fi
[ -z "$keep" ] && keep=yes
# ask: end

say "Stopping TOMLIN..."
systemctl disable --now tomlin-node-installed.service >/dev/null 2>&1 || true
systemctl stop tomlin-node-off.path tomlin-node.service >/dev/null 2>&1 || true
rm -f /etc/systemd/system/tomlin-node-installed.service /etc/systemd/system/tomlin-node.service
systemctl daemon-reload

# unhold: begin
# An earlier TOMLIN set up its Linux-updates helper on this PC too, which held every kernel, header and NVIDIA package
# and never let them go, so Debian's own updates passed them by. The ones held are let go here, each named, so the owner
# can hold one again (a hold of their own looks the same; nothing else is changed).
if command -v apt-mark >/dev/null 2>&1; then
  held=$(apt-mark showhold 2>/dev/null | grep -E '^(linux-image-|linux-headers-|linux-kbuild-|nvidia-|libnvidia-|firmware-nvidia-)')
  if [ -n "$held" ]; then
    if apt-mark unhold $held >/dev/null 2>&1; then
      say "Let go of the kernel and NVIDIA packages held for TOMLIN, so Debian updates them again: $(echo $held)."
      say "If you held any of them yourself, hold it again with: sudo apt-mark hold <name>"
    else
      say "The kernel and NVIDIA packages held for TOMLIN could not be let go. To do it yourself: sudo apt-mark unhold $(echo $held)"
    fi
  fi
fi
# unhold: end

# The firewall rules start.sh made (its own table only).
if command -v nft >/dev/null 2>&1; then nft delete table inet tomlin >/dev/null 2>&1 || true; fi
rm -f /etc/polkit-1/rules.d/50-tomlin-node.rules
# The wired-network file an earlier start.sh wrote when no address came (systemd-networkd stops using it at the next
# start; this PC's own network setup carries on as it was).
rm -f /etc/systemd/network/20-tomlin-wired.network

rm -rf "$MEDIUM" "$OPT" /run/tomlin-node /run/tomlin-ram
# keep: begin
# Moved out before the folder goes; a name already there from an earlier uninstall gets a number. When anything could
# not be moved, the folder is left in place rather than deleted with it. The folders were the plain user's: a link
# there (in place of home, models or backups, or inside them) is never followed, so nothing outside them is moved.
# Onto another file system the move is a copy: done only when that one has room for it.
kept_ok=yes
moved=no
if [ "$keep" = yes ]; then
  [ -L "$KEPT" ] && { say "$KEPT is a link, not a folder, so nothing was moved there."; kept_ok=no; }
  while IFS='|' read -r d sub; do
    [ "$kept_ok" = yes ] || break
    [ -L "$STATE/home" ] && [ "${d#"$STATE/home/"}" != "$d" ] && continue
    [ -d "$d" ] && [ ! -L "$d" ] && [ -n "$(ls -A "$d" 2>/dev/null)" ] || continue
    to=$KEPT${sub:+/$sub}
    mkdir -p "$to" || { kept_ok=no; continue; }
    if [ "$(stat -c %d "$d" 2>/dev/null)" != "$(stat -c %d "$to" 2>/dev/null)" ]; then
      need=$(du -sk "$d" 2>/dev/null | cut -f1)
      free=$(df -Pk "$to" 2>/dev/null | tail -n 1 | awk '{print $4}')
      if [ -z "$need" ] || [ -z "$free" ] || [ "$need" -ge "$free" ]; then
        say "There is not room in $to for $d ($(du -sh "$d" 2>/dev/null | cut -f1)), so it was not moved."
        kept_ok=no
        continue
      fi
    fi
    for f in "$d"/* "$d"/.[!.]* "$d"/..?*; do
      [ -e "$f" ] && [ ! -L "$f" ] || continue
      t="$to/${f##*/}"
      k=2
      while [ -e "$t" ]; do t="$to/${f##*/}.$k"; k=$((k + 1)); done
      if mv "$f" "$t"; then moved=yes; else kept_ok=no; fi
    done
  done <<EOF
$KEEP_LIST
EOF
  if [ "$moved" = yes ]; then chown -hR 0:0 "$KEPT" 2>/dev/null || true; fi
fi
if [ "$kept_ok" = yes ]; then
  rm -rf "$STATE"
  if [ "$moved" = yes ]; then say "The models and backups are kept in $KEPT."; fi
else
  say "Some models or backups could not be moved to $KEPT, so $STATE is left in place: move what you want from it, then delete it."
fi
# keep: end
id -u "$NODE_USER" >/dev/null 2>&1 && userdel "$NODE_USER" >/dev/null 2>&1 || true
say "TOMLIN is removed from this PC. On the admin PC, remove it from the list with the bin on its row."
