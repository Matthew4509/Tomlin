#!/bin/sh
# TOMLIN node: "Melody on startup" (a tick at Mint, src/usbmint.ts; off unless ticked). A PC with no screen says how its
# start went through its PC speaker: a short rising tune once TOMLIN answers on the network (its link port listening),
# or a low "uh oh" when it could not start (Node.js missing or refused, TOMLIN ended during its start, or the port not
# listening within a few minutes). Each is played at most once per boot, never in a loop.
#   tune.sh watch <unit> <port>  as root, in a unit of its own (start.sh setup starts it with systemd-run): the service's
#                                ExecStartPre kills what it leaves behind, and TOMLIN's own step runs as a plain user
#                                that cannot open the speaker. It reads the service's state from systemd, so a start
#                                that never reaches TOMLIN is heard too.
#   tune.sh play ok|fail         one tune now
#   tune.sh notes ok|fail        the tune's notes, "Hz seconds" a line (0 Hz: a rest)
#   tune.sh bytes <Hz>           one input_event for the speaker (tests)
# Sound: the kernel's pcspkr driver (loaded here), driven through its input device with EV_SND / SND_TONE events. The
# live image carries no beep program. No speaker found: nothing is played, and the setup log says so with what the PC
# showed (its input devices, sound cards, the sound card's beeper and whether it is muted), once per boot, so a silent
# PC says why. Each tune played says which device it went to there too.
set -u
JOB=${1:-}
RUN=${TOMLIN_TUNE_RUN:-/run/tomlin-node-tune}
SYSTEMCTL=${TOMLIN_TUNE_SYSTEMCTL:-systemctl}
TCP=${TOMLIN_TUNE_TCP:-/proc/net/tcp /proc/net/tcp6}
STEP=${TOMLIN_TUNE_STEP:-2}
# In polls of STEP seconds: TOMLIN's own step listening within 4 minutes; the root setup (NVIDIA's driver build can
# take 20 minutes) within 45; and the watch ends after an hour whatever happens.
UP=${TOMLIN_TUNE_UP:-120}
SETUP=${TOMLIN_TUNE_SETUP:-1350}
ALL=${TOMLIN_TUNE_ALL:-1800}
# The setup log (start.sh's). A test that names its speaker (TOMLIN_TUNE_DEV, even empty) logs only where it says.
if [ -n "${TOMLIN_TUNE_DEV+x}" ]; then LOG=${TOMLIN_TUNE_LOG:-}; else LOG=${TOMLIN_TUNE_LOG:-/var/log/tomlin-node-setup.log}; fi
SYS=${TOMLIN_TUNE_SYS:-}

notes() {
  case "$1" in
    ok) printf '%s\n' '659 0.09' '784 0.09' '1047 0.15' ;;
    fail) printf '%s\n' '784 0.15' '0 0.06' '523 0.4' ;;
  esac
}

# struct input_event on a 64-bit PC: a timeval of two 8-byte longs (0: the kernel stamps it), type (u16), code (u16),
# value (s32), little-endian. EV_SND is 0x12, SND_TONE 0x02, the value the tone's pitch in Hz (0 stops it).
le16() { printf '\\%03o\\%03o' $(($1 & 255)) $(($1 >> 8 & 255)); }
bytes() {
  z='\000\000\000\000\000\000\000\000'
  printf "$z$z$(le16 18)$(le16 2)$(le16 $(($1 & 65535)))$(le16 $(($1 >> 16 & 65535)))"
}

speaker() {
  if [ -n "${TOMLIN_TUNE_DEV:-}" ]; then echo "$TOMLIN_TUNE_DEV"; return 0; fi
  modprobe pcspkr >/dev/null 2>&1
  i=0
  while [ "$i" -lt 10 ]; do
    for d in /dev/input/by-path/*-event-spkr; do [ -c "$d" ] && { echo "$d"; return 0; }; done
    # By name too (udev may not have made the link yet; a sound card's own beeper is named PCBeep).
    for n in /sys/class/input/event*/device/name; do
      [ -f "$n" ] || continue
      case "$(cat "$n" 2>/dev/null)" in
        *'PC Speaker'*|*PCBeep*) e=${n%/device/name}; e=${e##*/}; [ -c "/dev/input/$e" ] && { echo "/dev/input/$e"; return 0; } ;;
      esac
    done
    sleep 0.2
    i=$((i + 1))
  done
  return 1
}

