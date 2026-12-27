#!/bin/sh
# TOMLIN: install onto a drive (PLAN.md "Install onto a drive", D2). Run as root by a Bootable USB stick's drive helper
# (tools/usbnode/start.sh, "Install onto a drive") when the stick's admin PC asks with eraseall typed (src/driveinstall.ts
# writes the request); never by hand. It wipes the drive asked for, copies the stick's Debian onto it from the read-only
# squashfs, takes the live parts out, puts GRUB in with --removable --no-nvram (so the PC's boot order is never
# touched: no boot entry is written), and adds TOMLIN as an installed node with its own identity (install.sh drive).
#   sh driveinstall.sh                                   the install asked in $R/request (the helper runs this)
#   sh driveinstall.sh --dry-run DEVICE [SERIAL [MODEL]] prints every command it would run, and runs none of them
# Each step is written to $R/step ("n N name"); it stops at the first one that fails, says why in $R/said, and always
# unmounts what it mounted. Every command and what it said goes to /var/log/tomlin-drive-install.log, which is copied
# onto the drive at the end. Tested with stand-in tools in test/driveinstall2.test.ts; not yet run on a real PC.
set -u
PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"
export PATH
R=${TOMLIN_DRIVE_RUN:-/run/tomlin-node/drive}
U=${TOMLIN_DRIVE_USER:-tomlin-node}
LOG=${TOMLIN_DRIVE_LOG:-/var/log/tomlin-drive-install.log}
LOG_AT=$LOG
MEDIUM=${TOMLIN_DRIVE_MEDIUM:-/run/live/medium}
EFI=${TOMLIN_DRIVE_EFI:-/sys/firmware/efi}
T=${TOMLIN_DRIVE_TARGET:-/mnt/tomlin-drive}
WORK=${TOMLIN_DRIVE_WORK:-/run/tomlin-drive-work}
INSTALL_SH=${TOMLIN_DRIVE_INSTALL_SH:-/run/tomlin-node-drive/install.sh}
SRC=${TOMLIN_DRIVE_SOURCE:-}
# How a device node is checked for (the tests give a stand-in: Windows has no block devices).
BLOCK=${TOMLIN_DRIVE_BLOCK:-test}
# The live system's own packages, taken out of the copy (docs/DRIVE-INSTALL-FACTS.md).
LIVE_PKGS="live-boot live-boot-initramfs-tools live-boot-doc live-config live-config-systemd live-config-doc live-tools live-task-base live-task-localisation live-task-recommended live-task-standard user-setup"
# GRUB for UEFI and what it needs, from the stick's own package pool (not in the squashfs; no network needed).
BOOT_DEBS="grub-common grub2-common grub-efi-amd64-bin efibootmgr libefiboot1t64 libefivar1t64"
MIN=32000000000
N=9
DRY=0
if [ "${1:-}" = --dry-run ]; then
  DRY=1
  LOG=/dev/null
  DEV=${2:-}
  [ -n "$DEV" ] || { echo "Usage: sh driveinstall.sh --dry-run DEVICE [SERIAL [MODEL]]"; exit 2; }
  SERIAL=${3:-its-serial}
  MODEL=${4:-the drive}
  WORD=eraseall
  WHO="(a dry run)"
  HOST=tomlin-0123abcd
fi
exec 3>&1

