"""Extract bounded, read-only Word body text including paragraphs inside tables."""
import os
import stat
import sys
from xml.parsers import expat
from zipfile import BadZipFile, ZipFile

WORD = {'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
        'http://purl.oclc.org/ooxml/wordprocessingml/main'}
MAX_XML = 8 * 1024 * 1024
MAX_TEXT = 256 * 1024


def extract(source):
    with ZipFile(source) as book:
        entries = [i for i in book.infolist() if i.filename == 'word/document.xml']
        if len(entries) != 1 or not 0 < entries[0].file_size <= MAX_XML:
            raise ValueError('invalid document part')
        parts = []
        total = 0
        in_body = in_text = False

        def add(s):
            nonlocal total
            if not s:
                return
            total += len(s.encode('utf8'))
            if total > MAX_TEXT:
                raise ValueError('text too large')
            parts.append(s)

        def tag(name):
            namespace, _, local = name.rpartition(' ')
            return local if namespace in WORD else ''

        def start(name, _attrs):
            nonlocal in_body, in_text
            element = tag(name)
            if element == 'body':
                in_body = True
            if in_body and element == 't':
                in_text = True
            if in_body and element in ('tab', 'br', 'cr'):
                add('\t' if element == 'tab' else '\n')

        def end(name):
            nonlocal in_body, in_text
            element = tag(name)
            if element == 't':
                in_text = False
            elif element == 'p' and in_body:
                add('\n')
            elif element == 'body':
                in_body = False

        def reject_dtd(*_args):
            raise ValueError('DTD forbidden')

        parser = expat.ParserCreate(namespace_separator=' ')
        parser.StartDoctypeDeclHandler = reject_dtd
        parser.ExternalEntityRefHandler = reject_dtd
        parser.StartElementHandler = start
        parser.EndElementHandler = end
        parser.CharacterDataHandler = lambda s: add(s) if in_text else None
        with book.open(entries[0]) as stream:
            parser.ParseFile(stream)
        text = ''.join(parts).strip()
        if not text:
            raise ValueError('empty document')
        return text


if __name__ == '__main__':
    try:
        fd = os.open(sys.argv[1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, 'rb') as source:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or not 0 < st.st_size <= 24 * 1024 * 1024:
                raise ValueError('invalid input')
            sys.stdout.buffer.write(extract(source).encode('utf8'))
    except (ValueError, OSError, BadZipFile, expat.ExpatError, RuntimeError, NotImplementedError):
        sys.exit(2)
