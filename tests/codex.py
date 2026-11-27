"""Probe real Codex discovery in a disposable configuration, without model inference."""
import json, os, pathlib, subprocess, tempfile, signal

def run():
    with tempfile.TemporaryDirectory() as folder:
        home = pathlib.Path(folder)
        (home/'config.toml').write_bytes(pathlib.Path('dist/codex.toml').read_bytes())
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
            print('Codex app-server discovered',len(entry['tools']),'Ghost tools')
        finally:
            proc.terminate()
            proc.wait(timeout=5)
signal.alarm(40)
run()
