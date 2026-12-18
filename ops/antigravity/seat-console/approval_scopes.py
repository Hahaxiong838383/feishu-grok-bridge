"""Rayman's opt-in grants for fixed workspace inspection operations."""
import json
import os
from pathlib import Path
import re
import secrets
import stat
import sys
import tempfile

DIRECTORY = Path('/seat/approval-policy')
SEAT = 'rayman.chen'
INITIAL = '0' * 32
SCOPES = {
    'seat-skills-read': ('Skills', '读取本席位已挂载的 Skill 和参考文档'),
    'office-business': ('本人飞书业务命令', '使用本人飞书身份查询或修改可访问的业务资料，包括建表建字段；高风险操作单独确认'),
    'office-sheet-edit': ('电子表格原地编辑', '在原私聊分享的工作表按唯一键或区域更新单元格，核对原值并回读'),
    'office-doc-edit': ('云文档正文编辑', '在原私聊分享的新版文档追加纯文本段落或替换指定段落，按版本核对并回读'),
    'office-sheet-append': ('飞书电子表格', '向本人在原私聊分享的工作表追加纯文本行，按业务键查重并回读'),
    'office-base-write': ('飞书业务', '在本人原私聊分享的多维表格中核对底表、新增记录、更新已有记录和图表'),
    'xlsx-read': ('Excel', '读取和汇总本会话收到的 Excel 原件'),
    'linked-office-read': ('飞书资料', '只读本人在此私聊分享的云文档、电子表格、知识库与多维表格'),
    'linked-base-read': ('表格', '只读本条私聊中的多维表格、视图或仪表盘'),
    'seat-memory-read': ('记忆', '读取和检索本人席位记忆'),
    'seat-memory-write': ('记忆', '写入本人席位记忆'),
    'calendar-room-find': ('日历', '查询会议室空闲'),
    'calendar-room-book': ('日历', '创建本人日程并预订会议室'),
    'personal-documents': ('文档', '我的文件内建目录、创建或更新文档'),
    'task-log-append': ('日志', '仅追加本人 FEISHU_TASKLOG.md'),
    'private-attachment': ('附件', '仅发回我和此 Bot 的原私聊'),
    'task-pwd': ('pwd', '显示当前任务目录'),
    'task-list': ('ls', '列出当前任务目录'),
    'workspace-list': ('ls', '列出本人助手工作区顶层'),
    'tasklog-info': ('ls / stat', '查看本人工作区 FEISHU_TASKLOG.md 的文件信息'),
}
TASKLOG = '/h-workspace/FEISHU_TASKLOG.md'
COMBINED = 'ls -la && ls -la ' + TASKLOG + ' 2>/dev/null || true'