# ---- Doing, showing and logging ----
log() { echo "$(date -Is 2>/dev/null) $*" >> "$LOG"; }
# A state file for TOMLIN (a plain user): made new under a name no one knows yet (set -C: never opened through a link left
# in the folder) and moved over the old name (mv -T: a link there is replaced, never written through).
put() { [ "$DRY" = 1 ] && return 0; t=$(mktemp -u "$R/.put.XXXXXX") || return 1; (set -C; printf '%s\n' "$2" > "$t") 2>/dev/null || return 1; chown -h "$U" "$t" 2>/dev/null; mv -fT "$t" "$R/$1"; }
show() { [ "$DRY" = 1 ] && printf '%s\n' "$*" >&3; echo "$*" >> "$LOG"; }
# A command: shown and logged with all it says; in a dry run only shown.
x() { show "+ $*"; [ "$DRY" = 1 ] && return 0; "$@" >> "$LOG" 2>&1; }
# A command whose answer is read: in a dry run shown, and the placeholder given first stands for its answer.
q() { ph=$1; shift; show "+ $*"; if [ "$DRY" = 1 ]; then printf '%s\n' "$ph"; return 0; fi; "$@" 2>> "$LOG"; }
# A command fed lines on its input.
feed() { input=$1; shift; show "+ $* <<EOF"; show "$input"; show "EOF"; [ "$DRY" = 1 ] && return 0; printf '%s\n' "$input" | "$@" >> "$LOG" 2>&1; }
# A file written with these words.
write() { show "+ write $1:"; show "$2"; [ "$DRY" = 1 ] && return 0; printf '%s\n' "$2" > "$1"; }
# A check that needs the real PC: said in a dry run, done otherwise.
check() { [ "$DRY" = 1 ] && { show "# check: $1"; return 0; }; return 1; }

n=0
name=Starting
step() { n=$1; name=$2; put step "$n $N $name"; put pct 0; show ""; show "# Step $n of $N: $name"; log "Step $n of $N: $name"; }
# Stopped: everything unmounted first, then the failure said (the admin PC reads it as the end).
stop() {
  log "Stopped at step $n of $N ($name): $*"
  cleanup
  put said "$*"
  put state failed
  [ "$DRY" = 1 ] && printf 'Stopped at step %s of %s: %s\n' "$n" "$N" "$*" >&3
  exit 1
}

# What is mounted, newest first: unmounted in that order at the end, and on any stop.
MOUNTS=""
SAMPLER=""
mnt() {
  x mount "$@" || return 1
  for at; do :; done
  MOUNTS="$at $MOUNTS"
}
cleanup() {
  [ -n "$SAMPLER" ] && kill "$SAMPLER" 2>/dev/null
  SAMPLER=""
  [ -n "$MOUNTS" ] && x sync
  for m in $MOUNTS; do x umount "$m" || x umount -l "$m"; done
  MOUNTS=""
  [ "$DRY" = 1 ] || rm -rf "$WORK" "$R/node.json" "$R/request"
}
trap cleanup EXIT
trap 'stop "The install was ended part way (the helper was stopped)."' INT TERM HUP

# ---- The request, as TOMLIN wrote it (src/driveinstall.ts): one value a line ----
if [ "$DRY" = 0 ]; then
  mkdir -p "$(dirname "$LOG")"
  log "---- Install onto a drive ----"
  # Read in one step: copied once (cp -P copies a link as a link) into root's own work folder and checked there, so the
  # file read line by line below is the one checked, whatever is put in the helper's folder meanwhile.
  [ -f "$R/request" ] && [ ! -L "$R/request" ] && mkdir -p "$WORK" && cp -P "$R/request" "$WORK/request" 2>> "$LOG" \
    && [ -f "$WORK/request" ] && [ ! -L "$WORK/request" ] || { put state failed; put said "No install was asked (no request): nothing was done."; exit 1; }
  line() { sed -n "${1}p" "$WORK/request" | tr -d '\r' | cut -c1-200; }
  WORD=$(line 1)
  DEV=$(line 2)
  SERIAL=$(line 3)
  MODEL=$(line 4)
  WHO=$(line 5)
  HOST=$(line 6)
  # "models": the owner ticked "Also copy the stick's models to the drive" (off unless ticked).
  MODELS=$(line 7)
  put state installing
  put said ''
fi
MODELS=${MODELS:-}
[ "$MODELS" = models ] && COPY_MODELS=1 || COPY_MODELS=0
case "$HOST" in tomlin-*) ;; *) HOST=tomlin-node ;; esac
case "$HOST" in *[!a-z0-9-]*) HOST=tomlin-node ;; esac
# The two parts: nvme0n1 and mmcblk0 have "p1", sda has "1".
case "$DEV" in *[0-9]) P1=${DEV}p1 P2=${DEV}p2 ;; *) P1=${DEV}1 P2=${DEV}2 ;; esac

