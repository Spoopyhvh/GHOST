"""Verify shrinking and deduplication with a controlled arithmetic discrepancy."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

from titan_failure_record import preserve

with tempfile.TemporaryDirectory() as path:
    work = Path(path)
    os.environ["GHOST_SEMANTIC_FAILURES"] = str(work / "failures")
    source = work / "original.c"
    source.write_text("unsigned long long sum(unsigned long long a,unsigned long long b){return a+b;}\n")
    obj = work / "original.o"
    subprocess.run(["clang", "-c", source, "-o", obj], check=True)
    harness = work / "check.c"
    harness.write_text('#include <stdio.h>\nint main(void){unsigned long long a,b;'
                       'if(scanf("%llx %llx",&a,&b)!=2)return 1;'
                       'printf("%llx %llx\\n",a+b,(a+b)^((a&8)!=0));}\n')
    subprocess.run(["clang", harness, obj, "-o", work / "check"], check=True)
    row = dict(name="sum", classification="incorrect", architecture="arm64", optimization="O1",
               inputs=[15, 9], expected=24, original=24, reconstructed=25, instructionSHA256="test")
    def run():
        return preserve(row, source, harness, obj, work / "check", "clang", lambda _, a, b: a+b)
    location = Path(run())
    assert location == Path(run())
    record = json.loads((location / "failure.json").read_text())
    assert record["minimizedInputs"] == [8, 0] and record["replay"] == {"expected": 8, "actual": [8, 9]}
    assert (location / "original.o").read_bytes() == obj.read_bytes()
print("Passed input minimization, native replay, atomic record publication and repeat deduplication")
