import os
import tempfile
import unittest
from pathlib import Path
import personal_documents as docs

class DocumentTest(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory();self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        self.fd=os.open(self.root,docs.DIR);self.addCleanup(os.close,self.fd)

    def test_unicode_write_update_and_attachment_bytes(self):
        name='周报/进展.md'
        for text in ['新建','更新']:
            r=docs.operate(self.fd,'write_document',{'path':name,'text':text})
            self.assertEqual(r['bytes'],len(text.encode()))
            self.assertEqual(docs.operate(self.fd,'attachment_bytes',{'path':name}),text.encode())
        docs.operate(self.fd,'make_directory',{'path':'下周/报告'})
        self.assertTrue((self.root/docs.DOCUMENTS/'下周/报告').is_dir())

    def test_fixed_append_is_idempotent_and_preserves_contents(self):
        log=self.root/docs.LOG;log.write_text('既有记录\n')
        for i in range(2):
            r=docs.operate(self.fd,'append_task_log',{'text':'新增事项'},'om_12345678')
            self.assertEqual(r['appended'],not i)
        self.assertTrue(log.read_text().startswith('既有记录\n'))
        self.assertEqual(log.read_text().count('新增事项'),1)
        with self.assertRaises(ValueError):
            docs.operate(self.fd,'append_task_log',{'text':'x','path':'else'},'om_12345678')

    def test_parent_and_leaf_links_are_refused(self):
        (self.root/docs.DOCUMENTS).mkdir()
        outside=self.root/'other';outside.mkdir()
        f=outside/'a.txt';f.write_text('original')
        d=self.root/docs.DOCUMENTS
        (d/'dir').symlink_to(outside);(d/'s.txt').symlink_to(f);os.link(f,d/'h.txt')
        for path in ['dir/a.txt','s.txt','h.txt','../other/a.txt','/other/a.txt','.ssh/config','bad.sh']:
            with self.assertRaises((OSError,ValueError)):
                docs.operate(self.fd,'write_document',{'path':path,'text':'test'})
        (self.root/docs.LOG).symlink_to(f)
        with self.assertRaises((OSError,ValueError)):
            docs.operate(self.fd,'append_task_log',{'text':'x'},'om_12345678')
        self.assertEqual(f.read_text(),'original')

    @unittest.skipUnless(hasattr(os, 'O_PATH') and os.getuid() != 0, 'requires unprivileged Linux')
    def test_read_through_search_only_ancestor(self):
        parent = self.root / 'service'
        folder = parent / 'artifacts'
        folder.mkdir(parents=True)
        (folder / 'report.txt').write_bytes(b'ready')
        parent.chmod(0o111)
        self.addCleanup(parent.chmod, 0o700)
        with self.assertRaises(PermissionError):
            os.listdir(parent)
        with docs.directory(self.fd, ['service', 'artifacts'], create=False) as fd:
            self.assertEqual(docs.read_file(fd, 'report.txt'), b'ready')

if __name__=='__main__':unittest.main()
