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

TOOLS = {
    'read_seat_skill': ('读取本席位已安装的 Skill。name 为技能名；document 为 SKILL.md 或 references 下的 Markdown 文件。', ['name','document']),
    'lark_office_read': ('直接调用官方飞书 CLI 的只读办公命令。argv 是 JSON 字符串数组，如 ["docs","+fetch","--doc-format","markdown"]。H 自动绑定原资源、校验官方 dry-run 实际请求和本人授权。source 为 current 或本人分享过的原消息 ID，link 从 0 开始。', ['source','link','argv']),
    'office_sources': ('列出本人和 Bot 本私聊最近分享的飞书资料消息来源，以及可用的官方 CLI 多维表格命令。', []),
    'tenant_lark_cli': ('调用 H 租户官方 lark-cli base。source 为 current 或 office_sources 中的本人消息，link 为链接序号，action 如 +table-list、+record-upsert 或 +dashboard-block-update，options 为参数名（无 --）与值的 JSON。开启「本人飞书业务命令」后也可用 +table-create、+field-create；完整目录用 lark_business 的 help。资源和用户身份由 H 指定。+record-upsert 带 record-id 修改，不带则新增，json 为字段对象。新增前查重；订单号等稳定标识放在 options 的 create-key（同一行重试沿用）；收到待核对结果先查询。写后返回官方回读。', ['source','link','action','options']),
    'lark_business': ('本人飞书业务命令。request 是 JSON 字符串，含 mode（help/preview/run）、command（分词数组，例如 ["base","+table-create"]）、options（参数名不带 --，如 {"base-token":"已核对的token","name":"模型","fields":[{"name":"情景","type":"text"}]}）。command=[] 的 help 列业务域。字段/公式用 +field-create，批量行用 +record-batch-create；先查同名对象，写后按返回 ID 回读。原生高风险写入需本人确认。', ['request']),
    'edit_sheet_cells': ('原地编辑本人原私聊分享的电子表格。source=current 或来源消息 ID，link 为序号。request 为 JSON 字符串，含 sheet 和以下一种形状：① headers 自 A 列起首行表头、keyHeader、rows，每项 {key,expected:{列名:旧值},changes:{列名:新值}}；② ranges，每项 {range:"D2:I2",expected:[[旧值]],values:[[新值]]}。空白原值用 null，保留未选列。先取实际原值再写，允许文字、数字和布尔值；verified=true 才确认。', ['source','link','request']),
    'edit_doc_text': ('以本人身份编辑原私聊链接里的新版飞书文档。request 为 JSON 字符串：替换纯文本段落 {action:"replace",block:"从原文读取的块ID",expected:"原文",text:"新文"}；追加纯文本段落 {action:"append",expected:"当前最后一段原文",text:"新段落"}。空白尾段用空字符串。写后回读。', ['source','link','request']),
    'append_sheet_row': ('用本人飞书身份向原私聊分享的电子表格追加一行。source 为 current 或本人消息 ID，link 为链接序号。request 为 JSON，含 sheet（工作表名或 ID）、headers（从 A 列起首行表头）、keyHeader（唯一业务键所在列名）、values（同序纯文本值）。先读取表头，每次重试沿用原业务键，verified 为真才确认成功。', ['source','link','request']),
    'read_xlsx': ('读取已收到的 Excel 原件。request 为 JSON 字符串。mode=list 列出本会话附件；info 传 file 获取表名；rows 和 aggregate 接受工作表名或从 0 开始的序号 sheet，纯数字表名用 sheetName。rows 可传 offset；aggregate 可传 aggregate 对象（group、sum 是列标数组，filter 是列标到允许值数组，date/start/end 限定日期，headerRow 指定表头行）。', ['request']),
    'read_linked_office': ('用本人身份只读本条消息中的飞书资料。按链接解析文档、电子表格、知识库与多维表格，link、page 从字符串 0 开始。未指定工作表时可指定 tab。', ['link','page']),
    'read_linked_base': ('只读本条本人私聊中的飞书多维表格或仪表盘，link 与 page 均从字符串 0 开始。more 为真才继续翻页。', ['link','page']),
    'find_free_rooms': ('用本人的飞书身份查询公司会议室空闲时段。start、end 需带时区。', ['start','end']),
    'book_my_room': ('在本人主日历创建单次日程，选空闲会议室，只邀请一个会议室，回读预订结果。起止时间需带时区。', ['start','end','title']),
    'deliver_private_file': ('将本次任务 artifacts 内的文件发回本人和 Bot 的原飞书私聊。', ['filename']),
    'deliver_personal_file': ('将本人「我的文件」中的附件发回同一原私聊。path 是相对路径。', ['path']),
    'write_document': ('在本人「我的文件」内创建或完整更新 txt、md、csv、json 文档，自动建子目录。', ['path','text']),
    'make_directory': ('在本人「我的文件」内创建子目录。', ['path']),
    'append_task_log': ('向本人工作区的 FEISHU_TASKLOG.md 追加一条记录。', ['text']),
}