# ---- 1. Everything checked again here, as root, just before anything is written ----
step 1 "Check the drive"
[ "$WORD" = eraseall ] || stop "The word typed was not eraseall, so nothing was done."
case "$DEV" in /dev/?*) ;; *) stop "No drive was named, so nothing was done." ;; esac
case "$DEV" in *[!A-Za-z0-9/_.:-]*|*..*) stop "That is not a drive's name ($DEV), so nothing was done." ;; esac
log "Asked by $WHO: install onto $DEV ($MODEL, serial $SERIAL); eraseall was typed."
kind=$(q disk lsblk -dno TYPE "$DEV" | head -n1 | tr -d ' ')
[ "$kind" = disk ] || stop "$DEV is not a whole drive on this PC now (it may have been unplugged), so nothing was done."
now=$(q "$SERIAL" lsblk -dno SERIAL "$DEV" | head -n1 | sed 's/^ *//; s/ *$//')
[ -n "$SERIAL" ] && [ "$now" = "$SERIAL" ] || stop "The drive at $DEV is not the one chosen: its serial number is ${now:-not given}, not $SERIAL. Nothing was done."
size=$(q "$MIN" lsblk -dbno SIZE "$DEV" | head -n1 | tr -d ' ')
case "$size" in ''|*[!0-9]*) size=0 ;; esac
[ "$size" -ge "$MIN" ] || stop "$DEV is smaller than 32 GB, so nothing was done."
stickpart=$(q /dev/sdX1 findmnt -n -o SOURCE "$MEDIUM" | head -n1 | sed 's/\[.*\]$//')
[ -n "$stickpart" ] || stop "The stick could not be found among this PC's drives, so nothing was done (the wrong one could be wiped)."
parent=$(q sdX lsblk -dno PKNAME "$stickpart" | head -n1 | tr -d ' ')
stickdisk=$stickpart
[ -n "$parent" ] && stickdisk=/dev/$parent
[ "$stickdisk" != "$DEV" ] || stop "$DEV is the TOMLIN stick itself, so nothing was done."
used=$(q "" lsblk -nro MOUNTPOINTS "$DEV" | grep -v '^$' | head -n 3 | tr '\n' ' ' | sed 's/ $//')
[ -z "$used" ] || stop "$DEV is in use now ($used): TOMLIN does not wipe a drive that is in use. Nothing was done."
check "$EFI is there (this PC started in UEFI mode)" || [ -d "$EFI" ] || stop "This PC started in legacy BIOS mode: TOMLIN installs onto a drive only on a PC started in UEFI mode. Nothing was done."
for f in "$EFI"/efivars/SecureBoot-*; do
  [ -r "$f" ] && [ "$(od -An -t u1 -j 4 -N 1 "$f" 2>/dev/null | tr -d ' \n')" = 1 ] && log "Secure Boot is on: the drive's GRUB is not signed, so turn Secure Boot off in this PC's firmware for it to start."
done
# The stick's own Debian, read-only: the squashfs, never / (that has the RAM overlay and the live user in it).
if [ -z "$SRC" ]; then
  if [ "$DRY" = 1 ] || [ -d /run/live/rootfs/filesystem.squashfs/etc ]; then SRC=/run/live/rootfs/filesystem.squashfs
  else SRC=$(q "" findmnt -n -t squashfs -o TARGET | head -n1); fi
