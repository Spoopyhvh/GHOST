"""An independently altered owned fixture must be refused before compile or launch."""
import runpy
from pathlib import Path
import tempfile
from unittest.mock import patch

root = Path(__file__).resolve().parents[1]
fixture = runpy.run_path(str(root / "Sources/GhostTrace/fixture.py"))
with tempfile.TemporaryDirectory(prefix="ghost-debug-admission-") as directory:
    path = Path(directory) / "debug_lab.c"
    path.write_bytes(fixture["SOURCE"].read_bytes() + b"\n")
    with patch.dict(fixture["verify_fixture"].__globals__, {"SOURCE": path}), patch("subprocess.run") as run:
        try:
            fixture["verify_fixture"]()
        except ValueError as error:
            assert "approved source" in str(error)
        else:
            raise AssertionError("Expected a source identity error")
        run.assert_not_called()
print("PASS altered debugger fixture rejected before compiler or debugger startup")
