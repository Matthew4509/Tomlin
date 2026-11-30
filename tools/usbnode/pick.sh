#!/bin/sh
# TOMLIN node (Bootable USB): which copy of TOMLIN the stick starts, run by start.sh run as the plain user. $1 is the
# folder on the persistent part that copies sent from the admin PC go into (src/stickupdate.ts). Prints the name of the
# copy there to start, or nothing for the copy minted on the stick:
#   - a copy started last time that never said it started ("trying" still there) is set aside, and is not started again;
#   - a copy just sent ("next") is started on trial;
#   - else the copy that started last time ("good");
#   - else the minted copy.
# TOMLIN writes "good" and removes "trying" once its link port is open (stickupdate.confirmCopy). Every step is noted
# in $1/log. Tested in test/stickupdate.test.ts.
set -u
APPS=${1:-}
[ -n "$APPS" ] && [ -d "$APPS" ] || exit 0
ok_name() {
  case "$1" in */*|*..*) return 1 ;; esac
  case "$1" in tomlin-[0-9]*) return 0 ;; *) return 1 ;; esac
}
whole() { [ -f "$APPS/$1/package.json" ] && [ -f "$APPS/$1/src/server.ts" ]; }
note() { echo "$(date -Is 2>/dev/null || date) $*" >> "$APPS/log"; }

if [ -f "$APPS/trying" ]; then
  t=$(head -n1 "$APPS/trying")
  rm -f "$APPS/trying"
  if ok_name "$t" && [ -d "$APPS/$t" ]; then
    mv "$APPS/$t" "$APPS/set-aside-$t-$(date +%s)" && note "$t did not start: set aside, back to the copy before it"
  fi
  [ -f "$APPS/good" ] && [ "$(head -n1 "$APPS/good")" = "$t" ] && rm -f "$APPS/good"
fi

pick=""
if [ -f "$APPS/next" ]; then
  n=$(head -n1 "$APPS/next")
  rm -f "$APPS/next"
  if ok_name "$n" && whole "$n"; then pick=$n; else note "next names \"$n\", which is not a whole copy here: not started"; fi
fi
if [ -z "$pick" ] && [ -f "$APPS/good" ]; then
  g=$(head -n1 "$APPS/good")
  if ok_name "$g" && whole "$g"; then pick=$g; else rm -f "$APPS/good"; note "good names \"$g\", which is not a whole copy here: the minted copy starts"; fi
fi
if [ -n "$pick" ]; then
  echo "$pick" > "$APPS/trying"
  note "starting $pick"
  printf '%s\n' "$pick"
fi
exit 0