fi
check "$SRC holds the stick's Debian" || { [ -d "$SRC/etc" ] && [ -d "$SRC/usr" ]; } || stop "The stick's own Debian (its squashfs) could not be found, so nothing was done."
# What later steps need, found now: nothing is wiped when one of them is missing.
check "the drive's node config $R/node.json and install.sh are there" || { [ -f "$R/node.json" ] && [ -f "$INSTALL_SH" ]; } || stop "This stick's TOMLIN files for the install are missing: mint the stick again. Nothing was done."
# The drive's node config, taken into root's own folder now as it is (a link is copied as a link, and refused): TOMLIN's
# user can change nothing in it from here on.
x mkdir -p "$WORK" || stop "A work folder could not be made."
x cp -P "$R/node.json" "$WORK/node.json" || stop "The drive's node config could not be read. Nothing was done."
check "$WORK/node.json is a file, not a link" || { [ -f "$WORK/node.json" ] && [ ! -L "$WORK/node.json" ]; } || stop "The drive's node config is not a plain file, so nothing was done."
GRUB_DEB=$(q "$MEDIUM/pool/main/g/grub2/grub-efi-amd64-bin_*_amd64.deb" find "$MEDIUM/pool" -name 'grub-efi-amd64-bin_*_amd64.deb' | head -n1)
[ -n "$GRUB_DEB" ] || stop "The stick carries no GRUB for UEFI in its package pool (it was not written from the Debian image by Rufus?). Write it again with Rufus and mint it again. Nothing was done."
FAT=""
if [ "$DRY" = 1 ]; then FAT=udeb; UDEB="$MEDIUM/pool-udeb/main/d/dosfstools/dosfstools-udeb_*_amd64.udeb"
elif command -v mkfs.fat >/dev/null 2>&1; then FAT=mkfs.fat
elif command -v mkfs.vfat >/dev/null 2>&1; then FAT=mkfs.vfat
else
  UDEB=$(find "$MEDIUM/pool-udeb" -name 'dosfstools-udeb_*.udeb' 2>/dev/null | head -n1)
  if [ -n "$UDEB" ] && command -v dpkg-deb >/dev/null 2>&1; then FAT=udeb
  elif busybox --list 2>/dev/null | grep -qx mkfs.vfat; then FAT=busybox
  else stop "There is no tool here to make the drive's EFI part (mkfs.fat), so nothing was done."; fi
fi
log "Checked: $DEV is a whole drive with serial $now, $size bytes, not the stick ($stickdisk), nothing on it in use; the system comes from $SRC; mkfs.fat from $FAT."

# ---- 2. The drive wiped, and two parts made: EFI (512 MiB) and Linux (the rest) ----
step 2 "Wipe and partition"
for p in $(q "" lsblk -lnpo PATH,TYPE "$DEV" | awk '$2 == "part" { print $1 }'); do
  x wipefs -a "$p" || stop "The old part $p could not be wiped (see the log)."
done
x wipefs -a "$DEV" || stop "The drive could not be wiped (see the log)."
feed 'label: gpt
size=512MiB, type=U, name="EFI"
type=L, name="TOMLIN"' sfdisk --wipe always --wipe-partitions always "$DEV" || stop "The drive could not be partitioned (see the log)."
x udevadm settle --timeout=30
if check "$P1 and $P2 are there (waited for, up to 20 seconds)"; then :; else
  i=0
  until $BLOCK -b "$P1" && $BLOCK -b "$P2"; do
    i=$((i + 1))
    [ "$i" -eq 3 ] && x partx -u "$DEV"
    [ "$i" -eq 6 ] && x blockdev --rereadpt "$DEV"
    [ "$i" -ge 20 ] && stop "The new parts ($P1, $P2) did not appear (see the log)."
    sleep 1
    x udevadm settle --timeout=10
  done
fi

# ---- 3. Their file systems ----
step 3 "Make file systems"
case "$FAT" in
  udeb)
    x mkdir -p "$WORK/dosfs" || stop "A work folder could not be made."
    x dpkg-deb -x "$UDEB" "$WORK/dosfs" || stop "mkfs.fat could not be taken from the stick's dosfstools package (see the log)."
    bin=$(q "$WORK/dosfs/sbin/mkfs.fat" find "$WORK/dosfs" \( -name mkfs.fat -o -name mkfs.vfat -o -name mkdosfs \) -type f | head -n1)
    [ -n "$bin" ] || stop "The stick's dosfstools package has no mkfs.fat in it."
    x "$bin" -F 32 -n EFI "$P1" || stop "The EFI part's file system could not be made (see the log)." ;;
  busybox) x busybox mkfs.vfat -n EFI "$P1" || stop "The EFI part's file system could not be made (see the log)." ;;
  *) x "$FAT" -F 32 -n EFI "$P1" || stop "The EFI part's file system could not be made (see the log)." ;;
esac
x mkfs.ext4 -F -L tomlin "$P2" || stop "The system part's file system could not be made (see the log)."

