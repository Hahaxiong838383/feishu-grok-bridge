import contextlib
import http.client
import json
from pathlib import Path
import tempfile
from threading import Thread
from http.server import HTTPServer
import unittest
from unittest.mock import patch
from urllib.parse import urlencode
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
import approval_scopes as scopes
import console
import scope_card as card


class ApprovalTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base=Path(tmp.name)
        self.policy=self.base/'policy'
        self.policy.mkdir()
        self.cards=self.base/'cards'
        self.cards.mkdir()
        self.all=set(scopes.SCOPES)

    def event(self, command, **args):
        return {'hookEventName':'PreToolUse','cwd':'/work/'+'0'*64,'toolCall':{'name':'run_command',
                'args':{'CommandLine':command,**args}}}

    def test_excel_inspection_uses_the_granted_attachment_reader(self):
        event = self.event("python3 - <<'PY'\nfrom openpyxl import load_workbook\n"
                           "print(load_workbook('./inputs/example.xlsx').sheetnames)\nPY")
        decision = scopes.hook_response(event, {'xlsx-read'})
        self.assertEqual(decision['decision'], 'deny')
        self.assertIn('read_xlsx', decision['reason'])
        self.assertEqual(scopes.hook_response(event, set()), {'decision':'allow'})
        event['cwd'] = '/other'
        self.assertEqual(scopes.hook_response(event, self.all), {'decision':'allow'})
        for command in ("python3 report.py", "python3 -c \"print('xlsx')\"",
                        "python3 -c \"load_workbook('./inputs/a.xlsx').save('artifacts/b.xlsx')\""):
            self.assertEqual(scopes.hook_response(self.event(command), self.all), {'decision':'allow'})
        event = self.event('pwd')
        self.assertEqual(scopes.hook_response(event, self.all), {'decision':'auto_approve'})
        event['toolCall'] = {'name':'mcp_h-private-file_read_xlsx','args':{'request':'{"mode":"list"}'}}
        self.assertEqual(scopes.hook_response(event, self.all), {'decision':'auto_approve'})

    def test_scope_and_arguments(self):
        cases={'pwd':'task-pwd','ls -la':'task-list','/usr/bin/ls -al /h-workspace':'workspace-list',
               '/usr/bin/stat '+scopes.TASKLOG:'tasklog-info'}
        for cmd,scope in cases.items():
            self.assertTrue(scopes.granted(self.event(cmd),{scope}))
            self.assertFalse(scopes.granted(self.event(cmd),self.all-{scope}))
        self.assertFalse(scopes.granted(self.event(scopes.COMBINED),{'task-list'}))
        self.assertTrue(scopes.granted(self.event(scopes.COMBINED),{'task-list','tasklog-info'}))
        for cmd in ('ls /tmp','ls -R','pwd\necho x','stat /h-workspace/foo','ls -la . > out'):
            self.assertFalse(scopes.granted(self.event(cmd),self.all))
        for args in ({'Cwd':'/other'},{'IsDaemon':True},{'Env':{}},{'WaitMsBeforeAsync':True}):
            self.assertFalse(scopes.granted(self.event('pwd',**args),self.all))
        ev=self.event('pwd');ev['toolCall']['name']='another-tool'
        self.assertFalse(scopes.granted(ev,self.all))

    def test_lark_business_structured_call_requires_the_same_grant(self):
        e = self.event('pwd')
        wrapper = {'ServerName':'h-private-file', 'ToolName':'lark_business'}
        e['toolCall'] = {'name':'call_mcp_tool', 'args':wrapper}
        args = {'mode':'run', 'command':['wiki', '+node-list'], 'options':{'page-size':3}}
        for payload in [args, {'mode':'help','command':['sheets']}, {'request':args},
                        {'request':json.dumps(args)}]:
            wrapper['Arguments'] = payload
            self.assertTrue(scopes.granted(e, {'office-business'}))
            self.assertFalse(scopes.granted(e, self.all - {'office-business'}))
        for payload in [dict(args, actor='other'), dict(args, request='{}'),
                        dict(args, mode='other'), dict(args, options=[]), dict(args, command='wiki'),
                        {'request':dict(args, extra=1)}, {'mode':'run'}, None]:
            wrapper['Arguments'] = payload
            self.assertFalse(scopes.granted(e, self.all))
        wrapper['Arguments'] = args
        for change in [{'ServerName':'foreign'}, {'ToolName':'deliver_private_file'}, {'extra':1}]:
            e['toolCall']['args'] = dict(wrapper, **change)
            self.assertFalse(scopes.granted(e, self.all))

    def test_typed_scopes_and_revocation(self):
        for name,key,args in [
            ('lark_business','office-business',{'request':'{}'}),
            ('edit_sheet_cells','office-sheet-edit',{'source':'current','link':'0','request':'{}'}),
            ('edit_doc_text','office-doc-edit',{'source':'current','link':'0','request':'{}'}),
            ('append_sheet_row','office-sheet-append',{'source':'current','link':'0','request':'{}'}),
            ('find_free_rooms','calendar-room-find',{'start':'s','end':'e'}),
            ('book_my_room','calendar-room-book',{'start':'s','end':'e','title':'本人测试'}),
            ('book_my_room','calendar-room-book',{'start':'s','end':'e','title':'本人测试','description':'分段\n正文'}),
            ('write_document','personal-documents',{'path':'a.md','text':'好'}),
            ('make_directory','personal-documents',{'path':'reports'}),
            ('append_task_log','task-log-append',{'text':'好'}),
            ('deliver_private_file','private-attachment',{'filename':'a.md'}),
            ('deliver_personal_file','private-attachment',{'path':'周报/a.md'})]:
            event=self.event('unused')
            event['toolCall']={'name':'mcp_h-private-file_'+name,'args':args}
            self.assertTrue(scopes.granted(event,{key}))
            self.assertFalse(scopes.granted(event,self.all-{key}))
            event['toolCall']['args']={**args,'recipient':'someone'}
            self.assertFalse(scopes.granted(event,self.all))
        scopes.save_policy(self.policy,self.all,scopes.INITIAL)
        self.assertTrue(card.handle({'op':'check','scope':'task-log-append'},self.cards,self.policy)['enabled'])
        scopes.save_policy(self.policy,set(),None,disable=True)
        self.assertFalse(card.handle({'op':'check','scope':'private-attachment'},self.cards,self.policy)['enabled'])

    def test_old_card_cannot_select_new_scopes(self):
        req={'app':'cli_a','actor':'ou_a','chat':'oc_a'}
        first=card.handle(dict(req,op='issue'),self.cards,self.policy)
        saved=json.loads((self.cards/'card.json').read_text());saved.pop('catalog')
        (self.cards/'card.json').write_text(json.dumps(saved))
        with self.assertRaises(ValueError):
            card.handle(dict(req,op='click',message='om_a',nonce=first['nonce'],action='all'),self.cards,self.policy)
        self.assertEqual(scopes.read_policy(self.policy)[1],set())

    def test_http_seat_origin_select_all_save_close(self):
        with patch.object(scopes,'DIRECTORY',self.policy):
            server=HTTPServer(('127.0.0.1',0),console.Handler)
            thread=Thread(target=server.serve_forever,daemon=True);thread.start()
            def post(fields,seat='rayman.chen',origin=console.ORIGIN):
                c=http.client.HTTPConnection('127.0.0.1',server.server_port)
                c.request('POST','/cli-console/action',urlencode(fields),{'Origin':origin,'X-H-Console-Seat':seat,
                          'Content-Type':'application/x-www-form-urlencoded'})
                r=c.getresponse();body=r.read().decode();c.close();return r.status,body
            try:
                select={'op':'scope_all','version':scopes.INITIAL}
                self.assertEqual(post(select,seat='other')[0],403)
                self.assertEqual(post(select,origin='https://invalid.example')[0],403)
                status,body=post(select)
                self.assertEqual(status,200);self.assertEqual(body.count('value="1" checked'),len(self.all))
                self.assertEqual(scopes.read_policy(self.policy)[1],set())
                fields={'op':'scope_save','version':scopes.INITIAL,**{'s_'+k:'1' for k in self.all}}
                self.assertEqual(post({**fields,'s_other':'1'})[0],400)
                self.assertEqual(post(fields)[0],200);self.assertEqual(scopes.read_policy(self.policy)[1],self.all)
                self.assertEqual(post({'op':'scope_off'})[0],200);self.assertEqual(scopes.read_policy(self.policy)[1],set())
                self.assertEqual(post(fields)[0],409)
            finally:
                server.shutdown();server.server_close();thread.join()

    def test_all_registered_mcp_operations_have_selectable_grants(self):
        import importlib.util
        runtime = Path(__file__).resolve().parents[1] / 'seat-runtime'
        def tools(name):
            spec = importlib.util.spec_from_file_location(name, runtime / (name+'.py'))
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            return module.TOOLS
        for server, entries in [('h-private-file', tools('file_mcp')), ('h-seat-memory', tools('memory_bridge'))]:
            for tool, details in entries.items():
                fields = details[1] if server == 'h-private-file' else details
                args = {key:'value' for key in fields}
                e = self.event('ls')
                e['toolCall'] = {'name':'call_mcp_tool','args':{'ServerName':server,'ToolName':tool,'Arguments':args}}
                self.assertTrue(scopes.granted(e,self.all), tool)
                self.assertFalse(scopes.granted(e,set()), tool)
                args['workspace']='other'
                self.assertFalse(scopes.granted(e,self.all), tool)

    def test_one_click_bulk_is_bound_and_revocable(self):
        identity={'app':'cli_1','actor':'ou_1','chat':'oc_1'}
        def req(op, **args):
            return card.handle(dict(identity,op=op,**args),self.cards,self.policy,100)
        issued=req('issue')
        args={'message':'om_1','nonce':issued['nonce']}
        req('bind',**args)
        state=req('click',action='enable_all',**args)
        self.assertEqual(set(state['active']),self.all)
        self.assertFalse(req('click',action='off',message='om_1',nonce=state['nonce'])['active'])

    def test_card_binding_replay_expiry_and_web_revocation(self):
        identity={'app':'cli_1','actor':'ou_1','chat':'oc_1'}
        def req(op, now=100, **more):
            return card.handle(dict(identity,op=op,**more),self.cards,self.policy,now)
        first=req('issue');token=first['nonce']
        base={'message':'om_1','nonce':token}
        with self.assertRaises(ValueError):req('click',action='all',**base)
        req('bind',**base)
        for key,other in [('actor','ou_2'),('chat','oc_2'),('app','cli_2'),('message','om_2')]:
            with self.assertRaises(ValueError):req('click',action='confirm',**{**base,key:other})
        with self.assertRaises(ValueError):req('click',now=100+card.TTL,action='all',**base)
        for action in ('task-list','all','confirm','off'):
            r=req('click',action=action,**base)
            with self.assertRaises(ValueError):req('click',action=action,**base)
            base['nonce']=r['nonce']
            self.assertEqual(scopes.read_policy(self.policy)[1],self.all if action=='confirm' else set())
        scopes.save_policy(self.policy,{'task-list'},scopes.read_policy(self.policy)[0])
        with self.assertRaises(ValueError):req('click',action='confirm',**base)

if __name__=='__main__':unittest.main()
