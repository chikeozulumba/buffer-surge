import json
import os
import time
from pathlib import Path

from surge_ml.storage import prune_models, remove_incomplete_downloads, report


def version(root: Path, name: str, age: int) -> None:
    d = root / name
    d.mkdir()
    meta = d / "meta.json"
    meta.write_text(json.dumps({"version": name}))
    t = time.time() - age
    os.utime(meta, (t, t))


def test_prune_keeps_the_newest_versions_and_always_the_current_one(tmp_path: Path):
    for i in range(6):
        version(tmp_path, f"v{i}", age=600 - i * 100)  # v0 oldest
    (tmp_path / "current").write_text("v0")  # rolled back to the oldest
    (tmp_path / "hf").mkdir()  # not a model: untouched
    removed = prune_models(tmp_path, keep=3)
    assert sorted(removed) == ["v1", "v2"]
    assert sorted(p.name for p in tmp_path.iterdir()) == ["current", "hf", "v0", "v3", "v4", "v5"]


def test_incomplete_downloads_are_removed(tmp_path: Path):
    blobs = tmp_path / "hub" / "models--BAAI--bge-m3" / "blobs"
    blobs.mkdir(parents=True)
    (blobs / "abc.incomplete").write_bytes(b"x" * 1000)
    (blobs / "def").write_bytes(b"y" * 10)
    assert remove_incomplete_downloads(tmp_path) == 1000
    assert [p.name for p in blobs.iterdir()] == ["def"]


def test_report_names_the_biggest_entries(tmp_path: Path):
    version(tmp_path, "v1", age=0)
    (tmp_path / "v1" / "day7_q1.txt").write_bytes(b"z" * 2_000_000)
    line = report(tmp_path)
    assert "GB free" in line and "v1 2 MB" in line