# ---- 4. The stick's Debian copied onto the drive ----
step 4 "Copy the system"
x mkdir -p "$T" || stop "The drive could not be opened here."
mnt "$P2" "$T" || stop "The new system part could not be opened (see the log)."
total=$(q 0 du -sxb "$SRC" | cut -f1)
case "$total" in ''|*[!0-9]*) total=0 ;; esac
if [ "$DRY" = 0 ] && [ "$total" -gt 0 ]; then
  base=$(df -B1 --output=used "$T" 2>/dev/null | tail -n1 | tr -d ' ')
  case "$base" in ''|*[!0-9]*) base=0 ;; esac
  (
    while sleep 5; do
      u=$(df -B1 --output=used "$T" 2>/dev/null | tail -n1 | tr -d ' ')
      case "$u" in ''|*[!0-9]*) continue ;; esac
      p=$(( (u - base) * 100 / total ))
      [ "$p" -gt 99 ] && p=99
      [ "$p" -lt 0 ] && p=0
      put pct "$p"
    done
  ) > /dev/null 2>&1 3>&- &
  SAMPLER=$!
fi
if [ "$DRY" = 1 ] || command -v rsync >/dev/null 2>&1; then
  x rsync -aHAX --numeric-ids "$SRC/" "$T/" || stop "The system could not be copied onto the drive (see the log)."
else
  x sh -c 'cd "$1" && tar -cpf - --numeric-owner --xattrs . | tar -xpf - --numeric-owner --xattrs -C "$2"' copy "$SRC" "$T" || stop "The system could not be copied onto the drive (see the log)."
fi
[ -n "$SAMPLER" ] && kill "$SAMPLER" 2>/dev/null
SAMPLER=""
put pct 100
check "the copy has /etc and /usr" || { [ -d "$T/etc" ] && [ -d "$T/usr" ]; } || stop "The copy on the drive is not whole (see the log)."

# ---- 5. The copy made a system of its own: its parts by UUID, its name, its boot folder ----
step 5 "Set up the system"
ROOT_UUID=$(q "<uuid of $P2>" blkid -s UUID -o value "$P2" | head -n1)
EFI_UUID=$(q "<uuid of $P1>" blkid -s UUID -o value "$P1" | head -n1)
[ -n "$ROOT_UUID" ] && [ -n "$EFI_UUID" ] || stop "The new parts' UUIDs could not be read (see the log)."
write "$T/etc/fstab" "# Installed onto this drive by TOMLIN, from a TOMLIN stick.
UUID=$ROOT_UUID / ext4 errors=remount-ro 0 1
UUID=$EFI_UUID /boot/efi vfat umask=0077 0 1" || stop "The drive's fstab could not be written."
write "$T/etc/hostname" "$HOST" || stop "The drive's name could not be written."
write "$T/etc/hosts" "127.0.0.1	localhost
127.0.1.1	$HOST
::1	localhost ip6-localhost ip6-loopback
ff02::1	ip6-allnodes
ff02::2	ip6-allrouters" || stop "The drive's hosts file could not be written."
# Empty: systemd makes this PC's own machine id at its first start from the drive.
x cp /dev/null "$T/etc/machine-id" || stop "The machine id could not be cleared."
x mkdir -p "$T/boot/efi" || stop "The drive's /boot/efi could not be made."
mnt "$P1" "$T/boot/efi" || stop "The EFI part could not be opened (see the log)."
# No service is started by what is installed or taken out in the copy (Debian's policy-rc.d; taken away at step 9).
write "$T/usr/sbin/policy-rc.d" "#!/bin/sh
exit 101" || stop "The copy could not be kept from starting services."
x chmod 0755 "$T/usr/sbin/policy-rc.d"
# Not /sys/firmware/efi/efivars: nothing run in the copy can write the PC's boot entries.
for d in dev dev/pts proc sys run; do
  x mkdir -p "$T/$d"
  mnt --bind "/$d" "$T/$d" || stop "/$d could not be opened in the copy (see the log)."
