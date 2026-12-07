"""Expose a single private file-delivery operation for an H-originated Feishu turn."""
import json
import re
import socket
import sys

def invoke(path, req):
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
    if len(sys.argv)!=2 or not re.fullmatch(r'/h-file-sockets/[a-f0-9-]{36}',sys.argv[1]):
        sys.exit(2)
    while True:
        line=sys.stdin.buffer.readline(65537)
        if not line:break
        if len(line)>65536 or not line.endswith(b'\n'):sys.exit(2)
        req=json.loads(line)
        if not isinstance(req,dict) or req.get('id') is None:continue
        try:reply=invoke(sys.argv[1],req)
        except (OSError,ValueError,KeyError,TypeError):
            reply={'jsonrpc':'2.0','id':req['id'],'error':{'code':-32000,'message':'File delivery unconfirmed'}}
        print(json.dumps(reply,ensure_ascii=False),flush=True)
