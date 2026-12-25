"""install-state.py's reading of wisp-config.json: run by `npm run check`
(python3 -m unittest)."""
import json
import os
import subprocess
import sys
import tempfile
import unittest

INSTALL_STATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'install-state.py')


def run(command, text):
    """The command's answer for a config file holding `text`; None for no file."""
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, 'wisp-config.json')
        if text is not None:
            with open(path, 'w', encoding='utf-8') as f:
                f.write(text)
        return subprocess.run([sys.executable, '-I', INSTALL_STATE, command, path], capture_output=True, text=True)


class VmsPath(unittest.TestCase):
    def test_the_setting(self):
        r = run('vms-path', json.dumps({'vmsPath': ' /srv/my vms '}))
        self.assertEqual((r.returncode, r.stdout), (0, '/srv/my vms\n'))

    def test_the_default_with_no_file_or_no_key(self):
        for text in (None, '{"serverName": "x"}'):
            r = run('vms-path', text)
            self.assertEqual((r.returncode, r.stdout), (0, '/var/lib/wisp/vms\n'))

    def test_a_config_it_cannot_take_it_from_names_no_folder(self):
        for text in ('{', '[]', '{"vmsPath": null}', '{"vmsPath": ""}', '{"vmsPath": "vms"}', '{"vmsPath": 1}'):
            r = run('vms-path', text)
            self.assertEqual((r.returncode, r.stdout), (2, ''), text)
            self.assertIn('ERROR: ', r.stderr)


class ServerName(unittest.TestCase):
    def test_named_unnamed_and_not_json(self):
        for text, code in (('{"serverName": "tini"}', 0), ('{"serverName": ""}', 1), ('{}', 1), ('{', 2)):
            self.assertEqual(run('server-name', text).returncode, code, text)


if __name__ == '__main__':
    unittest.main()