done
kv=$(q "<kernel version>" ls "$T/lib/modules" | head -n1)
[ -n "$kv" ] || stop "The copy has no kernel modules in it (see the log)."
if check "$T/boot has vmlinuz-$kv and initrd.img-$kv (else they are copied from $MEDIUM/live)"; then :; else
  if [ ! -e "$T/boot/vmlinuz-$kv" ]; then
    k=$(ls "$MEDIUM"/live/vmlinuz* 2>/dev/null | head -n1)
    [ -n "$k" ] || stop "No kernel was found to start the drive with."
    x cp "$k" "$T/boot/vmlinuz-$kv" || stop "The kernel could not be copied."
  fi
  if [ ! -e "$T/boot/initrd.img-$kv" ]; then
    i=$(ls "$MEDIUM"/live/initrd.img* 2>/dev/null | head -n1)
    [ -n "$i" ] || stop "No initrd was found to start the drive with."
    x cp "$i" "$T/boot/initrd.img-$kv" || stop "The initrd could not be copied."
  fi
fi

# ---- 6. live-boot, live-config and the rest taken out, and the drive's own initrd made ----
step 6 "Remove the live parts"
div=$(q "" chroot "$T" dpkg-divert --list /usr/sbin/update-initramfs)
[ -n "$div" ] && log "Before the purge: $div"
if [ "$DRY" = 1 ]; then gone=$LIVE_PKGS
else gone=$(chroot "$T" dpkg-query -W -f '${Package} ${Status}\n' $LIVE_PKGS 2>> "$LOG" | awk '$4 == "installed" { printf "%s ", $1 }'); fi
log "Live packages in the copy: ${gone:-none}"
if [ -n "$gone" ]; then
  x chroot "$T" env DEBIAN_FRONTEND=noninteractive apt-get purge -y $gone \
    || x chroot "$T" env DEBIAN_FRONTEND=noninteractive dpkg --purge $gone \
    || stop "The live parts could not be taken out of the copy (see the log)."
fi
# live-tools puts its own update-initramfs in place of Debian's: its purge gives Debian's back; a diversion left is taken away.
div=$(q "" chroot "$T" dpkg-divert --list /usr/sbin/update-initramfs)
if [ -n "$div" ]; then
  log "Left after the purge: $div"
  x chroot "$T" dpkg-divert --package live-tools --remove --rename /usr/sbin/update-initramfs || stop "live-tools' update-initramfs could not be taken away (see the log)."
fi
x chroot "$T" update-initramfs -u -k all || stop "The drive's own initrd could not be made (see the log)."

# ---- 7. GRUB from the stick's own pool, as a removable boot loader: no boot entry written, the boot order untouched ----
step 7 "Boot loader"
x mkdir -p "$T/tmp/tomlin-debs" || stop "A folder for GRUB's packages could not be made in the copy."
installed() { [ "$(chroot "$T" dpkg-query -W -f '${Status}' "$1" 2>/dev/null)" = "install ok installed" ]; }
if [ "$DRY" = 1 ]; then
  for p in $BOOT_DEBS; do x cp "$MEDIUM/pool/main/.../${p}_*.deb" "$T/tmp/tomlin-debs/"; done
  show "# (and what they need that the copy lacks, from the same pool, found when it runs)"
else
  want=$BOOT_DEBS
  have=" "
  round=0
  while [ -n "$want" ] && [ "$round" -lt 4 ]; do
    next=""
    for p in $want; do
      case "$have" in *" $p "*) continue ;; esac
      have="$have$p "
      f=$(find "$MEDIUM/pool" \( -name "${p}_*_amd64.deb" -o -name "${p}_*_all.deb" \) 2>/dev/null | head -n1)
      if [ -z "$f" ]; then
        case " $BOOT_DEBS " in *" $p "*) stop "The stick's package pool has no $p, which GRUB needs (see the log)." ;; esac
        log "$p is needed but not in the stick's pool: left to dpkg to say."
        continue
      fi
      x cp "$f" "$T/tmp/tomlin-debs/" || stop "$p could not be copied into the copy."
      for dep in $(dpkg-deb -f "$f" Depends 2>> "$LOG" | tr ',' '\n' | sed 's/|.*//; s/(.*//; s/:any//; s/[[:space:]]//g'); do
        installed "$dep" || next="$next $dep"
      done
    done
    want=$next
    round=$((round + 1))
  done
