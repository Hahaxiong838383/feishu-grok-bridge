"""Private gateway socket for the authenticated Rayman Feishu card."""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import socket
import struct
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
import approval_scopes as scopes
from native_settings import edit_lock

CARD = Path('/var/lib/h-agy-scope-cards/rayman.chen')
POLICY = Path('/var/lib/h-agy-seat-scopes/rayman.chen')
TTL = 15 * 60


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def store(directory, state):
    fd, name = tempfile.mkstemp(dir=directory)
    try:
        with os.fdopen(fd, 'w') as stream:
            json.dump(state, stream)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, directory/'card.json')
    finally:
        Path(name).unlink(missing_ok=True)


def view(state, active):
    return {'nonce': state['nonce'], 'selected': state['selected'], 'active': sorted(active),
            'choices': scopes.SCOPES, 'expires': state['expires']}


def handle(req, directory=CARD, policy=POLICY, now=None):
    now = int(time.time()) if now is None else now
    if req.get('op') == 'check' and set(req) == {'op','scope'}:
        scope = req['scope']
        if scope not in scopes.SCOPES:
            raise ValueError('未知授权')
        return {'enabled':scope in scopes.read_policy(policy)[1]}
    catalog = digest(json.dumps(sorted(scopes.SCOPES)))
    keys = {'app': r'cli_[a-zA-Z0-9]+', 'actor': r'ou_[a-zA-Z0-9]+', 'chat': r'oc_[a-zA-Z0-9]+'}
    if not all(isinstance(req.get(k), str) and re.fullmatch(pattern, req[k]) for k, pattern in keys.items()):
        raise ValueError('身份不匹配')
    identity = digest(json.dumps([req[k] for k in keys]))
    with edit_lock(directory):
        version, active = scopes.read_policy(policy)
        if req['op'] == 'issue':
            state = {'identity': identity, 'catalog': catalog, 'nonce': secrets.token_hex(20), 'version': version,
                     'selected': sorted(active), 'expires': now+TTL, 'message': None}
            store(directory, state)
            return view(state, active)
        state = json.loads((directory/'card.json').read_bytes())
        if (state.get('catalog') != catalog or state['identity'] != identity or state['expires'] <= now or state['version'] != version
                or not secrets.compare_digest(state['nonce'], req.get('nonce', ''))):
            raise ValueError('卡片已失效，请发送「自动批准」获取新卡')
        message = req.get('message', '')
        if not re.fullmatch(r'om_[a-zA-Z0-9]+', message):
            raise ValueError('消息不匹配')
        if req['op'] == 'bind' and state['message'] is None:
            state['message'] = digest(message)
            store(directory, state)
            return {'bound': True}
        if req['op'] != 'click' or state['message'] != digest(message):
            raise ValueError('请在本人原私聊卡片操作')
        action = req['action']
        selected = set(state['selected'])
        if action in scopes.SCOPES:
            selected ^= {action}
        elif action == 'all':
            selected = set(scopes.SCOPES)
        elif action in ('confirm', 'enable_all', 'off'):
            if action == 'enable_all':
                selected = set(scopes.SCOPES)
            if action == 'confirm' and not selected:
                raise ValueError('请先勾选范围')
            if action == 'off':
                selected.clear()
            # Compare the version under the same policy lock as web saves and disabling.
            scopes.save_policy(policy, selected, version, disable=(action == 'off'), compare_version=True)
            version, active = scopes.read_policy(policy)
            if active != selected:
                raise ValueError('授权已更新，请重新打开')
        else:
            raise ValueError('未知操作')
        state.update(nonce=secrets.token_hex(20), version=version, selected=sorted(selected))
        store(directory, state)
        return view(state, active)


def main():
    # systemd owns the socket. Only the shared gateway uid can connect.
    import pwd
    conn = socket.socket(fileno=0)
    _, uid, _ = struct.unpack('3i', conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    if uid != pwd.getpwnam('chuan').pw_uid:
        return
    conn.settimeout(2)
    try:
        with conn.makefile('rb') as stream:
            line = stream.readline(2049)
        if len(line)>2048 or not line.endswith(b'\n'):
            raise ValueError('请求无效')
        result={'ok':True,'data':handle(json.loads(line))}
    except (ValueError, OSError, TypeError, KeyError):
        result={'ok':False}
    conn.sendall(json.dumps(result,ensure_ascii=False).encode()+b'\n')


if __name__ == '__main__':
    main()
