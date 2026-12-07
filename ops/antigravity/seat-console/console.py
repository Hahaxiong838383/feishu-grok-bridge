from datetime import datetime,timezone,timedelta
from html import escape
from http.server import BaseHTTPRequestHandler
import base64
import json
import subprocess
import tempfile
import os
from pathlib import Path
import socket
from socketserver import BaseServer,ThreadingMixIn
import sys
from urllib.parse import parse_qs

sys.path.insert(0,str(Path(__file__).resolve().parent))
from native_settings import DEFAULT,FIELDS,read,save
import approval_scopes as scopes
from reviews import decide as decide_tool, panel as review_panel

ORIGIN='https://agy-seat-01.kidshub.cn:8443'
SEAT='rayman.chen'
SETTINGS=Path('/seat/config')
QUERY='/seat/query/read.sock'
CST=timezone(timedelta(hours=8))
OPENSSL='/usr/bin/openssl'
RELAY="if(window.parent!==window){const e=document.getElementById('h-readback');if(e)window.parent.postMessage({type:'h-agy-readback',body:e.dataset.body,signature:e.dataset.signature},'https://ai.kidshub.cn')}"
def encode(raw):
    return base64.urlsafe_b64encode(raw).decode('ascii').rstrip('=')

def evidence(op,data):
    payload=json.dumps({'aud':'h-seat-catalog-v1','seat':SEAT,'op':op,'at':data['at']*1000,'result':data['result']},ensure_ascii=False,separators=(',',':')).encode()
    if len(payload)>30000:raise ValueError('回读过大')
    key=Path(os.environ['CREDENTIALS_DIRECTORY'])/'catalog-signing-key'
    with tempfile.NamedTemporaryFile() as source:
        source.write(payload);source.flush()
        signed=subprocess.run([OPENSSL,'pkeyutl','-sign','-rawin','-inkey',str(key),'-in',source.name],
                              capture_output=True,timeout=4)
    if signed.returncode or len(signed.stdout)!=64:raise ValueError('回读签名不可用')
    return '<i hidden id="h-readback" data-body="'+encode(payload)+'" data-signature="'+encode(signed.stdout)+'"></i><script>'+RELAY+'</script>'

CSS='''*{box-sizing:border-box}body{font:16px/1.55 system-ui,sans-serif;color:#20252a;background:#fafaf9;margin:0}main{max-width:60rem;margin:auto;padding:clamp(16px,4vw,40px)}h1{font-size:1.6rem;margin:0}h2{font-size:1.1rem;margin:0 0 .5rem}section{background:white;border:1px solid #ddd;border-radius:12px;margin:1rem 0;padding:1rem}label{display:grid;gap:.3rem}select,button{font:inherit;border-radius:7px;padding:.45rem .7rem;border:1px solid #c9c9c9}button{color:white;background:#1d252b;cursor:pointer}.row,form{display:flex;align-items:end;gap:.6rem;flex-wrap:wrap}form{margin:.6rem 0}p{margin:.45rem 0}small{color:#575e65}ul{padding-left:1.4rem}code{font-size:.83rem;overflow-wrap:anywhere}progress{accent-color:#325eee}a{color:#194ca9}.scopes{display:grid;gap:.6rem}.scopes label{display:block}'''
def options(values,current):
    result=[]
    for value,text in values.items():
        selected=' selected' if current==value else ''
        result.append('<option value="'+escape(value,quote=True)+'"'+selected+'>'+escape(text)+'</option>')
    return ''.join(result)

def fixed_query(op):
    if op not in ('models','usage'):raise ValueError('未知查询')
    with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as conn:
        conn.settimeout(47)
        conn.connect(QUERY)
        conn.sendall((op+'\n').encode())
        conn.shutdown(socket.SHUT_WR)
        with conn.makefile('rb') as stream:
            line=stream.readline(64001)
    if len(line)>64000:raise ValueError('返回数据过大')
    data=json.loads(line)
    if data.get('ok') is not True:raise ValueError('官方 CLI 查询未完成，请稍后再试')
    return data

