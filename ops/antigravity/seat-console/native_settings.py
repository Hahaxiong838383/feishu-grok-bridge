"""Sparse, single-field writes to the official CLI settings file."""
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import stat
import tempfile

FIELDS = {
    'verbosity':('回复详略',{'low':'简洁','medium':'标准','high':'详细'}),
    'colorScheme':('终端配色',{'terminal':'随终端','light':'浅色','dark':'深色','tokyo night':'Tokyo Night'}),
    'editorMode':('输入方式',{'default':'标准','vim':'Vim'}),
    'showTips':('使用提示',{'true':'开启','false':'关闭'}),
}
DEFAULT = '__default__'

def read(directory):
    target = directory/'settings.json'
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError('设置目录不可用')
    try:
        fd = os.open(target,os.O_RDONLY|os.O_NONBLOCK|os.O_NOFOLLOW)
    except FileNotFoundError:
        return {},hashlib.sha256(b'').hexdigest()
    with os.fdopen(fd,'rb') as stream:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_uid != os.getuid() or st.st_size>262144:
            raise ValueError('设置文件不可用')
        raw = stream.read(262145)
    data = json.loads(raw)
    if not isinstance(data,dict) or len(raw)>262144:
        raise ValueError('设置格式不受支持')
    return data,hashlib.sha256(raw).hexdigest()

@contextmanager
def edit_lock(directory):
    fd=os.open(directory/'.h-console-settings.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600)
    try:
        st=os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or st.st_uid!=os.getuid():
            raise ValueError('设置锁不可用')
        fcntl.flock(fd,fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)

def save(directory,key,value,version):
    if key not in FIELDS or (value != DEFAULT and value not in FIELDS[key][1]):
        raise ValueError('设置项或选项无效')
    with edit_lock(directory):
        data,current = read(directory)
        if current != version:
            raise ValueError('设置已更新，请刷新后再保存')
        if value == DEFAULT:
            data.pop(key,None)
        else:
            data[key]=(value=='true') if key=='showTips' else value
        fd,tmp=tempfile.mkstemp(prefix='.h-console-',dir=directory)
        try:
            with os.fdopen(fd,'w',encoding='utf-8') as out:
                json.dump(data,out,ensure_ascii=False,indent=2)
                out.write('\n')
                out.flush()
                os.fsync(out.fileno())
            if read(directory)[1] != current:
                raise ValueError('设置已更新，请刷新后再保存')
            os.replace(tmp,directory/'settings.json')
            dfd=os.open(directory,os.O_RDONLY|os.O_DIRECTORY)
            try:os.fsync(dfd)
            finally:os.close(dfd)
        finally:
            Path(tmp).unlink(missing_ok=True)
