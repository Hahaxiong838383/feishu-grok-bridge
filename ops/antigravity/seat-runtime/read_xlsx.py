"""Read projected XLSX inputs without running macros, formulas or external references."""
import contextlib
import datetime
import json
import os
from pathlib import Path, PurePosixPath
import posixpath
import re
import stat
import sys
from decimal import Decimal, InvalidOperation
from xml.etree import ElementTree as ET
from zipfile import ZipFile

MAX_FILE = 24 * 1024 * 1024
MAX_XML = 32 * 1024 * 1024
DIR = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY


def xml(book, name):
    item = book.getinfo(name)
    if item.file_size > MAX_XML:
        raise ValueError('工作表过大')
    raw = book.read(item)
    if b'<!DOCTYPE' in raw.upper() or b'<!ENTITY' in raw.upper():
        raise ValueError('不支持外部引用')
    return ET.fromstring(raw)


def listed(root):
    out = []
    for file in sorted(root.glob('*/*/*')):
        if file.suffix.lower() != '.xlsx':
            continue
        rel = file.relative_to(root)
        if re.fullmatch(r'\d{4}-?\d\d-?\d\d', rel.parts[0]) and re.fullmatch(r'om_[\w-]+', rel.parts[1]) and not any(p.is_symlink() for p in [file,*file.parents] if p != root.parent):
            if file.is_file() and 0 < file.stat().st_size <= MAX_FILE:
                out.append(str(rel))
    return out


@contextlib.contextmanager
def open_book(root, name):
    parts = PurePosixPath(name).parts
    if len(parts)!=3 or not re.fullmatch(r'\d{4}-?\d\d-?\d\d',parts[0]) or not re.fullmatch(r'om_[\w-]+',parts[1]) or not parts[2].lower().endswith('.xlsx'):
        raise ValueError('请选择本会话的 Excel 附件')
    with contextlib.ExitStack() as stack:
        parent = os.open(root, DIR)
        stack.callback(os.close,parent)
        for part in parts[:2]:
            parent=os.open(part,DIR,dir_fd=parent)
            stack.callback(os.close,parent)
        fd=os.open(parts[2],os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=parent)
        stream=stack.enter_context(os.fdopen(fd,'rb'))
        st=os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or not 0<st.st_size<=MAX_FILE:
            raise ValueError('附件格式无效')
        book=stack.enter_context(ZipFile(stream))
        if len(book.infolist())>4000 or sum(x.file_size for x in book.infolist())>100*1024*1024:
            raise ValueError('工作簿解压量过大')
        yield book


def column(ref):
    value=0
    for c in ref:
        value=value*26+ord(c)-64
    return value


def calendar_day(value):
    """Compare the calendar day as written in the workbook, including for timestamps."""
    if not isinstance(value, str):
        raise ValueError('日期需要年、月、日')
    parts = re.split(r'[T\s]+', value.strip(), maxsplit=1)
    match = re.fullmatch(r'([0-9]{4})([-/])([0-9]{1,2})\2([0-9]{1,2})', parts[0])
    if not match:
        raise ValueError('日期需要年、月、日')
    if len(parts) == 2:
        hour, colon, rest = parts[1].partition(':')
        if not colon:
            raise ValueError('时间格式无效')
        datetime.time.fromisoformat(hour.zfill(2) + ':' + rest.replace('Z', '+00:00'))
    return datetime.date(int(match[1]), int(match[3]), int(match[4]))


