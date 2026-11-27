"""Build source-owned code at three optimization levels and inspect each image variant."""
import json, os, pathlib, subprocess as sp, tempfile
root=pathlib.Path(__file__).resolve().parents[1]
cli=pathlib.Path(os.environ.get("GHOST_TEST_CLI",root/"dist/GhostCLI"))
def run(*cmd,**kwargs):
    return sp.run(cmd,capture_output=True,check=True,timeout=30,**kwargs)
with tempfile.TemporaryDirectory() as temp:
    d=pathlib.Path(temp);env=dict(os.environ,GHOST_STORE=str(d/'store'))
    def admin(*args):return run(root/'dist/ghost-project',*args,env=env).stdout.decode().strip()
    def decode(p):return json.loads(run(cli,p).stdout)
    counts={}
    for arch in ['arm64','x86_64']:
        for opt in ['0','1','2']:
            obj=d/'compiler.o';binary=d/'compiler'
            run('clang++','-arch',arch,'-O'+opt,'-g','-c',root/'fixtures/compiler.cpp','-o',obj)
            run('clang++','-arch',arch,obj,'-o',binary)
            img=decode(binary);funcs={f['name']:f for f in img['functions']}
            assert img['info']['architecture']==arch
            assert all('_'+name in funcs for name in ['spills','nested','select_case','recur','fields','indirect','dispatch','average'])
            assert funcs['_average']['semantic']['status']=='partial'
            s=funcs['_spills']['semantic']
            counts[arch+'-O'+opt]=sum(f['semantic']['status']=='modeled' for f in funcs.values())
            assert s['status']=='modeled',s
            assert any(i['op']=='store32' for i in s['ir'])
            assert any(v['register'].startswith('stack_') for v in s['ssa'])
            names=['spills','nested','recur'] if opt=='1' else ['spills']
            c=d/'restored.c'
            harness=['#include <stdint.h>', 'extern unsigned spills(unsigned,unsigned),nested(unsigned),recur(unsigned);']
            for name in names:
                model=funcs['_'+name]['semantic']
                assert model['status']=='modeled',model['diagnostics']
                params=','.join('uint32_t in_'+v for v in model['inputs'])
                harness+=['static uint32_t lift_'+name+'('+params+'){']+[l['text'] for l in model['lines']]+['}']
            harness+=['int main(void){ uint32_t v[]={0,1,0x7fffffff,0x80000000,0xffffffff};',
                      'for(int i=0;i<5;i++)for(int j=0;j<5;j++){unsigned a=v[i], b=v[j], r=lift_spills(a,b);if(r!=a+3u+b||r!=spills(a,b))return 1;}']
            if opt=='1':
                harness+=['for(unsigned n=0;n<32;n++){unsigned sum=0,fact=1;for(unsigned i=0;i<n;i++)for(unsigned j=0;j<i;j++)sum+=i^j;for(unsigned i=2;i<=n;i++)fact*=i;',
                          'if(lift_nested(n)!=sum||nested(n)!=sum||lift_recur(n)!=fact||recur(n)!=fact)return 2;}']
            harness+=['return 0;}']
            c.write_text('\n'.join(harness))
            oracle=d/'oracle.o'
            run('clang++','-O'+opt,'-Dmain=fixture_entry','-c',root/'fixtures/compiler.cpp','-o',oracle)
            run('clang','-O2',c,oracle,'-o',d/'restored');run(d/'restored')
            if arch=='arm64' and opt=='1':
                ds=d/'compiler.dSYM';run('dsymutil',binary,'-o',ds)
                id=admin('save',binary)
                result=json.loads(admin('attach-debug',id,ds));assert result['uuid']==img['info']['uuid'] and result['rows']>10
                import sqlite3
                db=sqlite3.connect(d/'store/projects.sqlite3')
                row=db.execute('SELECT file,line FROM source_lines WHERE project=? AND file=? AND line>0 LIMIT 1',(id,'compiler.cpp')).fetchone();assert row
                declarations=[json.loads(x[0]) for x in db.execute("SELECT data FROM debug_entities WHERE project=? AND category='structure'",(id,))]
                pair=next(t for t in declarations if t['name']=='Pair')
                members=[json.loads(x[0]) for x in db.execute("SELECT data FROM debug_entities WHERE project=? AND owner=? AND category='member'",(id,pair['id']))]
                assert [(v['name'],v['byteOffset']) for v in members]==[('a',0),('b',4)]
                assert db.execute("SELECT count(*) FROM debug_entities WHERE project=? AND category='parameter'",(id,)).fetchone()[0]>0
                wrong=admin('save',root/'fixtures/branches-arm64')
                assert sp.run([root/'dist/ghost-project','attach-debug',wrong,ds],env=env,capture_output=True).returncode==1
            stripped=d/'stripped';run('strip','-o',stripped,binary)
            st=decode(stripped);assert st['info']['uuid']==img['info']['uuid'] and st['instructions'] and st['functions']
    print('Passed 12 Mach-O corpus variants, 278 compiler-spill, nested-loop and factorial comparisons against native source and independent expectations and matched/mismatched dSYM checks.',counts)
