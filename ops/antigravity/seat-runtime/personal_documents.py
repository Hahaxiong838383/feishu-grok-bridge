"""File operations for the H worker. All caller paths are relative to the verified seat's documents."""
import contextlib
import fcntl
import hashlib
import json
import os
import re
import secrets
import stat
import sys
from pathlib import Path

DOCUMENTS = '我的文件'
LOG = 'FEISHU_TASKLOG.md'
DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
TEXT = {'.md', '.txt', '.csv', '.json'}
ATTACHMENT = TEXT | {'.pdf', '.png', '.jpg', '.jpeg', '.docx', '.xlsx', '.pptx'}
MAX_TEXT = 96 * 1024
MAX_FILE = 24 * 1024 * 1024


def parts(name):
    if not isinstance(name, str) or not 0 < len(name) <= 320:
        raise ValueError('文件路径无效')
    items = name.split('/')
    if len(items) > 8 or not all(re.fullmatch(r'[\w][\w ()、（）.-]{0,79}', item) and
                                 len(os.fsencode(item)) <= 220 for item in items):
        raise ValueError('只允许我的文件下的普通相对路径')
    return items


@contextlib.contextmanager
def directory(parent, names, *, create):
    fd = os.dup(parent)
    # Search-only ancestors are intentional on dev198. Pin their directory entries
    # without requiring a directory listing. Writers need a regular fd for fsync.
    flags = DIR if create else getattr(os, 'O_PATH', os.O_RDONLY) | os.O_DIRECTORY | os.O_NOFOLLOW
    try:
        for name in names:
            if create:
                try:
                    os.mkdir(name, 0o700, dir_fd=fd)
                except FileExistsError:
                    pass
            child = os.open(name, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def regular(st):
    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size > MAX_FILE:
        raise ValueError('目标必须是普通文件')


def text_bytes(text):
    if not isinstance(text, str) or '\x00' in text:
        raise ValueError('需要文本')
    data = text.encode('utf-8')
    if len(data) > MAX_TEXT:
        raise ValueError('文档内容过大')
    return data


def read_file(parent, name):
    fd = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=parent)
    with os.fdopen(fd, 'rb') as f:
        before = os.fstat(fd)
        regular(before)
        raw = f.read(MAX_FILE+1)
        if not raw or len(raw)!=before.st_size or before.st_ctime_ns!=os.fstat(fd).st_ctime_ns:
            raise ValueError('附件为空或正在变化')
        return raw


def operate(root, op, args, message=''):
    if op == 'append_task_log':
        if set(args) != {'text'} or not re.fullmatch(r'om_[a-zA-Z0-9_-]{8,100}', message):
            raise ValueError('任务上下文无效')
        data = text_bytes(args['text']).rstrip()
        if not data:
            raise ValueError('记录不能为空')
        marker = ('<!-- h-agy-entry ' + hashlib.sha256(message.encode()+b'\0'+data).hexdigest() + ' -->').encode()
        fd = os.open(LOG, os.O_RDWR | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600, dir_fd=root)
        with os.fdopen(fd, 'r+b', buffering=0) as f:
            fcntl.flock(fd, fcntl.LOCK_EX)
            st = os.fstat(fd)
            regular(st)
            if any(line.rstrip(b'\n') == marker for line in f):
                return {'appended': False, 'alreadyRecorded': True}
            entry = b'\n'+data+b'\n'+marker+b'\n'
            if st.st_size+len(entry)>MAX_FILE:
                raise ValueError('任务日志已达容量上限')
            if f.write(entry) != len(entry):
                raise OSError('日志写入不完整')
            os.fsync(fd)
        return {'appended': True}
    if op not in {'write_document','make_directory','attachment_bytes'}:
        raise ValueError('未知文件操作')
    allowed = {'path','text'} if op == 'write_document' else {'path'}
    if set(args) != allowed:
        raise ValueError('参数不匹配')
    names = parts(args['path'])
    ext = Path(names[-1]).suffix.lower()
    if op == 'write_document':
        if ext not in TEXT:
            raise ValueError('支持 txt、md、csv、json 文档')
        data = text_bytes(args['text'])
    elif op == 'attachment_bytes' and ext not in ATTACHMENT:
        raise ValueError('不支持的附件类型')
    create = op != 'attachment_bytes'
    with directory(root, [DOCUMENTS]+(names if op=='make_directory' else names[:-1]), create=create) as parent:
        if op == 'make_directory':
            return {'directory': args['path']}
        name = names[-1]
        if op == 'attachment_bytes':
            return read_file(parent,name)
        fcntl.flock(parent, fcntl.LOCK_EX)
        try:
            regular(os.stat(name, dir_fd=parent, follow_symlinks=False))
        except FileNotFoundError:
            pass
        temp='.h-write-'+secrets.token_hex(16)
        fd=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=parent)
        try:
            with os.fdopen(fd,'wb') as f:
                f.write(data);f.flush();os.fsync(fd)
            os.replace(temp,name,src_dir_fd=parent,dst_dir_fd=parent)
            os.fsync(parent)
        finally:
            try:os.unlink(temp,dir_fd=parent)
            except FileNotFoundError:pass
    return {'path': args['path'], 'bytes':len(data)}


def main():
    # Only the trusted worker supplies these arguments. Never take paths from tool input.
    uid, runtime = sys.argv[1:]
    if not re.fullmatch(r'(?:u-[A-Za-z0-9_-]+|[a-z0-9]+(?:\.[a-z0-9]+)+)',uid) or not re.fullmatch(r'rayman|[0-9a-f]{32}',runtime):
        raise ValueError('席位无效')
    raw=sys.stdin.buffer.readline(640*1024+1)
    if len(raw)>640*1024:raise ValueError('请求过大')
    req=json.loads(raw)
    fd=os.open('/',DIR)
    try:
        if req['op']=='artifact_bytes':
            key=req['workKey'];name=req['args']['filename']
            if not re.fullmatch(r'[0-9a-f]{64}',key) or not re.fullmatch(r'[\w][\w ().-]{0,100}\.(?:txt|md|csv|json|pdf|png|jpe?g|docx|xlsx|pptx)',name,re.I):
                raise ValueError('任务附件无效')
            with directory(fd,['var','lib','h-agy-'+runtime+'-runtime','work',key,'artifacts'],create=False) as parent:
                result=read_file(parent,name)
        else:
            with directory(fd,['srv','h-platform','users',uid,'workspace'],create=False) as root:
                result=operate(root,req['op'],req['args'],req.get('message',''))
    finally:os.close(fd)
    if isinstance(result,bytes):sys.stdout.buffer.write(result)
    else:print(json.dumps(result,ensure_ascii=False))


if __name__=='__main__':
    try:main()
    except (OSError,ValueError,TypeError,KeyError):sys.exit(1)
