"""Provision the updater from a verified root-owned release. Leave its timer stopped until accepted."""
import hashlib
import json
import os
from pathlib import Path

SYSTEM = Path('/etc/systemd/system')
PROGRAM = Path('/usr/local/lib/h-agy-update')
SOURCE = Path(__file__).resolve().parent
BASE = 'h-agy-rayman-acp'
PROBE = 'h-agy-update-probe'


def units():
    service = (SYSTEM/(BASE+'@.service')).read_text()
    binds = (SYSTEM/(BASE+'@.service.d/80-approval-scopes.conf')).read_text()
    sock = (SYSTEM/(BASE+'.socket')).read_text()
    old = '/usr/lib/h-agy-personal-web/agy:/native/bin/agy'
    if service.count(old)!=1 or sock.count('/cli.sock')!=1:
        raise RuntimeError('unknown seat configuration')
    yield SYSTEM/(PROBE+'@.service'), (service.replace(old,'/opt/h-agy-cli/check/agy:/native/bin/agy')+'\n'+binds).encode()
    yield SYSTEM/(PROBE+'.socket'), sock.replace('/cli.sock','/check-update.sock').encode()
    for name in ('update.py','check.py','report.mjs','h-agy-update.timer','h-agy-update.service'):
        yield (SYSTEM if name.startswith('h-agy-') else PROGRAM)/name, (SOURCE/name).read_bytes()


def main():
    inventory = {}
    paths = dict(units())
    for path in paths:
        if path.is_symlink() or (path.exists() and path.read_bytes()!=paths[path]):
            raise RuntimeError('unexpected previous installation')
    for directory,mode in [(PROGRAM,0o755),(Path('/opt/h-agy-cli/check'),0o755),(Path('/var/lib/h-agy-update'),0o700)]:
        directory.mkdir(mode=mode,exist_ok=True)
        if directory.resolve()!=directory or directory.stat().st_uid!=0:
            raise RuntimeError('invalid owner')
        directory.chmod(mode)
    for path, content in paths.items():
        if not path.exists():
            with path.open('xb') as out:
                out.write(content)
        path.chmod(0o644)
        inventory[path.name]=hashlib.sha256(path.read_bytes()).hexdigest()
    print(json.dumps(inventory))


if __name__ == '__main__' and os.geteuid()==0:
    main()
