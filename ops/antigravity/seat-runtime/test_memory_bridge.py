import unittest
from memory_bridge import dispatch

class SeatMemory(unittest.TestCase):
    def setUp(self):
        self.calls = []
        def call(method, params):
            self.calls.append((method,params))
            return {'tools': [{'name':'memory_read_page','inputSchema':{'properties':{'workspace':{},'path':{}},'required':['path']}},
                              {'name':'memory_delete_page','inputSchema':{}}]}
        self.upstream = call

    def request(self, method, params):
        return dispatch({'id':8,'jsonrpc':'2.0','method':method,'params':params},self.upstream,'default','main')

    def test_scope_comes_from_the_seat(self):
        self.request('tools/call',{'name':'memory_read_page','arguments':{'path':'note'}})
        self.assertEqual(self.calls[0][1]['arguments'],{'path':'note','workspace':'default','project':'main'})

    def test_rejects_override_and_deletion_before_contacting_memory(self):
        for name, args in [('memory_write_page',{'project':'alternate'}),('memory_delete_page',{'path':'note'})]:
            self.assertEqual(self.request('tools/call',{'name':name,'arguments':args})['error']['code'],-32602)
        self.assertEqual(self.calls,[])

    def test_catalog_and_schema_match_allowed_operations(self):
        tools=self.request('tools/list',{})['result']['tools']
        self.assertEqual([tool['name'] for tool in tools],['memory_read_page'])
        self.assertEqual(tools[0]['inputSchema']['properties'],{'path':{}})
        self.assertFalse(tools[0]['inputSchema']['additionalProperties'])

if __name__ == '__main__':
    unittest.main()
