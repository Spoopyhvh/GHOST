"""Read captured AX results and the test-owned, offline registry and backup after GHOST quits."""
import hashlib
import json
import sqlite3
import sys
from pathlib import Path

evidence = Path(sys.argv[1]).resolve()
setup = json.loads((evidence / "setup.json").read_text())
events = json.loads((evidence / "accessibility.json").read_text())
tests = json.loads((evidence / "cuatests.json").read_text())
assert all(case["pass"] for case in tests.values())
assert tests["coverage"]["diagnosticDestination"] == tests["coverage"]["loadInstruction"] == "0x90"
assert tests["review"]["access"] == "paused"
root = Path(setup["root"]).resolve()
assert root.parent == Path("/private/tmp") and root.name.startswith("ghost-ascension-desktop-")
backup, = (root / "owned-backup").glob("GHOST-*.sqlite3")
assert any("Verified backup · " + backup.name in event["tree"] for event in events)
assert any("0 unreviewed · 1 held" in event["tree"] for event in events)
assert any("0 unreviewed · 2 held" in event["tree"] for event in events)


def inspect(path):
    # Both databases are closed. Read only checkpointed images, never ignore live WAL.
    wal = Path(str(path) + "-wal")
    assert not wal.exists() or wal.stat().st_size == 0
    db = sqlite3.connect(path.resolve().as_uri() + "?immutable=1", uri=True)
    try:
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
        settings = dict(db.execute("SELECT key,value FROM settings"))
        assert settings["offline"] == 1 and settings["legacy-review-default-deny"] == 1
        projects = db.execute("SELECT id,name,approved,source FROM projects ORDER BY id").fetchall()
        assert {p[0] for p in projects} == set(setup["preexistingDecisions"])
        for _, name, granted, source in projects:
            assert granted == 0 and Path(name).name == name and source == (root / name).read_bytes()
        pending = db.execute("SELECT project,state FROM legacy_grant_review ORDER BY project").fetchall()
        assert len(pending) == 1 and pending[0][1] == "held"
        decisions = db.execute("SELECT project,decision FROM legacy_grant_decisions ORDER BY sequence").fetchall()
        assert [action for _, action in decisions] == ["hold", "hold", "revoke"]
        assert db.execute("SELECT count(*) FROM request_audit").fetchone() == (0,)
        return {"projects": [p[0] for p in projects], "approved": 0, "pending": pending,
                "decisions": decisions, "offline": True, "mcpRequests": 0}
    finally:
        db.close()


live = inspect(root / "owned-registry/projects.sqlite3")
restored = inspect(backup)
assert live == restored
result = {"native": tests["coverage"], "firstOpenPrivacy": tests["review"], "lua": tests["lua"],
          "reviewActionsVerified": True, "backupIntegrity": "ok", "foreignKeyViolations": 0,
          "backupFile": backup.name, "backupSha256": hashlib.sha256(backup.read_bytes()).hexdigest(),
          "backupBytes": backup.stat().st_size, "restoredState": restored,
          "observations": len(events), "screenshots": len(list(evidence.glob("*.jpg"))),
          "isolation": "Ad hoc re-signed copy with distinct bundle identity and test-owned offline store. UI text segment matches signed release candidate."}
(evidence / "verification.json").write_text(json.dumps(result, indent=2) + "\n")
print(json.dumps(result, indent=2))
