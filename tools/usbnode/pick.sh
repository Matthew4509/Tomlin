#!/bin/sh
# TOMLIN node (Bootable USB): which copy of TOMLIN the stick starts, run by start.sh run as the plain user. $1 is the
# folder on the persistent part that copies sent from the admin PC go into (src/stickupdate.ts). Prints the name of the
# copy there to start, or nothing for the copy minted on the stick:
#   - a copy just sent, started last time, that never said it started ("trying" still there) is set aside, and is not
#     started again;
#   - a copy just sent ("next") is started on trial;
#   - else the copy that started last time ("good"). One start of it cut short (a power cut, the power button) is not
#     held against it: it is set aside only after 3 starts in a row that never said they started ("good-tries");
#   - else the minted copy.
# TOMLIN writes "good" and removes "trying" and "good-tries" once its link port is open (stickupdate.confirmCopy).
# Every step is noted in $1/log. Tested in test/stickupdate.test.ts.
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
  if ok_name "$g" && whole "$g"; then
    tries=$(head -n1 "$APPS/good-tries" 2>/dev/null || true)
    case "$tries" in ''|*[!0-9]*) tries=0 ;; esac
    if [ "$tries" -ge 3 ]; then
      rm -f "$APPS/good" "$APPS/good-tries"
      mv "$APPS/$g" "$APPS/set-aside-$g-$(date +%s)" && note "$g did not start 3 times in a row: set aside, the minted copy starts"
    else
      pick=$g
      echo $((tries + 1)) > "$APPS/good-tries"
    fi
  else rm -f "$APPS/good"; note "good names \"$g\", which is not a whole copy here: the minted copy starts"; fi
else
  # A copy just sent is on trial: one start that never says it started sets it aside.
  [ -n "$pick" ] && echo "$pick" > "$APPS/trying"
fi
if [ -n "$pick" ]; then
  note "starting $pick"
  printf '%s\n' "$pick"
fi
exit 0
