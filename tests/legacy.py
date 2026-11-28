"""Explicit session-based handshake for clients on the 2025 protocol."""
import json, subprocess, os, tempfile
with tempfile.TemporaryDirectory() as folder:
    messages=[{'jsonrpc':'2.0','id':1,'method':'initialize','params':{'protocolVersion':'2025-11-25','clientInfo':{'name':'legacy','version':'1'},'capabilities':{}}},{'jsonrpc':'2.0','method':'notifications/initialized'},{'jsonrpc':'2.0','method':'tools/list','id':2,'params':{}}]
    p=subprocess.Popen(['dist/GhostMCP'],env=dict(os.environ,GHOST_STORE=folder),stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
    try:
        for m in messages:
            p.stdin.write(json.dumps(m)+'\n');p.stdin.flush()
            if 'id' in m:
                result=json.loads(p.stdout.readline())['result']
                if m['id']==1:
                    assert result['protocolVersion']=='2025-11-25' and 'tools' in result['capabilities']
                else:assert len(result['tools'])==96  # 9.1 catalog + 8 compound tools
        print('Passed 2025-11-25 initialization, capabilities and discovery')
    finally:p.terminate();p.wait(timeout=5)