def results(op,data):
    checked=datetime.fromtimestamp(data['at'],CST).strftime('%m-%d %H:%M:%S')
    head='<p><small>官方 CLI 回读 · '+checked+' 北京时间</small></p>'
    if op=='models':
        return head+'<ul>'+''.join('<li>'+escape(x['label'])+' <code>'+escape(x['id'])+'</code></li>' for x in data['result'])+'</ul>'
    groups=[]
    for g in data['result']:
        rows=[]
        for b in g['buckets']:
            pct=round(b['remaining']*100,1)
            rows.append('<li>'+escape(b['label'])+' · '+str(pct)+'% <progress max="100" value="'+str(pct)+'"></progress></li>')
        groups.append('<b>'+escape(g['label'])+'</b><ul>'+''.join(rows)+'</ul>')
    return head+''.join(groups)

def scope_panel(draft=False):
    if not scopes.DIRECTORY.is_dir():
        return ''
    close_form = ('<form method="post" action="/cli-console/action"><button name="op" value="scope_off">'
                  '一键关闭自动批准</button></form>')
    try:
        version, active = scopes.read_policy(scopes.DIRECTORY)
    except (ValueError, OSError):
        return '<section><h2>自动批准</h2><p>授权记录无法读取，请关闭后重新选择。</p>'+close_form+'</section>'
    checked = set(scopes.SCOPES) if draft else active
    rows = ''.join('<label><input type="checkbox" name="s_'+key+'" value="1"'
                   +(' checked' if key in checked else '')+'> <code>'+tool+'</code> · '+label+'</label>'
                   for key,(tool,label) in scopes.SCOPES.items())
    status = '已开启（'+str(len(active))+' 项）' if active else '已关闭'
    return ('<section id="approval-scopes"><h2>自动批准</h2><p>当前'+status+'</p>'
            '<p><small>选择工具和范围后保存。更改从下一次工具调用生效；已经弹出的请求仍可单次处理。</small></p>'
            '<form class="scopes" method="post" action="/cli-console/action">'
            '<input type="hidden" name="version" value="'+version+'">'+rows+
            '<div class="row"><button name="op" value="scope_all">全选</button>'
            '<button name="op" value="scope_enable_all">全选并开启</button><button name="op" value="scope_save">保存并开启</button></div></form>'+close_form+'</section>')

