import json
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from read_xlsx import read_workbook
import file_mcp


class SalesDateTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.name = '2026-12-07/om_fixture/orders.xlsx'

    def workbook(self, dates, *, date1904=False):
        file = self.root / self.name
        file.parent.mkdir(parents=True, exist_ok=True)
        sheet = ET.Element('worksheet')
        data = ET.SubElement(sheet, 'sheetData')
        for i, (date, amount) in enumerate(dates, start=2):
            row = ET.SubElement(data, 'row', r=str(i))
            if isinstance(date, int):
                cell = ET.SubElement(row, 'c', r=f'A{i}', s='1')
                ET.SubElement(cell, 'v').text = str(date)
            else:
                cell = ET.SubElement(row, 'c', r=f'A{i}', t='inlineStr')
                ET.SubElement(ET.SubElement(cell, 'is'), 't').text = date
            ET.SubElement(ET.SubElement(row, 'c', r=f'B{i}'), 'v').text = str(amount)
        with ZipFile(file, 'w') as book:
            flag = '1' if date1904 else '0'
            book.writestr('xl/workbook.xml', f'<workbook xmlns:r="urn:rel"><workbookPr date1904="{flag}"/><sheets><sheet name="Orders" r:id="r1"/></sheets></workbook>')
            book.writestr('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>')
            book.writestr('xl/styles.xml', '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>')
            book.writestr('xl/worksheets/sheet1.xml', ET.tostring(sheet))

    def aggregate(self, **bounds):
        return read_workbook(self.root, {'mode': 'aggregate', 'file': self.name,
                             'aggregate': {'date': 'A', 'sum': ['B'], **bounds}})

    def test_mcp_reads_by_name_index_and_explicit_numeric_name(self):
        self.workbook([('2026/12/07', 100), ('2026/12/07', 200)])
        def exchange(path, payload):
            self.assertEqual((path, payload['op']), ('seat-socket', 'read_xlsx'))
            request = json.loads(payload['args']['request'])
            self.assertEqual(request['file'], self.name)
            result = read_workbook(self.root, request)
            if request['mode'] == 'info':
                result['sheets'].extend(['其他', '2026'])
            return {'verified': True, **result}
        def read(mode, **args):
            return file_mcp.read_xlsx('seat-socket', {'request':json.dumps({'mode':mode,'file':self.name,**args})})
        with patch.object(file_mcp, 'exchange', side_effect=exchange) as broker:
            self.assertEqual(read('rows', sheet='Orders', offset=0)['rows'], read('rows', sheet='0')['rows'])
            self.assertEqual(read('aggregate', sheet='Orders', aggregate={'sum':['B'], 'headerRow':1})['matched'], 2)
            self.assertFalse(read('rows', sheet='缺少的表')['verified'])
            self.assertEqual(json.loads(broker.call_args.args[1]['args']['request'])['mode'], 'info')
        with patch.object(file_mcp, 'exchange', side_effect=[{'verified':True,'sheets':['第一页','0']},
                                                            {'verified':True,'rows':[]}]) as broker:
            self.assertTrue(read('rows', sheetName='0')['verified'])
            self.assertEqual(json.loads(broker.call_args.args[1]['args']['request'])['sheet'], 1)
        with patch.object(file_mcp, 'exchange', return_value={'verified':False}) as broker:
            self.assertFalse(read('rows', sheet='Orders')['verified'])
            broker.assert_called_once()

    def test_same_day_counts_both_orders(self):
        self.workbook([('2026/12/07', 100), ('2026/12/7', 200),
                       ('2026/11/30', 40), ('2026/12/08', 80), ('', 20)])
        result = self.aggregate(start='2026-12-01', end='2026-12-07')
        self.assertEqual((result['matched'], result['groups'][0]['sums']['B']), (2, '300'))

    def test_inclusive_bounds_across_months_and_excel_epochs(self):
        # The same calendar day has different serials in the two Excel date systems.
        from datetime import date
        for mode, epoch in [(False, date(1899, 12, 30)), (True, date(1904, 1, 1))]:
            with self.subTest(date1904=mode):
                self.workbook([(' 2026-9-30 23:59:59 ', 10), ('2026/10/1T10:15:30', 20),
                               ((date(2026, 10, 1) - epoch).days, 30), ('2026-10-02', 40)], date1904=mode)
                result = self.aggregate(start='2026/9/30', end='2026-10-1')
                self.assertEqual((result['matched'], result['groups'][0]['sums']['B']), (3, '60'))
                self.assertEqual(self.aggregate(start='2026/10/2')['matched'], 1)
                self.assertEqual(self.aggregate(end='2026/9/30')['matched'], 1)

    def test_invalid_dates_cannot_produce_a_successful_partial_total(self):
        self.workbook([('2026-12-07', 100), ('2026/2/30', 200)])
        with self.assertRaises(ValueError):
            self.aggregate(end='2026-12-31')
        self.workbook([('2026-12-07', 100)])
        for bounds in [dict(start='2026-13-01'), dict(start='2026/12/8', end='2026/12/7')]:
            with self.subTest(bounds=bounds), self.assertRaises(ValueError):
                self.aggregate(**bounds)