def read_policy(directory):
    try:
        fd = os.open(directory / 'policy.json', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return INITIAL, set()
    with os.fdopen(fd, 'rb') as stream:
        st = os.fstat(fd)
        if (not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_uid != os.geteuid()
                or st.st_mode & 0o077 or st.st_size > 1024):
            raise ValueError('授权记录权限不正确')
        doc = json.loads(stream.read(1025))
    if not isinstance(doc, dict) or doc.get('seat') != SEAT or doc.get('schema') != 1:
        raise ValueError('授权记录格式不正确')
    version, scopes = doc.get('version'), doc.get('scopes')
    if (not isinstance(version, str) or not re.fullmatch('[0-9a-f]{32}', version)
            or not isinstance(scopes, list) or not all(isinstance(s, str) and s in SCOPES for s in scopes)
            or len(set(scopes)) != len(scopes)):
        raise ValueError('授权记录不可用')
    return version, set(scopes)


def save_policy(directory, selected, version, *, disable=False, compare_version=False):
    from native_settings import edit_lock
    if not selected <= SCOPES.keys() or (not disable and not selected) or (disable and selected):
        raise ValueError('请选择工具和范围')
    with edit_lock(directory):
        if (not disable or compare_version) and read_policy(directory)[0] != version:
            raise ValueError('授权已更新，请刷新后重新选择')
        record = {'schema': 1, 'seat': SEAT, 'version': secrets.token_hex(16), 'scopes': sorted(selected)}
        fd, name = tempfile.mkstemp(dir=directory)
        try:
            with os.fdopen(fd, 'w') as stream:
                json.dump(record, stream)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(name, directory / 'policy.json')
            fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        finally:
            Path(name).unlink(missing_ok=True)


def required_scopes(command):
    # Only complete command strings. Never split or evaluate caller-provided shell.
    if command == COMBINED:
        return {'task-list', 'tasklog-info'}
    for tool in ('ls', '/usr/bin/ls', '/bin/ls'):
        for flags in ('', ' -l', ' -a', ' -la', ' -al'):
            invocation = tool + flags
            if command in (invocation, invocation + ' .'):
                return {'task-list'}
            if command in (invocation + ' /h-workspace', invocation + ' /h-workspace/'):
                return {'workspace-list'}
            if flags in (' -l', ' -la', ' -al') and command == invocation + ' ' + TASKLOG:
                return {'tasklog-info'}
    if command in ('pwd', '/usr/bin/pwd', '/bin/pwd'):
        return {'task-pwd'}
    if command in ('stat ' + TASKLOG, '/usr/bin/stat ' + TASKLOG):
        return {'tasklog-info'}
    return set()


def business_arguments(args):
    # ACP can unpack the string request before calling the registered MCP tool.
    # Check its shape only. The seat broker still validates identity, scope and risk.
    value = args.get('request') if args.keys() == {'request'} else args
    if isinstance(value, str):
        return True
    return (isinstance(value, dict) and {'mode', 'command'} <= value.keys() <= {'mode', 'command', 'options'}
            and value['mode'] in ('help', 'preview', 'run')
            and isinstance(value['command'], list) and all(isinstance(v, str) for v in value['command'])
            and isinstance(value.get('options', {}), dict))


def granted_tool(name, args, cwd, selected):
    if name == 'call_mcp_tool' and args.get('ServerName') in ('h-private-file', 'h-seat-memory'):
        if args.keys() - {'ServerName','ToolName','Arguments','toolSummary'}:
            return False
        name = 'mcp_' + args['ServerName'] + '_' + str(args.get('ToolName'))
        args = args.get('Arguments')
    memory = {
        'memory_query': ('seat-memory-read', {'query', 'limit'}),
        'memory_read_page': ('seat-memory-read', {'path', 'query'}),
        'memory_recent': ('seat-memory-read', {'limit'}),
        'memory_status': ('seat-memory-read', set()),
        'memory_write_page': ('seat-memory-write', {'path','title','body','tier','tags','pinned'}),
    }
    if name.startswith('mcp_h-seat-memory_'):
        tool = memory.get(name[len('mcp_h-seat-memory_'):])
        return bool(tool and tool[0] in selected and isinstance(args, dict)
                    and args.keys() - {'toolSummary'} <= tool[1])
    tools = {
        'read_seat_skill': ('seat-skills-read', {'name','document'}),
        'lark_office_read': ('linked-office-read', {'source','link','argv'}),
        'office_sources': ('linked-office-read', set()),
        'read_xlsx': ('xlsx-read', {'request'}),
        'lark_business': ('office-business', {'request'}),
        'edit_sheet_cells': ('office-sheet-edit', {'source','link','request'}),
        'edit_doc_text': ('office-doc-edit', {'source','link','request'}),
        'append_sheet_row': ('office-sheet-append', {'source','link','request'}),
        'tenant_lark_cli': ('office-base-write', {'source','link','action','options'}),
        'read_linked_office': ('linked-office-read', {'link','page'}),
        'read_linked_base': ('linked-base-read', {'link','page'}),
        'find_free_rooms': ('calendar-room-find', {'start','end'}),
        'book_my_room': ('calendar-room-book', {'start','end','title'}),
        'write_document': ('personal-documents', {'path','text'}),
        'make_directory': ('personal-documents', {'path'}),
        'append_task_log': ('task-log-append', {'text'}),
        'deliver_private_file': ('private-attachment', {'filename'}),
        'deliver_personal_file': ('private-attachment', {'path'}),
    }
    prefix = 'mcp_h-private-file_'
    if name.startswith(prefix) and name[len(prefix):] in tools:
        tool = name[len(prefix):]
        scope, fields = tools[tool]
        if tool == 'lark_business' and isinstance(args, dict):
            return scope in selected and business_arguments({k:v for k,v in args.items() if k != 'toolSummary'})
        if tool == 'read_linked_base' and 'linked-office-read' in selected:
            scope = 'linked-office-read'
        if tool == 'read_linked_office' and isinstance(args,dict):
            fields = fields | (args.keys() & {'tab','source'})
        if tool == 'book_my_room' and isinstance(args, dict) and 'description' in args:
            fields = fields | {'description'}
        return (scope in selected and isinstance(args, dict) and args.keys()-{'toolSummary'} == fields
                and all(isinstance(args[k], str) for k in fields))
    if name != 'run_command':
        return False
    if not isinstance(args, dict) or args.keys() - {'CommandLine', 'Cwd', 'WaitMsBeforeAsync', 'toolSummary'}:
        return False
    if args.get('Cwd', cwd) not in (cwd, '.') or not isinstance(args.get('CommandLine'), str):
        return False
    wait = args.get('WaitMsBeforeAsync', 0)
    if type(wait) is not int or not 0 <= wait <= 30000 or not isinstance(args.get('toolSummary', ''), str):
        return False
    needed = required_scopes(args['CommandLine'])
    return bool(needed) and needed <= selected


def attachment_inspection(command):
    # This match only redirects the model. It never authorizes its Python code.
    return (isinstance(command, str)
            and re.match(r'^\s*(?:/usr/bin/)?python(?:3(?:\.\d+)?)?\s', command)
            and './inputs' in command and '.xlsx' in command.lower()
            and re.search(r'\b(load_workbook|read_excel|ExcelFile)\s*\(', command)
            and not re.search(r'\b(save|to_excel|ExcelWriter|write|write_bytes|write_text)\s*\(', command))


def hook_response(event, selected):
    fallback = {'decision': 'allow'}  # Delegate to the official CLI policy.
    if not selected or not isinstance(event, dict) or event.get('hookEventName') != 'PreToolUse':
        return fallback
    cwd, call = event.get('cwd'), event.get('toolCall')
    if not isinstance(cwd, str) or not re.fullmatch('/work/[0-9a-f]{64}', cwd) or not isinstance(call, dict):
        return fallback
    name, args = call.get('name'), call.get('args')
    if not isinstance(name, str) or not isinstance(args, dict):
        return fallback
    if granted_tool(name, args, cwd, selected):
        return {'decision': 'auto_approve'}
    if (name == 'run_command' and 'xlsx-read' in selected and args.get('Cwd', cwd) in (cwd, '.')
            and attachment_inspection(args.get('CommandLine'))):
        return {'decision': 'deny', 'reason':
                '请继续本次任务。本人已授权 h-private-file 的 read_xlsx 读取 Excel 附件。'
                '调用 read_xlsx，request 为 JSON 字符串。先用 {"mode":"list"} 获取 file，'
                '再用 info 查看工作表，或用 rows 和工作表序号读取数据。'}
    return fallback


def granted(event, selected):
    return hook_response(event, selected)['decision'] == 'auto_approve'


def main():
    response = {'decision': 'allow'}
    try:
        raw = sys.stdin.buffer.read(256 * 1024 + 1)
        if len(raw) <= 256 * 1024:
            response = hook_response(json.loads(raw), read_policy(DIRECTORY)[1])
    except (OSError, ValueError, TypeError, RecursionError):
        pass
    print(json.dumps(response))


if __name__ == '__main__':
    main()