def read_seat_skill(name, document, roots=('/h-skills/personal','/h-skills/org','/h-skills/platform')):
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}', name):
        raise ValueError('无效的技能名')
    if document != 'SKILL.md' and not re.fullmatch(r'references/(?:[a-zA-Z0-9_-]+/){0,4}[a-zA-Z0-9_.-]+\.md', document):
        raise ValueError('仅支持技能说明与参考文档')
    directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    for root in roots:
        try:
            fd = os.open(root, directory_flags)
        except FileNotFoundError:
            continue
        try:
            try:
                child = os.open(name, directory_flags, dir_fd=fd)
            except FileNotFoundError:
                continue
            os.close(fd)
            fd = child
            parts = document.split('/')
            for component in parts[:-1]:
                child = os.open(component, directory_flags, dir_fd=fd)
                os.close(fd)
                fd = child
            with os.fdopen(os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd), 'rb') as stream:
                meta = os.fstat(stream.fileno())
                if not stat.S_ISREG(meta.st_mode) or meta.st_size > 96 * 1024:
                    raise ValueError('技能文档过大或无法读取')
                return stream.read(96 * 1024 + 1).decode('utf-8')
        finally:
            os.close(fd)
    raise ValueError('此席位未安装该技能')


def tool_list():
    tools = []
    for name, (description, required) in TOOLS.items():
        properties = {k: {'type':'string','maxLength':98304 if k in ('text','options','request') else 320} for k in required}
        if name == 'read_linked_office':
            properties['source'] = {'type':'string','description':'current 或本人私聊中的来源消息 ID'}
            properties['tab'] = {'type':'string','description':'工作表序号，首项为 0'}
        if name == 'book_my_room':
            properties['description'] = {'type':'string','maxLength':6000,'description':'日程正文，可用换行分段。'}
        tools.append({'name':name,'description':description,'inputSchema':{'type':'object',
                      'properties':properties,'required':required,'additionalProperties':False}})
    return tools


def exchange(path, payload):
    with socket.socket(socket.AF_UNIX) as conn:
        conn.settimeout(290)
        conn.connect(path)
        conn.sendall((json.dumps(payload, ensure_ascii=False)+'\n').encode())
        with conn.makefile('rb') as reader:
            return json.loads(reader.readline(128 * 1024 + 1))


