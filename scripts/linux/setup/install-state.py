"""What config/wisp-config.json holds, for install-state.sh; run with lib.sh's
SETUP_PYTHON. Each command exits 2, saying why, when the file cannot be read or
is not JSON.

  install-state.py server-name <wisp-config.json>
      exits 0 when the config names the server (a non-empty serverName), 1 when
      it does not
  install-state.py vms-path <wisp-config.json>
      prints the VM directory: the vmsPath setting, or its default when the file
      or the key is not there, as the backend reads it
      (backend/src/lib/configSchema.js); a value the backend refuses exits 2
"""
import json
import sys

DEFAULT_VMS_PATH = '/var/lib/wisp/vms'


def stop(message):
    print(f'ERROR: {message}', file=sys.stderr)
    sys.exit(2)


def read_config(path):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except ValueError as err:
        stop(f'{path} is not JSON: {err}')
    except OSError as err:
        if isinstance(err, FileNotFoundError):
            return {}
        stop(f'{path} cannot be read: {err.strerror}')


def server_name(path):
    config = read_config(path)
    name = config.get('serverName') if isinstance(config, dict) else None
    sys.exit(0 if isinstance(name, str) and name else 1)


def vms_path(path):
    config = read_config(path)
    if not isinstance(config, dict):
        stop(f'{path} is not an object')
    value = config.get('vmsPath', DEFAULT_VMS_PATH)
    if not isinstance(value, str) or not value.strip().startswith('/'):
        stop(f'{path}: vmsPath must be an absolute path')
    print(value.strip())


COMMANDS = {'server-name': server_name, 'vms-path': vms_path}

if __name__ == '__main__':
    COMMANDS[sys.argv[1]](*sys.argv[2:])
