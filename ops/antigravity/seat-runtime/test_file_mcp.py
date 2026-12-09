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
