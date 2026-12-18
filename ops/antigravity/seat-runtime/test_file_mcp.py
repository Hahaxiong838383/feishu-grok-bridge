import os
from pathlib import Path
import tempfile
import unittest

import io
import json
from unittest.mock import patch

from file_mcp import invoke, prepare_artifact


class ArtifactTest(unittest.TestCase):
    def test_private_file_becomes_readable_to_broker(self):
        with tempfile.TemporaryDirectory() as directory:
            f=Path(directory)/'test.txt'
            f.write_bytes(b'x')
            f.chmod(0o600)
            prepare_artifact(directory,'test.txt')
            self.assertEqual(f.stat().st_mode & 0o777,0o640)

    def test_links_and_paths_cannot_change_other_files(self):
        with tempfile.TemporaryDirectory() as directory:
            f=Path(directory)/'source.txt'
            f.write_bytes(b'x')
            f.chmod(0o600)
            (Path(directory)/'link.txt').symlink_to(f)
            os.link(f,Path(directory)/'copy.txt')
            for name in ['link.txt','copy.txt','../source.txt']:
                with self.assertRaises((OSError,ValueError)):
                    prepare_artifact(directory,name)
            self.assertEqual(f.stat().st_mode & 0o777,0o600)

    def test_lark_business_forms_preserve_the_same_execution_request(self):
        request = {'mode':'run', 'command':['wiki','+node-list'], 'options':{'page-size':3}}
        for obj in [request, {'mode':'help', 'command':['sheets']}]:
            for args in [obj, {'request':obj}, {'request':json.dumps(obj)}]:
                req = {'id':1, 'method':'tools/call', 'params':{'name':'lark_business', 'arguments':args}}
                with patch('file_mcp.exchange', return_value={'verified':True}) as exchange:
                    self.assertFalse(invoke('only.sock', '.', req)['result']['isError'])
                    exchange.assert_called_once()
                    sock, payload = exchange.call_args.args
                    self.assertEqual(sock, 'only.sock')
                    self.assertEqual(payload['op'], 'lark_business')
                    self.assertEqual(set(payload['args']), {'request'})
                    self.assertEqual(json.loads(payload['args']['request']), obj)

    def test_lark_business_rejects_mixed_and_invalid_arguments_before_exchange(self):
        args = {'mode':'help', 'command':['sheets']}
        with patch('file_mcp.exchange') as exchange:
            for bad in [dict(args, actor='other'), dict(args, request='{}'), dict(args, options=[]),
                        dict(args, command='wiki'), dict(args, mode='unknown'), {'request':dict(args, extra=1)},
                        {'mode':'run'}, None]:
                with self.assertRaises(ValueError):
                    invoke('only.sock', '.', {'id':1, 'method':'tools/call',
                           'params':{'name':'lark_business','arguments':bad}})
            exchange.assert_not_called()

    def test_sheet_conflict_is_returned_as_a_business_result(self):
        req = {'id': 5, 'method': 'tools/call', 'params': {
            'name': 'append_sheet_row', 'arguments': {'source': 'current', 'link': '0', 'request': '{}'}}}
        for reply, expected_error in [
            ({'status': 'conflict', 'created': False, 'verified': False, 'range': 'tab!A2:B2'}, False),
            ({'verified': False, 'message': '授权已撤销'}, True),
        ]:
            with patch('file_mcp.socket.socket') as peer:
                conn = peer.return_value.__enter__.return_value
                conn.makefile.return_value = io.BytesIO(json.dumps(reply).encode())
                result = invoke('test.sock', '.', req)['result']
                self.assertEqual(result['isError'], expected_error)
                self.assertEqual(json.loads(result['content'][0]['text']), reply)
