"""dev198 Antigravity CLI updater. Polling never installs without a matching H request."""
import datetime
import fcntl
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
MANIFEST = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json'
OFFICIAL = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/'
LIVE = Path('/usr/lib/h-agy-personal-web/agy')
SUMS = LIVE.parent/'SHA256SUMS'
GATE = Path('/etc/h-platform/antigravity/execution')
SELECTOR = GATE/'rayman.chen.json'
STATE = Path('/var/lib/h-agy-update')
CANDIDATE = Path('/opt/h-agy-cli/check/agy')
NODE = '/home/chuan/.local/node/bin/node'
CHUAN = ['/usr/sbin/runuser','-u','chuan','--']
SOCKET = '/run/h-agy-rayman-exec/check-update.sock'
SHA = lambda data: hashlib.sha256(data).hexdigest()


def require(test, reason):
    if not test:
        raise ValueError(reason)


def run(cmd, data=None, timeout=30):
    result = subprocess.run(cmd, input=data, capture_output=True, timeout=timeout, check=True)
    return result.stdout


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def version(text):
    require(isinstance(text,str) and re.fullmatch(r'(?:0|[1-9]\d{0,6})(?:\.(?:0|[1-9]\d{0,6})){2}',text),'version')
    return tuple(map(int,text.split('.')))


def get(url, limit):
    # No redirect or untrusted mirror. Never run a downloaded installer.
    return run(['/usr/bin/curl','-q','--fail','--silent','--proto','=https','--max-time','180',
                '--max-filesize',str(limit),url], timeout=190)


def manifest(raw):
    item = json.loads(raw)
    v = item['version']
    version(v)
    path = re.escape(OFFICIAL+v)+r'-[0-9]+/linux-x64/cli_linux_x64\.tar\.gz'
    require(re.fullmatch(path,item['url']) and re.fullmatch('[a-f0-9]{128}',item['sha512']),'package metadata')
    return item


def unpack(item, data):
    require(hashlib.sha512(data).hexdigest()==item['sha512'],'archive digest')
    with tarfile.open(fileobj=io.BytesIO(data),mode='r:gz') as archive:
        entry = archive.next()
        require(entry and entry.name=='antigravity' and entry.isreg() and 0<entry.size<600*1024*1024,'archive layout')
        body = archive.extractfile(entry).read()
        require(len(body)==entry.size and body.startswith(b'\x7fELF') and not archive.next(),'archive content')
        return body


def atomic(path, content, mode=0o600, like=None):
    fd, temp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd,'wb') as f:
            if like:
                st = like.stat()
                os.fchown(fd,st.st_uid,st.st_gid)
                mode = st.st_mode & 0o777
            os.fchmod(fd,mode)
            f.write(content)
            f.flush()
            os.fsync(fd)
        os.replace(temp,path)
    finally:
        Path(temp).unlink(missing_ok=True)


def report(current, latest, status, message='', request=None, checked=None):
    payload = dict(current=current,latest=latest,checkedAt=checked or now(),status=status,message=message,requestId=request)
    result = run(CHUAN+[NODE,'--env-file=/home/chuan/feishu-grok-bridge/.env', HERE/'report.mjs'],
                 json.dumps(payload).encode(),20)
    return json.loads(result)


def installed(path=LIVE):
    output=run(['/usr/sbin/runuser','-u','nobody','--','/usr/bin/env','-i','HOME=/nonexistent',path,'--version']).decode().strip()
    version(output)
    return output


def qualify(selector, target, observation, gate=GATE):
    """Preserve the original evidence for unchanged H components. Record actual CLI checks separately."""
    def read(directory, digest):
        require(re.fullmatch('[a-f0-9]{64}',digest),'evidence reference')
        path=directory/(digest+'.json')
        raw=path.read_bytes()
        require(SHA(raw)==digest and path.stat().st_uid==0 and not path.is_symlink(),'evidence checksum')
        return json.loads(raw)

    def put(directory, value):
        raw=json.dumps(value,sort_keys=True,separators=(',',':')).encode()
        digest=SHA(raw)
        atomic(directory/(digest+'.json'),raw,like=gate/'rayman.chen.json')
        return digest

    old=selector['cliSha256']
    index=read(gate,selector['evidenceSha256'])
    require(selector['uid']=='rayman.chen' and selector['site']=='dev198' and
            index['cliSha256']==old and index['commit']==selector['commit'],'active release')
    require(set(index['checks'])=={'owner-routing','model','memory','harness','skills','permission',
            'private-file','long-task','switch-back'},'incomplete gate')
    checks={}
    for key, value in index['checks'].items():
        prior=value['receipt']
        row=read(gate/'evidence',prior)
        require(row['verified'] is True and row['check']==key and row['cliSha256']==old and
                row['commit']==index['commit'],'prior receipt')
        audit=dict(priorReceipt=prior,priorCli=old,unchangedRuntime=index['commit'],
                   method='CLI-only upgrade. Prior H checks inherited, not rerun. New ACP compatibility probe attached.',
                   compatibility=observation)
        checks[key]={'receipt':put(gate/'evidence',dict(row,cliSha256=target,observations=audit,
                                                       checkedAt=int(time.time()*1000)))}
    link=put(gate,dict(index,cliSha256=target,checks=checks))
    return json.dumps(dict(selector,cliSha256=target,evidenceSha256=link)).encode()