fi
x chroot "$T" sh -c 'dpkg -i /tmp/tomlin-debs/*.deb' || stop "GRUB's packages could not be installed in the copy (see the log)."
if check "$T/etc/default/grub is there (else Debian's default is put in)"; then :; else
  [ -f "$T/etc/default/grub" ] || [ ! -f "$T/usr/share/grub/default/grub" ] || { x mkdir -p "$T/etc/default"; x cp "$T/usr/share/grub/default/grub" "$T/etc/default/grub"; }
fi
x chroot "$T" grub-install --target=x86_64-efi --efi-directory=/boot/efi --removable --no-nvram || stop "GRUB could not be put on the drive (see the log)."
x chroot "$T" update-grub || stop "GRUB's menu could not be made (see the log)."
x rm -rf "$T/tmp/tomlin-debs"

# ---- 8. TOMLIN, as an installed node with the drive's own identity (install.sh drive) ----
step 8 "Add TOMLIN"
x mkdir -p "$T/mnt/tomlin-stick" || stop "A folder for the stick could not be made in the copy."
mnt --bind "$MEDIUM" "$T/mnt/tomlin-stick" || stop "The stick could not be opened in the copy (see the log)."
x mount -o remount,bind,ro "$T/mnt/tomlin-stick" || stop "The stick could not be opened read-only in the copy (see the log)."
x cp "$INSTALL_SH" "$T/tmp/tomlin-install.sh" || stop "TOMLIN's installer could not be copied into the copy."
x cp "$WORK/node.json" "$T/tmp/tomlin-node.json" || stop "The drive's node config could not be copied into the copy."
x chmod 0600 "$T/tmp/tomlin-node.json"
x chroot "$T" env TOMLIN_INSTALL_CHROOT=1 TOMLIN_INSTALL_FROM=/mnt/tomlin-stick/tomlin TOMLIN_INSTALL_NODE=/tmp/tomlin-node.json TOMLIN_INSTALL_MODELS=$COPY_MODELS sh /tmp/tomlin-install.sh drive || stop "TOMLIN could not be added to the drive (see the log)."
x rm -f "$T/tmp/tomlin-install.sh" "$T/tmp/tomlin-node.json"

# ---- 9. Checked, the log copied in, everything unmounted ----
step 9 "Check and finish"
x rm -f "$T/usr/sbin/policy-rc.d"
check "TOMLIN's service, its user, GRUB's BOOTX64.EFI and grub.cfg, and fstab's UUIDs as blkid reads them" || {
  [ -f "$T/etc/systemd/system/tomlin-node-installed.service" ] || stop "TOMLIN's service is not on the drive (see the log)."
  [ -L "$T/etc/systemd/system/multi-user.target.wants/tomlin-node-installed.service" ] || [ -f "$T/etc/systemd/system/multi-user.target.wants/tomlin-node-installed.service" ] || stop "TOMLIN's service is not started at the drive's boot (see the log)."
  grep -q '^tomlin-node:' "$T/etc/passwd" || stop "TOMLIN's user is not on the drive (see the log)."
  [ -f "$T/boot/efi/EFI/BOOT/BOOTX64.EFI" ] || stop "GRUB's EFI/BOOT/BOOTX64.EFI is not on the drive's EFI part (see the log)."
  [ -f "$T/boot/grub/grub.cfg" ] || stop "GRUB's menu is not on the drive (see the log)."
  [ "$(blkid -s UUID -o value "$P2" 2>> "$LOG" | head -n1)" = "$ROOT_UUID" ] && grep -q "^UUID=$ROOT_UUID / ext4 " "$T/etc/fstab" || stop "The drive's fstab does not name its system part (see the log)."
  [ "$(blkid -s UUID -o value "$P1" 2>> "$LOG" | head -n1)" = "$EFI_UUID" ] && grep -q "^UUID=$EFI_UUID /boot/efi vfat " "$T/etc/fstab" || stop "The drive's fstab does not name its EFI part (see the log)."
}
log "Installed onto $DEV ($MODEL, serial $SERIAL) as $HOST."
x mkdir -p "$T/var/log"
show "+ cp $LOG_AT $T/var/log/tomlin-drive-install.log"
[ "$DRY" = 1 ] || cp "$LOG" "$T/var/log/tomlin-drive-install.log" 2>/dev/null
cleanup
put pct 100
put said "Installed"
put state installed
exit 0
