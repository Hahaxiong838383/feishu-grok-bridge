import io,json,os,stat,subprocess,sys,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parent))
import cli_read, console, native_settings as settings

class ConsoleTest(unittest.TestCase):
    def test_form_navigation_preserves_origin_for_the_authenticated_post(self):
        directory = Path(__file__).resolve().parent
        headers = (directory/'cli-console-headers.inc').read_text()
        self.assertRegex(headers, r'(?m)^\s*add_header Referrer-Policy same-origin always;$')
        action = (directory/'edge.nginx').read_text().split('location = /cli-console/action {')[1]
        self.assertIn('auth_request /_check;', action)
        self.assertIn('if ($http_origin != "' + console.ORIGIN + '") { return 403; }', action)

    def test_settings_merge_version_and_reset(self):
        with tempfile.TemporaryDirectory() as tmp:
            d=Path(tmp)
            (d/'settings.json').write_text('{"unrelated":{"keep":true},"model":"existing"}')
            before,version=settings.read(d)
            settings.save(d,'verbosity','low',version)
            after,v2=settings.read(d)
            self.assertEqual(after,{**before,'verbosity':'low'})
            self.assertEqual(stat.S_IMODE((d/'settings.json').stat().st_mode),0o600)
            with self.assertRaises(ValueError):settings.save(d,'verbosity','high',version)
            with self.assertRaises(ValueError):settings.save(d,'model','test',v2)
            with self.assertRaises(ValueError):settings.save(d,'permissions','allow',v2)
            settings.save(d,'verbosity',settings.DEFAULT,v2)
            self.assertEqual(settings.read(d)[0],before)
    def test_symbolic_link_is_never_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            d=Path(tmp)
            (d/'other').write_text('{}')
            (d/'settings.json').symlink_to(d/'other')
            with self.assertRaises(OSError):settings.read(d)
    def test_native_output_is_filtered(self):
        self.assertEqual(cli_read.models('abc-1\tABC (Low)\n'),[{'id':'abc-1','label':'ABC (Low)'}])
        with self.assertRaises(ValueError):cli_read.models('bad/1\tTest')
        with self.assertRaises(ValueError):cli_read.models('abc\tA\nabc\tB')
        doc={'status':'SUCCESS','command':{'name':'usage','data':{'groups':[{'name':'Gemini Models','buckets':[
            {'name':'Weekly Limit Remaining','remaining_fraction':0.9,'extra':'private'}]}]}},'extra':'private'}
        self.assertNotIn('private',str(cli_read.quotas(json.dumps(doc))))
        doc['status']='ERROR'
        with self.assertRaises(ValueError):cli_read.quotas(json.dumps(doc))
    def test_unknown_query_never_launches(self):
        stdin=type('Input',(),{'buffer':io.BytesIO(b'settings\n')})()
        with patch('sys.stdin',stdin),patch.object(subprocess,'run') as run:
            self.assertEqual(cli_read.main(),{'ok':False})
            run.assert_not_called()

if __name__=='__main__':unittest.main()
