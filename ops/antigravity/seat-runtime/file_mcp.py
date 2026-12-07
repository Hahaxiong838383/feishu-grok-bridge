"""Expose a single private file-delivery operation for an H-originated Feishu turn."""
import json
import os
import stat
import re
import socket
import sys

def prepare_artifact(directory, filename):
    # The seat owns newly created files. Let the named H worker ACL read only this
    # file, even when the producing tool explicitly created it with mode 0600.
    if not re.fullmatch(r'[\w][\w ().-]{0,100}\.(?:txt|md|csv|json|pdf|png|jpe?g|docx|xlsx|pptx)',filename,re.I):
        raise ValueError('invalid file')
    dfd=os.open(directory,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        fd=os.open(filename,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=dfd)
        try:
            st=os.fstat(fd)
            if not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or not 0<st.st_size<=24*1024*1024:
                raise ValueError('invalid artifact')
            if st.st_uid==os.getuid() and not st.st_mode&stat.S_IRGRP:
                os.fchmod(fd,stat.S_IMODE(st.st_mode)|stat.S_IRGRP)
        finally:os.close(fd)
    finally:os.close(dfd)

def invoke(path, directory, req):
    rid = req.get('id')
    method = req.get('method')
    if method == 'initialize':
        version = req.get('params',{}).get('protocolVersion')
        result = {'protocolVersion':version if version in ['2024-11-05','2025-03-26','2025-06-18','2025-11-25'] else '2025-06-18',
                  'capabilities':{'tools':{}},'serverInfo':{'name':'h-private-file','version':'1'}}
    elif method == 'tools/list':
        result = {'tools':[{'name':'deliver_private_file','description':'Send a file generated in this task’s artifacts folder to the bound user in this original private Feishu chat, after personal approval.',
                   'inputSchema':{'type':'object','properties':{'filename':{'type':'string','maxLength':120}},
                                  'required':['filename'],'additionalProperties':False}}]}
    elif method == 'tools/call' and req.get('params',{}).get('name')=='deliver_private_file':
        args=req['params'].get('arguments',{})
        if set(args)!={'filename'} or not isinstance(args['filename'],str) or len(args['filename'])>120:
            raise ValueError('invalid filename')
        prepare_artifact(directory,args['filename'])
        with socket.socket(socket.AF_UNIX) as conn:
            conn.settimeout(290)
            conn.connect(path)
            conn.sendall((json.dumps(args)+'\n').encode())
            with conn.makefile('rb') as reader:
                reply=json.loads(reader.readline(8193))
        result={'content':[{'type':'text','text':json.dumps(reply,ensure_ascii=False)}],'isError':reply.get('verified') is not True}
    elif method=='ping':
        result={}
    else:
        return {'jsonrpc':'2.0','id':rid,'error':{'code':-32601,'message':'Method unavailable'}}
    return {'jsonrpc':'2.0','id':rid,'result':result}

if __name__=='__main__':
    if (len(sys.argv)!=3 or not re.fullmatch(r'/h-file-sockets/[a-f0-9-]{36}',sys.argv[1]) or
            not re.fullmatch(r'/work/[a-f0-9]{64}/artifacts',sys.argv[2])):
        sys.exit(2)
    while True:
        line=sys.stdin.buffer.readline(65537)
        if not line:break
        if len(line)>65536 or not line.endswith(b'\n'):sys.exit(2)
        req=json.loads(line)
        if not isinstance(req,dict) or req.get('id') is None:continue
        try:reply=invoke(sys.argv[1],sys.argv[2],req)
        except (OSError,ValueError,KeyError,TypeError):
            reply={'jsonrpc':'2.0','id':req['id'],'error':{'code':-32000,'message':'File delivery unconfirmed'}}
        print(json.dumps(reply,ensure_ascii=False),flush=True)
