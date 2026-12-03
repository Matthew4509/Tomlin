#!/bin/sh
# TOMLIN node, installed on a PC's own Debian (tools/usbnode/install.sh): takes it off again. A first version, not yet
# run on a real PC.
#   sudo sh /opt/tomlin-medium/stick/uninstall.sh            asks whether to keep the models
#   sudo sh /opt/tomlin-medium/stick/uninstall.sh --keep-models
#   sudo sh /opt/tomlin-medium/stick/uninstall.sh --remove-models
# Removes the service, the plain user, the firewall rules and the folders TOMLIN made. The models folder
# (/var/lib/tomlin-node/models) is kept unless the person says to remove it. On the admin PC, the PC is removed from the
# list with the bin on its row (it would no longer answer anyway).
set -u
MEDIUM=/opt/tomlin-medium
OPT=/opt/tomlin
STATE=/var/lib/tomlin-node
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
if [ -z "$keep" ] && [ -d "$STATE/models" ] && [ -n "$(ls -A "$STATE/models" 2>/dev/null)" ]; then
  printf 'Keep the models on this PC (%s)? [Y/n] ' "$(du -sh "$STATE/models" 2>/dev/null | cut -f1)"
  read -r answer || answer=''
  case "$answer" in n|N|no|No) keep=no ;; *) keep=yes ;; esac
fi
[ -z "$keep" ] && keep=yes

say "Stopping TOMLIN..."
systemctl disable --now tomlin-node-installed.service >/dev/null 2>&1 || true
systemctl stop tomlin-node-off.path tomlin-node.service >/dev/null 2>&1 || true
rm -f /etc/systemd/system/tomlin-node-installed.service /etc/systemd/system/tomlin-node.service
systemctl daemon-reload

# The firewall rules start.sh made (its own table only).
if command -v nft >/dev/null 2>&1; then nft delete table inet tomlin >/dev/null 2>&1 || true; fi
rm -f /etc/polkit-1/rules.d/50-tomlin-node.rules

if [ "$keep" = yes ] && [ -d "$STATE/models" ]; then
  mkdir -p /var/lib/tomlin-models-kept
  mv "$STATE/models"/* /var/lib/tomlin-models-kept/ 2>/dev/null || true
  say "The models are kept in /var/lib/tomlin-models-kept."
fi
rm -rf "$MEDIUM" "$OPT" "$STATE" /run/tomlin-node
id -u "$NODE_USER" >/dev/null 2>&1 && userdel "$NODE_USER" >/dev/null 2>&1 || true
say "TOMLIN is removed from this PC. On the admin PC, remove it from the list with the bin on its row."
