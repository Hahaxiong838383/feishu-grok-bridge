"""Read back the actual ACP mode contract inside a separate candidate seat."""
import json
import socket
import sys


def check(path):
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(22)
        client.connect(path)
        stream = client.makefile('rb')
        sequence = 0

        def call(method, **params):
            nonlocal sequence
            sequence += 1
            request = dict(jsonrpc='2.0', id=sequence, method=method, params=params)
            client.sendall((json.dumps(request)+'\n').encode())
            while True:
                data = json.loads(stream.readline(2**21))
                if data.get('id') == sequence and 'method' not in data:
                    return data['result']
                if 'id' in data:
                    raise ValueError('unexpected request before prompt')

        init = call('initialize', protocolVersion=1, clientCapabilities={},
                    clientInfo={'name':'h-platform', 'version':'1'})
        if init.get('protocolVersion') != 1:
            raise ValueError('unsupported protocol')
        cfg = call('session/new', cwd='/work', mcpServers=[])
        def option(data, key):
            return next(v for v in data['configOptions'] if v.get('category') == key)
        if not any(v['value'].startswith('gemini-') for v in option(cfg,'model')['options']):
            raise ValueError('empty models')
        for mode in ('default','accept-edits','plan','default'):
            result = call('session/set_config_option', sessionId=cfg['sessionId'],
                          configId=option(cfg,'mode')['id'], value=mode)
            if option(result,'mode')['currentValue'] != mode:
                raise ValueError('mode mismatch')
        return {'protocol':1,'modes':['default','accept-edits','plan'],'modelAvailable':True}


if __name__ == '__main__':
    print(json.dumps(check(sys.argv[1])))