def read_workbook(root, args):
    mode=args['mode']
    if mode=='list':
        return {'files':listed(root)}
    with open_book(root,args['file']) as book:
        wb=xml(book,'xl/workbook.xml')
        rels={r.get('Id'):r.get('Target','') for r in xml(book,'xl/_rels/workbook.xml.rels') if r.get('TargetMode')!='External'}
        sheets=wb.findall('.//{*}sheet')
        if mode=='info':
            return {'sheets':[s.get('name') for s in sheets]}
        idx=int(args.get('sheet',0))
        if not 0<=idx<len(sheets):
            raise ValueError('工作表序号无效')
        sheet=sheets[idx]
        target=rels[next(v for k,v in sheet.attrib.items() if k.endswith('}id'))]
        path=posixpath.normpath(target.lstrip('/') if target.startswith('/') else 'xl/'+target)
        if not path.startswith('xl/worksheets/'):
            raise ValueError('工作表目标无效')
        strings=[]
        if 'xl/sharedStrings.xml' in book.namelist():
            strings=[''.join(t.text or '' for t in item.iterfind('.//{*}t')) for item in xml(book,'xl/sharedStrings.xml')]
        cells=xml(book,path)
        # Use Excel's stored values, including cached formula values. Formatting is reported separately.
        date_styles=set()
        if 'xl/styles.xml' in book.namelist():
            styles=xml(book,'xl/styles.xml')
            formats={int(f.get('numFmtId')):f.get('formatCode','') for f in styles.findall('.//{*}numFmt')}
            for i,xf in enumerate(styles.findall('./{*}cellXfs/{*}xf')):
                fmt=int(xf.get('numFmtId',0))
                if 14<=fmt<=22 or 45<=fmt<=47 or re.search(r'[yd]',re.sub(r'"[^"]*"|\[[^]]*\]','',formats.get(fmt,'')).lower()):
                    date_styles.add(i)
        props=wb.find('./{*}workbookPr')
        epoch=datetime.datetime(1904,1,1) if props is not None and props.get('date1904') in ('1','true') else datetime.datetime(1899,12,30)
        def values(row):
            line={}
            for c in row.findall('{*}c'):
                m=re.fullmatch(r'([A-Z]{1,3})[1-9]\d*',c.get('r',''))
                if not m:continue
                v=c.findtext('{*}v');typ=c.get('t')
                if typ=='s' and v is not None:v=strings[int(v)]
                elif typ=='inlineStr':v=''.join(t.text or '' for t in c.iterfind('.//{*}t'))
                elif v is not None and typ in (None,'n') and int(c.get('s','0')) in date_styles:
                    v=(epoch+datetime.timedelta(days=float(v))).isoformat(sep=' ',timespec='seconds')
                if v is not None:line[m[1]]=v
            return line
        rows=cells.findall('./{*}sheetData/{*}row')
        if mode=='rows':
            start=int(args.get('offset',0))
            if start<0:raise ValueError('起始行无效')
            result=[{'row':r.get('r'),'cells':values(r)} for r in rows[start:start+25]]
            return {'sheet':sheet.get('name'),'rowCount':len(rows),'rows':result,'more':start+len(result)<len(rows)}
        if mode!='aggregate':raise ValueError('未知读取方式')
        spec=args.get('aggregate',{})
        if not isinstance(spec,dict) or spec.keys()-{'group','sum','filter','date','start','end','headerRow'}:raise ValueError('汇总参数无效')
        group=spec.get('group',[]); sums=spec.get('sum',[]); filt=spec.get('filter',{}); date=spec.get('date')
        if not isinstance(group,list) or not isinstance(sums,list) or not isinstance(filt,dict) or len(group)>4 or len(sums)>12:raise ValueError('字段无效')
        for k in [*group,*sums,*filt,*([date] if date else [])]:
            if not isinstance(k,str) or not re.fullmatch(r'[A-Z]{1,3}',k):raise ValueError('字段使用 Excel 列标')
        if ('start' in spec or 'end' in spec) and not date:
            raise ValueError('日期筛选需要指定日期列')
        start_day = calendar_day(spec['start']) if 'start' in spec else datetime.date.min
        end_day = calendar_day(spec['end']) if 'end' in spec else datetime.date.max
        if start_day > end_day:
            raise ValueError('开始日期晚于结束日期')
        header=int(spec.get('headerRow',1))
        totals={};matched=0; skipped={k:0 for k in sums}
        for row in rows:
            if int(row.get('r'))<=header:continue
            v=values(row)
            if not v or any(v.get(k) not in allowed for k,allowed in filt.items() if isinstance(allowed,list)):continue
            if any(not isinstance(a,list) for a in filt.values()):raise ValueError('筛选值必须是数组')
            if date:
                value = v.get(date, '').strip()
                if not value or not start_day <= calendar_day(value) <= end_day:
                    continue
            key=tuple(v.get(k,'') for k in group)
            counts=totals.setdefault(key,[0]+[Decimal(0) for _ in sums]);counts[0]+=1;matched+=1
            if len(totals)>500:raise ValueError('分组过多，请缩小范围')
            for i,k in enumerate(sums,1):
                try:
                    amount=Decimal(str(v.get(k,'')).replace(',',''))
                    if not amount.is_finite():raise InvalidOperation
                    counts[i]+=amount
                except InvalidOperation:skipped[k]+=1
        return {'matched':matched,'nonNumeric':skipped,'groups':[{'key':k,'count':v[0],'sums':dict(zip(sums,map(str,v[1:])))} for k,v in totals.items()]}


if __name__=='__main__':
    try:
        req=json.load(sys.stdin)
        root=Path(req['directory'])
        if not re.fullmatch(r'/var/lib/h-agy-rayman-runtime/work/[a-f0-9]{64}/inputs',str(root)) or root.resolve()!=root:
            raise ValueError('会话附件目录无效')
        value=read_workbook(root,req['args'])
        out=json.dumps(value,ensure_ascii=False)
        if len(out.encode())>118000:raise ValueError('结果过大，请使用分组汇总')
        print(out)
    except Exception:
        sys.exit(2)
