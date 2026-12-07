from html import escape
import json
import os
from pathlib import Path
import re
import secrets
import time

ROOT=Path('/seat/reviews')
ID=re.compile(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}')
def pending(root, rid):
    if not ID.fullmatch(rid):return None
    try:
        with (root/'requests'/(rid+'.json')).open('rb') as f:raw=f.read(30001)
        if len(raw)>30000:return None
        doc=json.loads(raw)
        if (doc['id']!=rid or doc['seat']!='rayman.chen' or not re.fullmatch('[a-f0-9]{64}',doc['sha'])
                or not time.time()*1000<doc['expires']<=time.time()*1000+241000
                or (root/'decisions'/(rid+'.json')).exists()):return None
        return doc
    except (ValueError,TypeError,OSError,KeyError):return None

def panel(root=ROOT):
    if not (root/'requests').is_dir():return ''
    cards=[]
    for file in sorted((root/'requests').glob('*.json'))[:30]:
        r=pending(root,file.stem)
        if r:
            content=escape(json.dumps(r['args'],ensure_ascii=False,indent=2))
            cards.append('<article><h3>'+escape(r['title'])+'</h3><pre style="white-space:pre-wrap;overflow-wrap:anywhere">'+content+'</pre>'
                '<form method="post" action="/cli-console/action"><input type="hidden" name="op" value="review"><input type="hidden" name="id" value="'+r['id']+'">'
                '<input type="hidden" name="digest" value="'+r['sha']+'"><button name="choice" value="deny">拒绝</button><button name="choice" value="allow">单次允许</button></form></article>')
    return '<section id="reviews"><h2>工具审批</h2>'+(''.join(cards) or '<p>当前没有待确认的操作。</p>')+'</section>'

def decide(rid,digest,choice,root=ROOT):
    request=pending(root,rid)
    if not request or digest!=request['sha'] or choice not in ('allow','deny'):return False
    dest=root/'decisions'/(rid+'.json')
    tmp=dest.with_name('.'+secrets.token_hex(16))
    try:
        with tmp.open('x') as f:
            json.dump({'id':rid,'sha':digest,'allow':choice=='allow'},f)
        os.chmod(tmp,0o640)
        os.link(tmp,dest)
        return True
    except (OSError,ValueError):return False
    finally:tmp.unlink(missing_ok=True)
