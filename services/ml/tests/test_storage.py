import json
import os
import time
from pathlib import Path

from surge_ml.storage import prune_hf_cache, prune_models, remove_incomplete_downloads, report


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


def cached_file(repo: Path, rev: str, name: str, data: bytes) -> Path:
    """A file in the standard Hugging Face cache layout: a blob and a snapshot symlink."""
    blob = repo / "blobs" / f"{name.replace('/', '_')}-{rev}"
    blob.parent.mkdir(parents=True, exist_ok=True)
    blob.write_bytes(data)
    link = repo / "snapshots" / rev / name
    link.parent.mkdir(parents=True, exist_ok=True)
    link.symlink_to(os.path.relpath(blob, link.parent))
    return blob


def test_hf_cache_drops_onnx_weights_and_old_revisions(tmp_path: Path):
    hub = tmp_path / "hub"
    repo = hub / "models--BAAI--bge-m3"
    current, old = "a" * 40, "b" * 40
    (repo / "refs").mkdir(parents=True)
    (repo / "refs" / "main").write_text(current)
    keep = cached_file(repo, current, "pytorch_model.bin", b"w" * 3000)
    onnx = cached_file(repo, current, "onnx/model.onnx_data", b"o" * 2000)
    stale = cached_file(repo, old, "pytorch_model.bin", b"v" * 1000)

    assert prune_hf_cache(hub) == 3000
    assert keep.exists()
    assert not onnx.exists() and not stale.exists()
    assert not (repo / "snapshots" / current / "onnx" / "model.onnx_data").exists()
    assert (repo / "snapshots" / current / "pytorch_model.bin").exists()


def test_onnx_blobs_in_a_shared_blob_store_are_removed(tmp_path: Path):
    # Production's cache keeps blobs under hub/blobs, outside the repo folder.
    hub = tmp_path / "hub"
    repo = hub / "models--BAAI--bge-m3"
    rev = "c" * 40
    (repo / "refs").mkdir(parents=True)
    (repo / "refs" / "main").write_text(rev)
    shared = hub / "blobs"
    shared.mkdir()
    (shared / "w").write_bytes(b"w" * 300)
    (shared / "o").write_bytes(b"o" * 200)
    snap = repo / "snapshots" / rev
    (snap / "onnx").mkdir(parents=True)
    (snap / "pytorch_model.bin").symlink_to(os.path.relpath(shared / "w", snap))
    (snap / "onnx" / "model.onnx_data").symlink_to(os.path.relpath(shared / "o", snap / "onnx"))

    assert prune_hf_cache(hub) == 200
    assert (shared / "w").exists() and not (shared / "o").exists()
    assert (snap / "pytorch_model.bin").exists()


def test_other_revisions_and_their_blobs_are_removed(tmp_path: Path):
    hub = tmp_path / "hub"
    repo = hub / "models--BAAI--bge-m3"
    main, pr = "d" * 40, "e" * 40
    (repo / "refs" / "pr").mkdir(parents=True)
    (repo / "refs" / "main").write_text(main)
    (repo / "refs" / "pr" / "102").write_text(pr)  # where transformers found safetensors
    shared = hub / "blobs"
    shared.mkdir()
    for name, size in (("bin", 300), ("st", 300), ("cfg", 5)):
        (shared / name).write_bytes(b"x" * size)
    for rev, files in (
        (main, {"pytorch_model.bin": "bin", "config.json": "cfg"}),
        (pr, {"model.safetensors": "st", "config.json": "cfg"}),
    ):
        snap = repo / "snapshots" / rev
        snap.mkdir(parents=True)
        for fname, blob in files.items():
            (snap / fname).symlink_to(os.path.relpath(shared / blob, snap))

    assert prune_hf_cache(hub) == 300
    assert not (shared / "st").exists()
    assert (shared / "bin").exists() and (shared / "cfg").exists()  # shared with main: kept
    assert not (repo / "snapshots" / pr).exists() and not (repo / "refs" / "pr" / "102").exists()
