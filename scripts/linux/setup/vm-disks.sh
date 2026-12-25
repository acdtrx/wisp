#!/usr/bin/env bash
# Setup step: every disk image in Wisp's VM directory that a VM definition names
# group-writable (0660), so the deploy user, in the group libvirt runs QEMU
# under, can write it whichever of the two holds it; and a stopped VM's image
# back with the deploy user, which libvirt forgets after an unclean host stop. A
# running VM's image keeps its owner: QEMU's, until the VM stops. An image
# anywhere else is not Wisp's to change. Run as root.
# Usage: vm-disks.sh <project-root> <deploy-user>
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "ERROR: This script must be run as root (use sudo)."
  exit 1
fi

PROJECT_ROOT="${1:-}"
DEPLOY_USER="${2:-}"
if [[ -z "$PROJECT_ROOT" || -z "$DEPLOY_USER" ]]; then
  echo "Usage: $0 <project-root> <deploy-user>"
  exit 1
fi

SETUP_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=step.sh
source "$SETUP_DIR/step.sh"
step_begin
# shellcheck source=install-state.sh
source "$SETUP_DIR/install-state.sh"

echo "--- VM disk images ---"

DEPLOY_OWNER="$DEPLOY_USER:$(id -gn "$DEPLOY_USER")"

# bounded <cmd...>: a call that can hang (libvirt, an image on a dead share).
bounded() { timeout -k "$NET_KILL_SEC" "$NET_CMD_SEC" "$@"; }

# real_path <path>: symbolic links followed as the kernel does, also where the
# path's end is not there: how the backend resolves a path it is given
# (backend/src/lib/paths.js, realLocation).
real_path() { bounded realpath -m -- "$1" 2>/dev/null; }

VMS_PATH="$(vms_path "$PROJECT_ROOT")" || fail "cannot read the VM directory from the config"
VMS_DIR="$(real_path "$VMS_PATH")" || fail "cannot look at the VM directory $VMS_PATH"

# all_vms, running_vms: their UUIDs, one a line.
all_vms() { bounded virsh -q list --all --uuid || fail "virsh cannot list the VMs"; }
running_vms() { bounded virsh -q list --uuid || fail "virsh cannot list the running VMs"; }

# vm_images <uuid>: in IMAGES, the images a VM's definitions name — the running
# one and the saved one. None for a VM that is gone since it was listed (one shut
# down that had no saved definition, one undefined): that VM is done with.
vm_images() {
  local xml list saved vms images=()
  xml="$(staged_file)"
  list="$(staged_file)"
  IMAGES=()
  for saved in "" --inactive; do
    if ! bounded virsh dumpxml "$1" ${saved:+"$saved"} > "$xml"; then
      vms="$(all_vms)" || exit 1
      [[ $'\n'"$vms"$'\n' != *$'\n'"$1"$'\n'* ]] || fail "virsh cannot read the definition of VM $1"
      return 0
    fi
    "${SETUP_PYTHON[@]}" "$SETUP_DIR/libvirt.py" disk-images < "$xml" > "$list" || fail "cannot read the definition of VM $1"
    mapfile -d '' -t -O "${#images[@]}" images < "$list"
  done
  IMAGES=("${images[@]}")
}

# image_stat <path> <format>: of the file itself, a symbolic link followed.
image_stat() { bounded stat -L -c "$2" -- "$1" 2>/dev/null; }

# may_change <path>: whether setup changes this image, its mode and its owner:
# the one place that decides it. Only a regular file that really lies in the VM
# directory; an image anywhere else is passed over in silence, as none of
# setup's business.
may_change() {
  local real kind
  real="$(real_path "$1")" || return 1
  [[ "$real" == "${VMS_DIR%/}/"* ]] || return 1
  if ! kind="$(image_stat "$1" %F)"; then
    echo "  left as it is, not there or not readable: $1"
    return 1
  fi
  [[ "$kind" == "regular file" || "$kind" == "regular empty file" ]]
}

# read_held: in HELD, the images the running VMs hold, by path, and by device and
# inode too: two definitions can name one file by two paths. An image that cannot
# be looked at is held by its path all the same. Read again only when other VMs
# run than at the last read, until they are the same before and after: a VM is
# listed as running before libvirt gives its images to QEMU.
declare -A HELD=()
HELD_BY=unread
read_held() {
  local vms uuid image id
  while :; do
    vms="$(running_vms)" || exit 1
    [[ "$vms" != "$HELD_BY" ]] || return 0
    HELD=()
    HELD_BY="$vms"
    for uuid in $vms; do
      vm_images "$uuid"
      for image in "${IMAGES[@]}"; do
        HELD[$image]=1
        if id="$(image_stat "$image" %d:%i)"; then HELD[$id]=1; fi
      done
    done
  done
}

# An image that cannot be changed is named and left: one VM's disk on a drive
# that is gone, or on a filesystem that keeps its own modes, does not fail setup.
ALL_VMS="$(all_vms)" || exit 1
CHANGEABLE=()
declare -A SEEN=()
for uuid in $ALL_VMS; do
  vm_images "$uuid"
  for image in "${IMAGES[@]}"; do
    [[ -z "${SEEN[$image]:-}" ]] || continue
    SEEN[$image]=1
    if may_change "$image"; then CHANGEABLE+=("$image"); fi
  done
done

for image in "${CHANGEABLE[@]}"; do
  [[ "$(image_stat "$image" %a)" != 660 ]] || continue
  if bounded chmod 0660 -- "$image" && [[ "$(image_stat "$image" %a)" == 660 ]]; then
    changed "$image mode 0660"
  else
    echo "  left as it is, its mode cannot be set: $image"
  fi
done

for image in "${CHANGEABLE[@]}"; do
  id="$(image_stat "$image" %d:%i)" || continue
  owner="$(image_stat "$image" %U:%G)" || continue
  [[ "$owner" != "$DEPLOY_OWNER" ]] || continue
  # The last thing before the change: a VM can be started while setup runs.
  read_held
  [[ -z "${HELD[$image]:-}${HELD[$id]:-}" ]] || continue
  if bounded chown "$DEPLOY_OWNER" -- "$image" && [[ "$(image_stat "$image" %U:%G)" == "$DEPLOY_OWNER" ]]; then
    changed "$image owned by $DEPLOY_OWNER"
  else
    echo "  left as it is, its owner cannot be set: $image"
  fi
done
step_done
