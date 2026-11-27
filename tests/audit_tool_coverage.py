"""Join live SDK audit logs with the per-tool malformed-input and project matrix."""
import argparse
import json
from pathlib import Path


def deliveries(path):
    observed = set()
    for line in path.read_text().splitlines():
        if line.startswith('{"time"'):
            event = json.loads(line)
            if event.get("status") == "ok":
                observed.add("ghost_" + event["tool"])
    return observed


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("logs", type=Path)
    folder = parser.parse_args().logs
    matrix = json.loads((folder / "mcp-matrix.json").read_text())
    stdio = deliveries(folder / "candidate-regression.log")
    http = deliveries(folder / "candidate-http.log")
    opt_in = (folder / "http-writes.log").read_text()
    checked_writes = {"ghost_" + name for name in
                      ("add_comment", "create_bookmark", "rename_function", "assign_type", "set_function_signature")}
    assert "PASS authenticated HTTP tested all five writes" in opt_in
    for row in matrix["rows"]:
        name = row["name"]
        assert row["rejectedInvalid"] and name in stdio, name
        assert name in http if row["readOnly"] else name in checked_writes, name
        row["stdioDelivery"] = "candidate-regression.log"
        row["httpDelivery"] = "candidate-http.log" if row["readOnly"] else "http-writes.log"
    print(json.dumps(matrix, indent=2))
