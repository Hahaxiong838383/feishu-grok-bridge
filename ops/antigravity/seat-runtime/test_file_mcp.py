import os
from pathlib import Path
import tempfile
import unittest

from file_mcp import prepare_artifact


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
