"""Measure a repeated local import including process startup and SQLite access."""
import json, os, pathlib, statistics, subprocess, tempfile, time
def measure():
    with tempfile.TemporaryDirectory() as temp:
        path=pathlib.Path(temp)/"code.bin"
        path.write_bytes(bytes.fromhex("1f2003d5")*8192)
        env=dict(os.environ,GHOST_STORE=temp)
        samples=[]
        for _ in range(6):
            start=time.perf_counter()
            subprocess.run(["dist/ghost-project","save",path,"arm64"],check=True,env=env,capture_output=True)
            samples.append(round(1000*(time.perf_counter()-start),2))
        return dict(instructions=8192,first_ms=samples[0],repeat_median_ms=statistics.median(samples[1:]),samples_ms=samples)
if __name__=="__main__":print(json.dumps(measure(),indent=2))
