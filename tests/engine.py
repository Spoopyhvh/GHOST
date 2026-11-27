"""Deterministic fixtures and differential checks. Fixtures are never executed."""
import os, json, pathlib, random, re, statistics, struct, subprocess, time, tempfile
root=pathlib.Path(__file__).resolve().parents[1]
cli=pathlib.Path(os.environ.get('GHOST_TEST_CLI',root/'dist/GhostCLI'))
def inspect(data,mode='auto',slice=0,ok=True):
    p=subprocess.run([cli,'-',mode,str(slice)],input=data,capture_output=True,timeout=8)
    assert p.returncode in (0,1),(p.returncode,p.stderr[:200])
    if ok: assert p.returncode==0,p.stdout[:200]
    return json.loads(p.stdout)
def fixture(name):return (root/'fixtures'/name).read_bytes()
def synthetic_pe(wide):
    data=bytearray(1024)
    def w(off,fmt,*vals):struct.pack_into('<'+fmt,data,off,*vals)
    data[:2]=b'MZ';w(60,'I',128);data[128:132]=b'PE\0\0'
    h=152;size=240 if wide else 224
    w(132,'HH',0x8664 if wide else 0x14c,1);w(148,'H',size)
    w(h,'H',0x20b if wide else 0x10b);w(h+16,'I',0x1000)
    if wide:w(h+24,'Q',0x140000000)
    else:w(h+28,'I',0x400000)
    s=h+size;data[s:s+5]=b'.text';w(s+8,'IIII',2,0x1000,2,512);w(s+36,'I',0x60000020)
    data[512:514]=b'\x90\xc3'
    return bytes(data)
arm=fixture('branches-arm64')
report=inspect(arm)
assert report['info']['entry'] in [s['address'] for s in report['functions'] if s['name']=='_main']
assert report['segments'] and any(s['kind']=='import' and 'puts' in s['name'] for s in report['symbols'])
nm=subprocess.check_output(['nm','-n',root/'fixtures/branches-arm64'],text=True)
asm=subprocess.check_output(['otool','-tv',root/'fixtures/branches-arm64'],text=True)
for f in report['functions']:
    if f['name'].startswith('_'):
        assert re.search(r'^0*'+f['address'][2:]+r' [Tt] '+re.escape(f['name'])+r'$',nm,re.M)
    nodes={b['address']:b for b in f['cfg']['nodes']}
    for b in nodes.values():
        rows=[i for i in report['instructions'] if int(b['address'],16)<=int(i['address'],16)<int(b['end'],16)]
        last=rows[-1]
        for edge in (e for e in f['cfg']['edges'] if e['from']==b['address']):
            assert edge['to'] in nodes
            assert edge['to']==(last['target'] if edge['kind']=='branch' else hex(int(last['address'],16)+last['size']))
assert '_tally:' in asm
oracle=subprocess.check_output(['xcrun','llvm-objdump','--disassemble','--no-show-raw-insn',root/'fixtures/branches-arm64'],text=True)
rows={int(a,16):m for a,m in re.findall(r'^([a-fA-F0-9]+):\s+(\S+)',oracle,re.M)}
for i in report['instructions']:
    assert rows[int(i['address'],16)]==i['mnemonic']
# A jump skips three undecodable-as-code bytes in the recursive stream.
skip=inspect(bytes.fromhex('eb03ccccccc3'),'x86_64')
assert [i['address'] for i in skip['recursive']]==['0x0','0x5']
# Consecutive result writes reduce to one assignment and a folded return.
fold=inspect(bytes.fromhex('2000805240008052c0035fd6'),'arm64')
assert len(fold['functions'][0]['pseudocode'])==2 and 'return 2' in fold['functions'][0]['pseudocode'][-1]['text']
for i in report['instructions']:
    if i['mnemonic']!='.unknown':assert bytes.fromhex(i['bytes'])==arm[int(i['offset'],16):int(i['offset'],16)+i['size']]
