#!/usr/bin/env bash
# Setup step: every disk image a VM definition names group-writable (0660), so
# the deploy user, in the group libvirt runs QEMU under, can write it whichever
# of the two holds it; and a stopped VM's image back with the deploy user, which
# libvirt forgets after an unclean host stop. A running VM's image keeps its
# owner: QEMU's, until the VM stops. Run as root.
# Usage: vm-disks.sh <deploy-user>
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "ERROR: This script must be run as root (use sudo)."
  exit 1
fi

DEPLOY_USER="${1:-}"
if [[ -z "$DEPLOY_USER" ]]; then
  echo "Usage: $0 <deploy-user>"
  exit 1
fi

SETUP_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=step.sh
source "$SETUP_DIR/step.sh"
step_begin

echo "--- VM disk images ---"

DEPLOY_OWNER="$DEPLOY_USER:$(id -gn "$DEPLOY_USER")"

# bounded <cmd...>: a call that can hang (libvirt, an image on a dead share).
bounded() { timeout -k "$NET_KILL_SEC" "$NET_CMD_SEC" "$@"; }

# definition_images <uuid> [--inactive]: the images of a VM's definition — the
# running one's when it runs, the saved one's with --inactive — in IMAGES.
definition_images() {
  local xml list
  xml="$(staged_file)"
  list="$(staged_file)"
  bounded virsh dumpxml "$@" > "$xml" || fail "virsh cannot read the definition of VM $1"
  "${SETUP_PYTHON[@]}" "$SETUP_DIR/libvirt.py" disk-images < "$xml" > "$list" || fail "cannot read the definition of VM $1"
  mapfile -d '' -t IMAGES < "$list"
}

# image_stat <path> <format>: of the file itself, a symbolic link followed.
image_stat() { bounded stat -L -c "$2" -- "$1" 2>/dev/null; }

ALL_VMS="$(bounded virsh -q list --all --uuid)" || fail "virsh cannot list the VMs"
ALL_IMAGES=()
for uuid in $ALL_VMS; do
  definition_images "$uuid"
  ALL_IMAGES+=("${IMAGES[@]}")
  definition_images "$uuid" --inactive
  ALL_IMAGES+=("${IMAGES[@]}")
done

# An image that cannot be changed is named and left: one VM's disk on a drive
# that is gone, or on a filesystem that keeps its own modes, does not fail setup.
PRESENT=()
declare -A SEEN=()
for image in "${ALL_IMAGES[@]}"; do
  [[ -z "${SEEN[$image]:-}" ]] || continue
  SEEN[$image]=1
  if ! kind="$(image_stat "$image" %F)"; then
    echo "  left as it is, not there or not readable: $image"
    continue
  fi
  [[ "$kind" == "regular file" || "$kind" == "regular empty file" ]] || continue
  PRESENT+=("$image")
  [[ "$(image_stat "$image" %a)" != 660 ]] || continue
  if bounded chmod 0660 -- "$image" && [[ "$(image_stat "$image" %a)" == 660 ]]; then
    changed "$image mode 0660"
  else
    echo "  left as it is, its mode cannot be set: $image"
  fi
done

# The files the running VMs hold, by device and inode: two definitions can name
# one file, by two paths. Read last, right before the owners change.
RUNNING_VMS="$(bounded virsh -q list --uuid)" || fail "virsh cannot list the running VMs"
declare -A HELD=()
for uuid in $RUNNING_VMS; do
  definition_images "$uuid"
  held=("${IMAGES[@]}")
  definition_images "$uuid" --inactive
  held+=("${IMAGES[@]}")
  for image in "${held[@]}"; do
    if id="$(image_stat "$image" %d:%i)"; then HELD[$id]=1; fi
  done
done
for image in "${PRESENT[@]}"; do
  id="$(image_stat "$image" %d:%i)" || continue
  [[ -z "${HELD[$id]:-}" ]] || continue
  [[ "$(image_stat "$image" %U:%G)" != "$DEPLOY_OWNER" ]] || continue
  if bounded chown "$DEPLOY_OWNER" -- "$image" && [[ "$(image_stat "$image" %U:%G)" == "$DEPLOY_OWNER" ]]; then
    changed "$image owned by $DEPLOY_OWNER"
  else
    echo "  left as it is, its owner cannot be set: $image"
  fi
done
step_done