def read_xlsx(path, args):
    request = json.loads(args['request'])
    if not isinstance(request, dict):
        return {'verified':False, 'message':'Excel 请求应为 JSON 对象'}

    def read(parameters):
        return exchange(path, {'op':'read_xlsx', 'args':{'request':json.dumps(parameters, ensure_ascii=False)}})

    if request.get('mode') in ('rows', 'aggregate'):
        sheet = request.get('sheet', 0)
        if 'sheetName' in request and 'sheet' in request:
            return {'verified':False, 'message':'请选择 sheet 或 sheetName 中的一项'}
        if 'sheetName' in request or (isinstance(sheet, str) and not sheet.strip().isdigit()):
            name = request.pop('sheetName', sheet)
            info = read({'mode':'info', 'file':request.get('file')})
            if info.get('verified') is not True:
                return info
            sheets = info.get('sheets', [])
            if not isinstance(name, str) or name not in sheets:
                return {'verified':False, 'message':'此附件没有指定名称的工作表，请用 info 核对表名'}
            request['sheet'] = sheets.index(name)
    return read(request)


def business_arguments(args):
    # Preserve canonical strings and normalize the two ACP object forms.
    # Never merge an outer payload with a nested request or discard extra fields.
    value = args.get('request') if args.keys() == {'request'} else args
    if isinstance(value, str):
        return args
    if not (isinstance(value, dict) and {'mode', 'command'} <= value.keys() <= {'mode', 'command', 'options'}
            and value['mode'] in ('help', 'preview', 'run')
            and isinstance(value['command'], list) and all(isinstance(v, str) for v in value['command'])
            and isinstance(value.get('options', {}), dict)):
        raise ValueError('invalid business arguments')
    return {'request':json.dumps(value, ensure_ascii=False, allow_nan=False)}


def invoke(path, directory, req):
    rid = req.get('id')
    method = req.get('method')
    if method == 'initialize':
        version = req.get('params',{}).get('protocolVersion')
        result = {'protocolVersion':version if version in ['2024-11-05','2025-03-26','2025-06-18','2025-11-25'] else '2025-06-18',
                  'capabilities':{'tools':{}},'serverInfo':{'name':'h-private-file','version':'1'}}
    elif method == 'tools/list':
        result = {'tools':tool_list()}
    elif method=='tools/call' and req.get('params',{}).get('name') in TOOLS:
        tool=req['params']['name']
        args=req['params'].get('arguments',{})
        if tool == 'lark_business' and isinstance(args, dict):
            args = business_arguments(args)
        required = set(TOOLS[tool][1])
        allowed = required | {'description'} if tool == 'book_my_room' else required
        if tool == 'read_linked_office':
            allowed = required | {'tab','source'}
        if not isinstance(args,dict) or not required <= args.keys() <= allowed or not all(isinstance(v,str) for v in args.values()):
            raise ValueError('invalid arguments')
        payload={'op':tool,'args':args}
        if tool=='deliver_private_file':
            prepare_artifact(directory,args['filename'])
            payload=args
        reply = read_xlsx(path, args) if tool == 'read_xlsx' else exchange(path, payload)
        if tool == 'read_seat_skill' and reply.get('verified') is True:
            reply = {'verified':True,'document':read_seat_skill(args['name'], args['document'])}
        conflict = tool == 'append_sheet_row' and reply.get('status') == 'conflict' and reply.get('created') is False
        conflict = conflict or (tool in ('edit_sheet_cells','edit_doc_text') and reply.get('status') == 'conflict' and reply.get('submitted') is False)
        result={'content':[{'type':'text','text':json.dumps(reply,ensure_ascii=False)}],'isError':reply.get('verified') is not True and not conflict}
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
        line=sys.stdin.buffer.readline(640*1024+1)
        if not line:break
        if len(line)>640*1024 or not line.endswith(b'\n'):sys.exit(2)
        req=json.loads(line)
        if not isinstance(req,dict) or req.get('id') is None:continue
        try:reply=invoke(sys.argv[1],sys.argv[2],req)
        except (OSError,ValueError,KeyError,TypeError):
            reply={'jsonrpc':'2.0','id':req['id'],'error':{'code':-32000,'message':'File delivery unconfirmed'}}
        print(json.dumps(reply,ensure_ascii=False),flush=True)
