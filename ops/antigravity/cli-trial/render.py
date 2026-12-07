"""Render the two additions to the immutable PR #3 gateway."""
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from pathlib import Path

BASE = 'b0f8b30d0b7cbf2f8c17ce35b86740ea26dce81ea26c3f474f81c6d5523e2ef0'

def render(original, start, until):
    if (sha256(original).hexdigest() != BASE or start % 3600 or until % 3600 or
            not 3600 <= until-start <= 14400):
        raise ValueError('unexpected gateway or trial window')
    windows=[]
    for hour in range(start,until,3600):
        for offset in (0,8):
            t=datetime.fromtimestamp(hour,timezone(timedelta(hours=offset)))
            suffix=t.strftime('%z')
            windows.append('        "~^'+t.strftime('%Y-%m-%dT%H')+':[0-9:]+[+]'+suffix[1:3]+':'+suffix[3:]+'$" 1;')
    maps='    map $time_iso8601 $h_cli_window {\n        default 0;\n'+'\n'.join(windows)+'\n    }\n'
    maps+='    map $request_uri $h_cli_asset {\n        default 0;\n'
    for name in ('','auth_token.js','config.js','themes.js','js/gotty.js','css/xterm.css'):
        maps+='        "/cli-login/'+name+'" 1;\n'
    maps+='    }\n'
    text=original.decode()
    http='    map $h_access $h_assertion'
    site='        location = /verify-seat {'
    assert text.count(http)==text.count(site)==1
    return text.replace(http,maps+http).replace(site,Path(__file__).with_name('trial.nginx').read_text()+site).encode()
