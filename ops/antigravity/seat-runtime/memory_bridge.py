"""Connect a seat's official CLI (stdio MCP) to its own H memory over a Unix socket."""
import http.client
import json
import os
from pathlib import Path
import pwd
import re
import socket
import struct
import sys

MAX_REQUEST = 128 * 1024
MAX_REPLY = 2 * 1024 * 1024
TOOLS = {
    'memory_read_page': {'path', 'query'},
    'memory_query': {'query', 'limit'},
    'memory_write_page': {'path', 'title', 'body', 'tier', 'tags', 'pinned'},
    'memory_recent': {'limit'},
    'memory_status': set(),
}
PROTOCOLS = ('2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25')


def frame(stream, limit):
    line = stream.readline(limit + 1)
    if not line or not line.endswith(b'\n') or len(line) > limit:
        raise ValueError('invalid frame')
    return json.loads(line)


def encode(doc):
    return json.dumps(doc, separators=(',', ':'), ensure_ascii=False).encode() + b'\n'


def error(rid, code):
    return {'jsonrpc': '2.0', 'id': rid, 'error': {'code': code, 'message': 'Seat memory request declined'}}


def dispatch(req, upstream, workspace, project):
    if not isinstance(req, dict) or req.get('jsonrpc') != '2.0':
        return error(None, -32600)
    rid = req.get('id')
    if rid is None or isinstance(rid, bool) or not isinstance(rid, (int, str)):
        return error(None, -32600)
    method = req.get('method')
    params = req.get('params', {})
    if not isinstance(params, dict):
        return error(rid, -32602)
    if method == 'initialize':
        req_version = params.get('protocolVersion')
        result = {'protocolVersion': req_version if req_version in PROTOCOLS else PROTOCOLS[-1],
                  'capabilities': {'tools': {}}, 'serverInfo': {'name': 'h-seat-memory', 'version': '1'}}
    elif method == 'ping':
        result = {}
    elif method == 'tools/list':
        all_tools = upstream('tools/list', {})['tools']
        visible = []
        for tool in all_tools:
            name = tool.get('name')
            if name not in TOOLS:
                continue
            schema = tool['inputSchema']
            props = {k: v for k, v in schema.get('properties', {}).items() if k in TOOLS[name]}
            visible.append({'name': name, 'description': tool.get('description', ''),
                            'inputSchema': {'type': 'object', 'properties': props,
                                            'additionalProperties': False,
                                            'required': [k for k in schema.get('required', []) if k in props]}})
        result = {'tools': visible}
    elif method == 'tools/call':
        name, args = params.get('name'), params.get('arguments', {})
        if not isinstance(name, str) or name not in TOOLS or not isinstance(args, dict) or set(args) - TOOLS[name]:
            return error(rid, -32602)
        result = upstream(method, {'name': name, 'arguments': {**args, 'workspace': workspace, 'project': project}})
    else:
        return error(rid, -32601)
    return {'jsonrpc': '2.0', 'id': rid, 'result': result}


def memory_endpoint(port, token):
    if type(port) is not int or not 0 < port < 65536 or not token or any(x.isspace() for x in token):
        raise ValueError('invalid seat memory instance')

    def call(method, params):
        conn = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
        try:
            req = {'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params}
            conn.request('POST', '/mcp', encode(req), {'Content-Type': 'application/json',
                         'Accept': 'application/json, text/event-stream', 'Authorization': 'Bearer ' + token})
            response = conn.getresponse()
            body = response.read(MAX_REPLY + 1)
            if response.status != 200 or len(body) > MAX_REPLY:
                raise ValueError('unavailable memory')
            reply = json.loads(body)
            if reply.get('id') != 1 or 'error' in reply or not isinstance(reply.get('result'), dict):
                raise ValueError('invalid upstream response')
            return reply['result']
        finally:
            conn.close()
    return call


def serve(conn, uid, upstream, workspace='default', project='main'):
    _, peer, _ = struct.unpack('3i', conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i')))
    if peer != uid:
        return
    conn.settimeout(12)
    rid = None
    try:
        with conn.makefile('rb') as src:
            request = frame(src, MAX_REQUEST)
        if isinstance(request, dict) and type(request.get('id')) in (str, int):
            rid = request['id']
        reply = dispatch(request, upstream, workspace, project)
        data = encode(reply)
        if len(data) > MAX_REPLY:
            raise ValueError('reply too large')
    except (OSError, ValueError, TypeError, KeyError, http.client.HTTPException):
        data = encode(error(rid, -32000))
    conn.sendall(data)


def forward(path):
    while True:
        raw = sys.stdin.buffer.readline(MAX_REQUEST + 1)
        if not raw:
            return
        if len(raw) > MAX_REQUEST or not raw.endswith(b'\n'):
            raise ValueError('request too large')
        doc = json.loads(raw)
        if isinstance(doc, dict) and 'id' not in doc:
            continue
        try:
            with socket.socket(socket.AF_UNIX) as conn:
                conn.settimeout(13)
                conn.connect(path)
                conn.sendall(raw)
                with conn.makefile('rb') as src:
                    reply = frame(src, MAX_REPLY)
        except (OSError, ValueError):
            reply = error(doc.get('id') if isinstance(doc,dict) else None, -32000)
        sys.stdout.buffer.write(encode(reply))
        sys.stdout.buffer.flush()


if __name__ == '__main__':
    if sys.argv[1:] == ['stdio']:
        forward('/run/h-agy/memory.sock')
    elif len(sys.argv) == 4 and sys.argv[1] == 'host':
        seat, account = sys.argv[2:]
        if not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,63}', seat):
            raise ValueError('invalid seat')
        credentials = Path(os.environ['CREDENTIALS_DIRECTORY'])
        call = memory_endpoint(json.loads((credentials/'ports').read_bytes())[seat],
                               (credentials/'token').read_text().strip())
        with socket.fromfd(0, socket.AF_UNIX, socket.SOCK_STREAM) as connection:
            serve(connection, pwd.getpwnam(account).pw_uid, call)
    else:
        sys.exit(2)
