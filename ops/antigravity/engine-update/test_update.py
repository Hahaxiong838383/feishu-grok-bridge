import hashlib
import importlib.util
import io
import json
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('update', Path(__file__).with_name('update.py'))
u = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)


def artifact(name='antigravity'):
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream,mode='w:gz') as out:
        file = tarfile.TarInfo(name)
        file.size=4
        out.addfile(file,io.BytesIO(b'\x7fELF'))
    data=stream.getvalue()
    item = dict(version='1.5.31',url=u.OFFICIAL+'1.5.31-123/linux-x64/cli_linux_x64.tar.gz',
                sha512=hashlib.sha512(data).hexdigest())
    return item,data


class TestUpdate(unittest.TestCase):
    def test_official_package(self):
        item,data=artifact()
        self.assertEqual(u.unpack(u.manifest(json.dumps(item)),data),b'\x7fELF')
        for invalid in ('https://example.org/a',item['url']+'?redirect=1',item['url'].replace('31','32')):
            with self.assertRaises(ValueError):
                u.manifest(json.dumps(dict(item,url=invalid)))
        with self.assertRaises(ValueError):
            u.unpack(item,data+b'bad')
        with self.assertRaises(ValueError):
            u.unpack(*artifact('../agy'))

    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)
        item,self.data=artifact()
        self.item=item
        self.selector={'cliSha256':u.SHA(b'old')}
        self.initial={'agy':b'old','SHA256SUMS':u.SHA(b'old').encode()+b'  agy\n',
                      'selector':json.dumps(self.selector).encode()}
        for name,data in self.initial.items():
            (self.root/name).write_bytes(data)
        def installed(path=None):
            return '1.5.22' if (path or u.LIVE).read_bytes()==b'old' else '1.5.31'
        mocks=patch.multiple(u,STATE=self.root,LIVE=self.root/'agy',SUMS=self.root/'SHA256SUMS',
            SELECTOR=self.root/'selector',CANDIDATE=self.root/'candidate',installed=installed,
            get=lambda url,limit:json.dumps(item).encode() if url==u.MANIFEST else self.data,
            idle=lambda:True,qualify=lambda selector,digest,obs:json.dumps({'cliSha256':digest}).encode())
        mocks.start()
        self.addCleanup(mocks.stop)

    def test_no_automatic_install(self):
        with patch.object(u,'report',return_value=None),patch.object(u,'install') as installer:
            u.tick()
            installer.assert_not_called()

    def test_manual_install_and_replay(self):
        req={'id':'a'*36,'version':'1.5.31'}
        with patch.object(u,'report',return_value=req) as report,patch.object(u,'probe',return_value={}),patch.object(u.time,'sleep'):
            u.tick()
            self.assertEqual(report.call_args.args[2],'success')
            self.assertEqual(json.loads(u.SELECTOR.read_bytes())['cliSha256'],u.SHA(u.LIVE.read_bytes()))
            with patch.object(u,'install') as installer:
                u.tick()
                installer.assert_not_called()

    def test_rollback_after_probe_failure(self):
        with patch.object(u,'probe',side_effect=[{},ValueError('mismatch')]),patch.object(u.time,'sleep'):
            with self.assertRaises(ValueError):
                u.install(self.item,self.selector,'1.5.22')
        for name,data in self.initial.items():
            self.assertEqual((self.root/name).read_bytes(),data)
        with patch.object(u,'report',return_value=None):
            u.tick()
        self.assertFalse((self.root/'uncommitted').exists())

    def test_busy_and_downgrade(self):
        with patch.object(u,'probe',return_value={}),patch.object(u,'idle',return_value=False):
            with self.assertRaisesRegex(ValueError,'busy'):
                u.install(self.item,self.selector,'1.5.22')
            with self.assertRaisesRegex(ValueError,'newer'):
                u.install(self.item,self.selector,'1.5.32')
        self.assertEqual(u.LIVE.read_bytes(),b'old')


if __name__=='__main__':
    unittest.main()
