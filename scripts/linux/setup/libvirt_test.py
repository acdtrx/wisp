"""libvirt.py's reading of virsh's XML, without a host: run by `npm run check`
(python3 -m unittest)."""
import os
import subprocess
import sys
import unittest

LIBVIRT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'libvirt.py')


def run(command, xml):
    return subprocess.run([sys.executable, '-I', LIBVIRT, command], input=xml, capture_output=True, text=True)


def capabilities(*secmodels):
    return f"<capabilities><host>{''.join(secmodels)}</host><guest/></capabilities>"


APPARMOR = '<secmodel><model>apparmor</model><doi>0</doi></secmodel>'
DAC = ("<secmodel><model>dac</model><doi>0</doi><baselabel type='kvm'>+64055:+992</baselabel>"
       "<baselabel type='qemu'>+64055:+992</baselabel></secmodel>")


class QemuGid(unittest.TestCase):
    def test_the_dac_label_names_the_group(self):
        r = run('qemu-gid', capabilities(APPARMOR, DAC))
        self.assertEqual((r.returncode, r.stdout), (0, '992\n'))

    def test_no_dac_label_fails(self):
        r = run('qemu-gid', capabilities(APPARMOR))
        self.assertEqual((r.returncode, r.stdout), (1, ''))
        self.assertIn('no user and group for QEMU', r.stderr)


def disk_images(*disks):
    r = run('disk-images', f"<domain type='kvm'><name>vm</name><devices>{''.join(disks)}</devices></domain>")
    assert r.returncode == 0, r.stderr
    return r.stdout


class DiskImages(unittest.TestCase):
    def test_each_disk_image_whatever_its_format(self):
        self.assertEqual(disk_images(
            "<disk type='file' device='disk'><driver name='qemu' type='qcow2'/><source file='/vms/a b/disk0.qcow2'/></disk>",
            "<disk type='file'><source file='/images/data &amp; more.raw' index='1'/></disk>",
        ), '/vms/a b/disk0.qcow2\0/images/data & more.raw\0')

    def test_not_a_cdrom_nor_a_disk_that_is_no_file(self):
        self.assertEqual(disk_images(
            "<disk type='file' device='cdrom'><source file='/images/setup.iso'/><readonly/></disk>",
            "<disk type='file' device='cdrom'/>",
            "<disk type='block' device='disk'><source dev='/dev/sdb'/></disk>",
            "<disk type='volume' device='disk'><source pool='p' volume='v'/></disk>",
        ), '')

    def test_not_the_files_below_an_overlay(self):
        self.assertEqual(disk_images(
            "<disk type='file' device='disk'><source file='/vms/a/disk0.snap'/>"
            "<backingStore type='file'><source file='/vms/a/disk0.qcow2'/></backingStore></disk>",
        ), '/vms/a/disk0.snap\0')


if __name__ == '__main__':
    unittest.main()