said() { [ -n "$LOG" ] || return 0; { echo "$(date -Is 2>/dev/null) Melody on startup: $*" >> "$LOG"; } 2>/dev/null; return 0; }
# One line of what the PC showed, short: the names of its input devices, its sound cards, whether the pcspkr driver
# loaded, the sound card's beep setting (snd_hda_intel beep_mode) and its beeper's amp (0x80 in it: muted).
seen() {
  names=$(cat "$SYS"/sys/class/input/event*/device/name 2>/dev/null | tr '\n' ';' | cut -c1-300)
  cards=$(sed -n 's/^ *[0-9][0-9]* \[\([^]]*\)\].*/\1/p' "$SYS"/proc/asound/cards 2>/dev/null | tr -d ' ' | tr '\n' ';' | cut -c1-120)
  spk=no; [ -d "$SYS"/sys/module/pcspkr ] && spk=yes
  mode=$(cut -c1-20 "$SYS"/sys/module/snd_hda_intel/parameters/beep_mode 2>/dev/null)
  amp=$(cat "$SYS"/proc/asound/card*/codec#* 2>/dev/null | sed -n '/Beep Generator/,/^Node /p' | sed -n 's/^ *\(Amp-[A-Za-z]* vals:\) */\1 /p' | head -n2 | tr '\n' ';' | cut -c1-60)
  echo "input devices: ${names:-none}; sound cards: ${cards:-none}; pcspkr loaded: $spk; beep_mode: ${mode:-not set}; beeper amp: ${amp:-not found}"
}

# Each event is written whole in one write (the input device takes nothing shorter).
tone() { bytes "$1" | dd of="$DEV" bs=24 count=1 iflag=fullblock oflag=append conv=notrunc 2>/dev/null; }

play() {
  if ! DEV=$(speaker); then said "no speaker found, so the $1 tune was not played ($(seen))."; return 0; fi
  ev=$(readlink -f "$DEV" 2>/dev/null) || ev=$DEV
  said "the $1 tune is played on $DEV ($(cat "$SYS/sys/class/input/${ev##*/}/device/name" 2>/dev/null || echo 'name not read'); $(seen))."
  trap 'tone 0; exit 0' INT TERM
  notes "$1" | while read -r hz secs; do
    tone "$hz" || break
    sleep "$secs"
  done
  tone 0
  trap - INT TERM
  return 0
}

# The link port listening (state 0A), on IPv4 or IPv6.
listening() {
  hex=$(printf '%04X' "$1")
  # shellcheck disable=SC2086
  grep -Eq "^ *[0-9]+: [0-9A-Fa-f]+:$hex [0-9A-Fa-f]+:[0-9A-Fa-f]+ 0A " $TCP 2>/dev/null
}

once() { # $1 ok|fail: played at most once per boot
  [ -e "$RUN/played-$1" ] && return 0
  mkdir -p "$RUN" && : > "$RUN/played-$1"
  play "$1"
}

watch() { # $1 the service, $2 the link port
  unit=$1 port=$2
  [ -e "$RUN/played-ok" ] && return 0
  t=0 ran=-1
  while [ "$t" -lt "$ALL" ]; do
    if listening "$port"; then once ok; return 0; fi
    act=$($SYSTEMCTL show -p ActiveState --value "$unit" 2>/dev/null)
    sub=$($SYSTEMCTL show -p SubState --value "$unit" 2>/dev/null)
    bad=
    case "$act/$sub" in
      */running)
        [ "$ran" -lt 0 ] && ran=$t
        [ $((t - ran)) -ge "$UP" ] && bad=1 ;;
      */auto-restart|failed/*) bad=1 ;;
      # Stopped: by someone (nothing to say), or TOMLIN ended before it answered (its rest is being stopped).
      inactive/*|deactivating/*)
        if [ "$ran" -lt 0 ]; then [ "$act" = inactive ] && return 0; else bad=1; fi ;;
      *)
        # Back in its setup after TOMLIN had started: TOMLIN ended.
        [ "$ran" -ge 0 ] && bad=1
        [ "$t" -ge "$SETUP" ] && bad=1 ;;
    esac
    if [ -n "$bad" ]; then
      once fail
      # Still watched: a start that comes good later plays the tune (an "uh oh" is never played twice).
      ran=-1
      case "$act" in failed|inactive) return 0 ;; esac
    fi
    sleep "$STEP"
    t=$((t + 1))
  done
  once fail
}

case "$JOB" in
  watch) watch "${2:-tomlin-node.service}" "${3:-8741}" ;;
  play) play "${2:-ok}" ;;
  notes) notes "${2:-ok}" ;;
  bytes) bytes "${2:-0}" ;;
  *) echo "tune.sh watch <unit> <port> | play ok|fail | notes ok|fail | bytes <Hz>"; exit 2 ;;
esac
exit 0