def probe(sock):
    proof=json.loads(run(CHUAN+['/usr/bin/python3','-IB',HERE/'check.py',sock],timeout=60))
    require(proof=={'protocol':1,'modes':['default','accept-edits','plan'],'modelAvailable':True},'mode check')
    return proof


def idle():
    states=run(['/usr/bin/systemctl','list-units','--state=active,activating','--no-legend',
                'h-agy-rayman-acp@*.service','h-agy-seat01-query@*.service','h-agy-seat01-cli-trial.service'])
    return not states.strip() and not Path('/home/chuan/feishu-grok-bridge/workspace/.state/runner-dispatch-hold.json').exists()


def restore(backup):
    for name, dst in [('agy',LIVE),('SHA256SUMS',SUMS),('selector',SELECTOR)]:
        atomic(dst,(backup/name).read_bytes(),like=dst)


def install(item, selector, current):
    require(version(item['version'])>version(current),'not a newer version')
    body=unpack(item,get(item['url'],250*1024*1024))
    digest=SHA(body)
    atomic(CANDIDATE,body,mode=0o755)
    require(installed(CANDIDATE)==item['version'],'version mismatch')
    verified=probe(SOCKET)
    verified.update(sha512=item['sha512'],version=item['version'],origin=item['url'])
    pending=qualify(selector,digest,verified)
    require(idle(),'seat busy')
    for _ in range(30):
        time.sleep(2)
        require(idle(),'seat busy')
    require(json.loads(SELECTOR.read_bytes())==selector and SHA(LIVE.read_bytes())==selector['cliSha256'],'concurrent release')
    sums=SUMS.read_bytes()
    old=selector['cliSha256'].encode()
    require(sums.count(old)==1,'binary inventory')
    backup=Path(tempfile.mkdtemp(prefix='cli-',dir=STATE))
    for name, src in [('agy',LIVE),('SHA256SUMS',SUMS),('selector',SELECTOR)]:
        shutil.copyfile(src,backup/name)
    atomic(backup/'candidate.json',json.dumps(verified).encode())
    marker=STATE/'uncommitted'
    atomic(marker,backup.name.encode())
    try:
        atomic(LIVE,body,like=LIVE)
        atomic(SUMS,sums.replace(old,digest.encode()),like=SUMS)
        atomic(SELECTOR,pending,like=SELECTOR)
        require(installed()==item['version'] and SHA(LIVE.read_bytes())==digest and SELECTOR.read_bytes()==pending,'readback')
        probe('/run/h-agy-rayman-exec/cli.sock')
    except BaseException:
        restore(backup)
        raise
    marker.unlink()


def tick():
    marker=STATE/'uncommitted'
    if marker.exists():
        backup=marker.read_text()
        require(re.fullmatch('cli-[a-z0-9_]+',backup),'backup')
        restore(STATE/backup)
        marker.unlink()
    selector=json.loads(SELECTOR.read_bytes())
    require(selector['cliSha256']==SHA(LIVE.read_bytes()),'unexpected active binary')
    current=installed()
    latest=''
    try:
        cache=STATE/'manifest.json'
        if cache.exists() and 0 <= time.time()-cache.stat().st_mtime < 240:
            item=manifest(cache.read_bytes())
        else:
            raw=get(MANIFEST,32768)
            item=manifest(raw)
            atomic(cache,raw)
        latest=item['version']
    except Exception:
        report(current,'','error','Google 版本清单暂时不可用，稍后重试')
        return
    checked=datetime.datetime.fromtimestamp(cache.stat().st_mtime,datetime.timezone.utc).isoformat()
    req=report(current,latest,'idle',checked=checked)
    if not req:
        return
    ident=req['id']
    require(isinstance(ident,str) and re.fullmatch('[0-9a-f-]{36}',ident),'request')
    if current!=req['version']:
        try:
            require(req['version']==latest,'stale request')
            reply=report(current,latest,'updating','正在校验官方包和执行模式，等待席位空闲',ident)
            require(reply==req,'request changed')
            install(item,selector,current)
        except Exception as err:
            message='席位仍在使用，请等任务结束后重试' if str(err)=='seat busy' else '更新未通过版本、完整性或运行校验，请核查后重试'
            report(installed(),latest,'error',message,ident)
            raise
    report(installed(),latest,'success','已更新并通过运行校验',ident)


if __name__=='__main__':
    with (STATE/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        tick()