for i in [0,1]:
    r=inspect(fixture('branches-fat'),slice=i)
    assert len(r['architectures'])==2
    assert r['info']['architecture']==r['architectures'][i]
    data=fixture('branches-fat')
    for row in r['instructions']:
        pos=int(row['offset'],16);assert bytes.fromhex(row['bytes'])==data[pos:pos+row['size']]
def import_fixture(wide):
    data=bytearray(synthetic_pe(wide))+bytearray(512)
    h=152;s=h+(240 if wide else 224);dirs=h+(112 if wide else 96)
    struct.pack_into('<H',data,134,2)
    struct.pack_into('<I',data,dirs-4,2)
    struct.pack_into('<II',data,dirs+8,0x2000,40)
    t=s+40;data[t:t+6]=b'.rdata';struct.pack_into('<IIII',data,t+8,512,0x2000,512,1024)
    struct.pack_into('<I',data,t+36,0x40000040)
    struct.pack_into('<IIIII',data,1024,0x2040,0,0,0x2080,0x2040)
    struct.pack_into('<Q' if wide else '<I',data,1088,0x2090)
    data[1152:1164]=b'example.dll\x00'
    data[1170:1177]=b'sample\x00'
    return bytes(data)
for wide in [True,False]:
    imports=inspect(import_fixture(wide))
    assert imports['libraries']==['example.dll'] and imports['symbols'][0]['name']=='example.dll!sample' 
    r=inspect(synthetic_pe(wide))
    assert r['info']['format']==('PE32+' if wide else 'PE32')
    assert [i['mnemonic'] for i in r['instructions']]==['nop','ret']
with tempfile.TemporaryDirectory() as tmp:
    obj=pathlib.Path(tmp)/'arithmetic.o'
    subprocess.run(['clang++','-target','x86_64-linux-gnu','-c','fixtures/arithmetic.cpp','-o',obj],check=True)
    elf=inspect(obj.read_bytes())
    assert elf['info']['format']=='ELF64' and elf['relocations']
    assert any(f['name']=='sum_pair' for f in elf['functions'])
raw=bytes.fromhex('554889e5905dc3cc')
r=inspect(raw,'x86_64')
for i in r['instructions'][:-1]:
    assert i['experimentalLength']==i['size']
    assert i['experimentalDecoder']==(i['mnemonic']+' '+i['operands']).strip()
assert r['instructions'][-1]['experimentalDecoder']=='unsupported'
jump=inspect(bytes.fromhex('eb0190c3'),'x86_64')
assert [i['address'] for i in jump['recursive']]==['0x0','0x3']
fold=inspect(bytes.fromhex('2000805200080011c0035fd6'),'arm64')
assert fold['functions'][0]['pseudocode'][-1]['text'].startswith('return 3;')
invalid=[arm[:i] for i in (0,1,3,4,27,32,64,300)]
invalid += [b'MZ'+bytes(64),bytes.fromhex('cafebabeffffffff'),b'\x7fELF'+bytes(100)]
for data in invalid:assert 'error' in inspect(data,ok=False)
rng=random.Random(1234)
for _ in range(60):
    data=bytearray(arm);off=rng.randrange(4,1100);data[off:off+4]=rng.getrandbits(32).to_bytes(4,'little')
    inspect(data,ok=False)
times=[]
for _ in range(10):
    start=time.perf_counter();inspect(arm);times.append((time.perf_counter()-start)*1000)
large=bytes.fromhex('1f2003d5')*40000
start=time.perf_counter();r=inspect(large,'arm64');large_time=time.perf_counter()-start
assert r['info']['instructionLimitReached'] and len(r['instructions'])==32768
result={'arm64_fixture_bytes':len(arm),'instructions':len(report['instructions']),'cold_cli_roundtrip_ms_median_10':round(statistics.median(times),2),'raw_input_bytes':len(large),'capped_instructions':32768,'raw_cli_json_roundtrip_seconds':round(large_time,3)}
if 'GHOST_TEST_CLI' not in os.environ: pathlib.Path('dist/benchmarks.json').write_text(json.dumps(result,indent=2)+'\n')
print('Passed Mach-O, FAT, PE, ELF, raw, CFG edges, nm symbols, decoder differential, malformed inputs and bounds');print(result)