def page(message='',op='',data=None,scope_draft=False):
    block=''
    try:
        cfg,rev=read(SETTINGS)
        for key,(text,choices) in FIELDS.items():
            val=cfg.get(key,DEFAULT)
            if isinstance(val,bool):val=str(val).lower()
            values={DEFAULT:'跟随 CLI 默认',**choices}
            # A future official value stays intact until its field is explicitly changed.
            extra='<option selected disabled>当前为其他官方选项</option>' if not isinstance(val,str) or val not in values else ''
            block+=('<form method="post" action="/cli-console/action"><input type="hidden" name="op" value="settings">'
                '<input type="hidden" name="version" value="'+rev+'"><input type="hidden" name="key" value="'+key+'"><label>'+text+
                '<select name="value">'+extra+options(values,val)+'</select></label><button>保存'+text+'</button></form>')
    except (OSError,ValueError):
        block='<p>当前设置无法读取。</p>'
    content=results(op,data)+evidence(op,data) if data else ''
    return ('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        '<title>Antigravity 席位控制台</title><style>'+CSS+'</style><main><h1>Antigravity 席位控制台</h1>'
        '<p><small>Rayman · dev198 个人席位</small></p>'+('<p role="status">'+escape(message)+'</p>' if message else '')+
        scope_panel(scope_draft)+review_panel()+'<section><h2>模型与额度</h2><form method="post" action="/cli-console/action"><button name="op" value="models">查询可用模型</button>'
        '<button name="op" value="usage">查询当前额度 /usage</button></form>'+content+'</section>'
        '<section><h2>CLI 显示设置 <code>/config</code></h2><small>保存在本人 CLI 配置中。可在任意一项选择「跟随 CLI 默认」恢复。</small>'+block+'</section>'
        '<section><h2>命令帮助 <code>/help</code></h2><a href="https://antigravity.google/docs/cli/reference/" target="_blank" rel="noopener noreferrer">Google 官方斜杠命令与参数</a></section></main></html>').encode()

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def reply(self,status,body=b''):
        self.send_response(status)
        self.send_header('Content-Type','text/html; charset=utf-8')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def admitted(self):
        return self.headers.get('X-H-Console-Seat')==SEAT
    def do_GET(self):
        if not self.admitted():return self.reply(403)
        if self.path!='/cli-console/':return self.reply(404)
        self.reply(200,page())
    def do_POST(self):
        if not self.admitted() or self.headers.get('Origin')!=ORIGIN:return self.reply(403)
        if self.path!='/cli-console/action':return self.reply(404)
        if self.headers.get_content_type()!='application/x-www-form-urlencoded':return self.reply(415)
        length=self.headers.get('Content-Length','')
        if not length.isdecimal() or not 0<int(length)<=1024:return self.reply(400)
        try:
            body=parse_qs(self.rfile.read(int(length)).decode('ascii'),strict_parsing=True,max_num_fields=max(4, 3+len(scopes.SCOPES)))
            if any(len(v)!=1 for v in body.values()):return self.reply(400)
            op=body.get('op',[''])[0]
            if op=='scope_off' and set(body)=={'op'}:
                scopes.save_policy(scopes.DIRECTORY,set(),None,disable=True)
                return self.reply(200,page('自动批准已关闭。'))
            if op in ('scope_save','scope_all','scope_enable_all'):
                if not scopes.DIRECTORY.is_dir():return self.reply(404)
                selected={k[2:] for k in body if k.startswith('s_')}
                if (set(body)!={'op','version'}|{'s_'+k for k in selected} or not selected<=scopes.SCOPES.keys()
                        or any(body['s_'+k]!=['1'] for k in selected)):return self.reply(400)
                if op=='scope_all':
                    return self.reply(200,page('已勾选全部范围，保存后生效。',scope_draft=True))
                scopes.save_policy(scopes.DIRECTORY,set(scopes.SCOPES) if op=='scope_enable_all' else selected,body['version'][0])
                return self.reply(200,page('已保存自动批准范围。'))
            if set(body)=={'op'} and op in ('usage','models'):
                return self.reply(200,page(op=op,data=fixed_query(op)))
            if op=='review' and set(body)=={'op','id','digest','choice'}:
                if not decide_tool(body['id'][0],body['digest'][0],body['choice'][0]):return self.reply(409,page('请求已过期或已处理。'))
                return self.reply(200,page('已记录本次工具决定。'))
            if op=='settings' and set(body)=={'op','version','key','value'}:
                save(SETTINGS,body['key'][0],body['value'][0],body['version'][0])
                self.send_response(303)
                self.send_header('Location','/cli-console/')
                self.send_header('Cache-Control','no-store')
                self.send_header('Content-Length','0')
                self.end_headers()
                return
            self.reply(400)
        except (OSError,ValueError,KeyError,TypeError):
            self.reply(409,page('操作未完成，请刷新页面核对或重试。'))

class Server(ThreadingMixIn,BaseServer):
    daemon_threads=True
    def __init__(self,listener):
        self.socket=listener
        super().__init__(listener.getsockname(),Handler)
    def fileno(self):return self.socket.fileno()
    def get_request(self):
        conn,addr=self.socket.accept()
        conn.settimeout(55)
        return conn,addr
    def close_request(self,request):request.close()

if __name__=='__main__':
    if os.environ.get('LISTEN_PID')!=str(os.getpid()) or os.environ.get('LISTEN_FDS')!='1':sys.exit(2)
    Server(socket.socket(fileno=3)).serve_forever()
