"""What libvirt's XML says, read for setup's steps; run with lib.sh's
SETUP_PYTHON.

  libvirt.py qemu-gid
      reads `virsh capabilities` on stdin; prints the id of the group libvirt
      runs QEMU under, the one it gives a running VM's disk images to
  libvirt.py disk-images
      reads `virsh dumpxml` on stdin; prints the path of each disk image file
      the definition names, each ended by a NUL: not its CD-ROMs, nor a disk
      that is no file (a block device, a volume)
"""
import sys
import xml.etree.ElementTree as ET


def qemu_gid():
    for model in ET.parse(sys.stdin).iterfind('host/secmodel'):
        if model.findtext('model') != 'dac':
            continue
        label = model.findtext('baselabel') or ''
        # "+<uid>:+<gid>": the plus says that a number follows, not a name.
        gid = label.partition(':')[2].removeprefix('+')
        if gid.isdecimal():
            print(gid)
            return
    sys.exit("libvirt's capabilities name no user and group for QEMU")


def disk_images():
    for disk in ET.parse(sys.stdin).iterfind('devices/disk'):
        if disk.get('type') != 'file' or disk.get('device', 'disk') != 'disk':
            continue
        source = disk.find('source')
        path = source.get('file') if source is not None else None
        if path:
            sys.stdout.write(path + '\0')


COMMANDS = {'qemu-gid': qemu_gid, 'disk-images': disk_images}

if __name__ == '__main__':
    COMMANDS[sys.argv[1]](*sys.argv[2:])
