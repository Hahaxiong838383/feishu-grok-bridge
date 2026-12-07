"""One systemd-accepted query, with only fixed official CLI subcommands."""
from datetime import datetime
import json
import math
import os
import re
import subprocess
import sys
import time

MODEL = re.compile(r'[a-z0-9][a-z0-9._-]{0,95}')
def label(value):
    if not isinstance(value,str) or not 0 < len(value) <= 100 or any(not (c.isalnum() or c in ' ()._+&/-') for c in value):
        raise ValueError('invalid label')
    return value

def models(raw):
    result = []
    seen = set()
    for line in raw.strip().splitlines():
        mid, title = line.split('\t',1)
        if not MODEL.fullmatch(mid) or mid in seen:
            raise ValueError('invalid model')
        seen.add(mid)
        result.append({'id':mid,'label':label(title)})
    if not 0 < len(result) <= 200:
        raise ValueError('invalid list')
    return result

def quotas(raw):
    doc = json.loads(raw)
    if doc.get('status') != 'SUCCESS' or doc.get('command',{}).get('name') != 'usage':
        raise ValueError('unverified quota')
    result = []
    for group in doc['command']['data']['groups']:
        buckets = []
        for bucket in group['buckets']:
            value = bucket['remaining_fraction']
            if isinstance(value,bool) or not isinstance(value,(int,float)) or not math.isfinite(value) or not 0 <= value <= 1:
                raise ValueError('invalid quota')
            reset_at = None
            reset = bucket.get('reset_time')
            if isinstance(reset,str) and reset.endswith('Z'):
                stamp = datetime.fromisoformat(reset[:-1]+'+00:00').timestamp()
                if stamp > 0:
                    reset_at = int(stamp*1000)
            buckets.append({'label':label(bucket['name']),'remaining':value,'resetAt':reset_at})
        if not 0 < len(buckets) <= 16:
            raise ValueError('invalid buckets')
        result.append({'label':label(group['name']),'buckets':buckets})
    if not 0 < len(result) <= 20:
        raise ValueError('invalid groups')
    return result

def main():
    cmd = sys.stdin.buffer.readline(16)
    choices = {b'models\n':(['models'],models), b'usage\n':(['usage','--json'],quotas)}
    if cmd not in choices:
        return {'ok':False}
    args,parse = choices[cmd]
    p = subprocess.run(['/native/bin/agy',*args], stdin=subprocess.DEVNULL, capture_output=True, timeout=38)
    if p.returncode or len(p.stdout)>128000:
        return {'ok':False}
    return {'ok':True,'at':int(time.time()),'result':parse(p.stdout.decode('utf-8'))}

if __name__=='__main__':
    try:
        response = main()
    except (OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError):
        response = {'ok':False}
    print(json.dumps(response,ensure_ascii=False),flush=True)
