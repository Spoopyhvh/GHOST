"""Probe real Codex discovery in a disposable configuration, without model inference."""
import json, os, pathlib, subprocess, tempfile, signal

def run():
    with tempfile.TemporaryDirectory() as folder:
        home = pathlib.Path(folder)
        resources = pathlib.Path(os.environ.get('GHOST_TEST_RESOURCES', 'dist')).resolve()
        if 'GHOST_TEST_RESOURCES' in os.environ:
            local = '[mcp_servers.ghost]\ncommand = ' + json.dumps(str(resources / 'GhostMCP')) + '\n'
        else:
            local = pathlib.Path('dist/codex.toml').read_text()
        local += "\n[mcp_servers.ghost.env]\nGHOST_STORE = " + json.dumps(str(home/'store')) + "\n"
        (home/'config.toml').write_text(local)
        env = dict(os.environ, CODEX_HOME=folder, GHOST_STORE=str(home/'store'))
        proc = subprocess.Popen(['codex','app-server'], env=env, stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        def send(msg):
            proc.stdin.write(json.dumps(msg)+'\n')
            proc.stdin.flush()
        def request(key, method, params):
            send(dict(id=key,method=method,params=params))
            for line in proc.stdout:
                msg=json.loads(line)
                if msg.get('id')==key:
                    assert 'error' not in msg,msg.get('error')
                    return msg['result']
            raise RuntimeError('Codex exited')
        try:
            request(1,'initialize',{'clientInfo':{'name':'ghost-verifier','version':'1'}})
            send({'method':'initialized'})
            status=request(2,'mcpServerStatus/list',{'serverName':'ghost'})
            entry=next(s for s in status['data'] if s['name']=='ghost')
            assert 'ghost_get_cfg' in entry['tools'],list(entry['tools'])
            project=subprocess.check_output([resources / 'ghost-project','approve','fixtures/joins-arm64.o'],env=env,text=True).strip()
            thread=request(3,'thread/start',{'cwd':str(pathlib.Path.cwd()),'sandbox':'read-only','approvalPolicy':'never'})['thread']['id']
            answer=request(4,'mcpServer/tool/call',{'threadId':thread,'server':'ghost','tool':'ghost_analyze_function_behavior',
                                                   'arguments':{'project':project,'address':'0x0'}})
            assert not answer.get('isError'),answer
            payload=answer.get('structuredContent') or json.loads(answer['content'][0]['text'])
            assert payload['data']['metrics']['blocks']==4,answer
            assert len(entry['tools']) == 96  # 88 legacy read tools + 8 compound (9.2 Full profile)
            subprocess.run([resources / 'ghost-project', 'revoke', project], env=env, check=True, stdout=subprocess.DEVNULL)
            rejected = request(5, 'mcpServer/tool/call', {
                'threadId': thread, 'server': 'ghost', 'tool': 'ghost_get_binary_info',
                'arguments': {'project': project},
            })
            assert rejected.get('isError'), rejected
            print('Codex app-server observed live revocation using', resources / 'GhostMCP')
            print('Codex app-server called ghost_analyze_function_behavior on an approved fixture')
            print('Codex app-server discovered',len(entry['tools']),'Ghost tools')
        finally:
            proc.terminate()
            proc.wait(timeout=5)
signal.alarm(40)
run()
