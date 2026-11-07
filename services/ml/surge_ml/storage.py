"""Housekeeping for the /models volume: model versions, the Hugging Face
cache (BGE-M3 is about 2.3 GB) and a startup report of what uses the space.

The volume is small, so old model versions are pruned after each promotion
and half-finished downloads (from a restart mid-download) are removed.
"""

import logging
import shutil
from pathlib import Path

from surge_ml.models import CURRENT_FILE

log = logging.getLogger("surge_ml.storage")

KEEP_VERSIONS = 3
"""The current model plus the newest others, for rolling back."""


def model_versions(root: Path) -> list[Path]:
    """Saved model directories (each has a meta.json), oldest first."""
    if not root.is_dir():
        return []
    dirs = [d for d in root.iterdir() if d.is_dir() and (d / "meta.json").is_file()]
    return sorted(dirs, key=lambda d: (d / "meta.json").stat().st_mtime)


def prune_models(root: Path, keep: int = KEEP_VERSIONS) -> list[str]:
    """Delete all but the newest `keep` versions, never the current one. Returns what went."""
    pointer = root / CURRENT_FILE
    current = pointer.read_text().strip() if pointer.is_file() else None
    versions = model_versions(root)
    kept = {d.name for d in versions[-keep:]} | ({current} if current else set())
    removed = []
    for d in versions:
        if d.name not in kept:
            shutil.rmtree(d, ignore_errors=True)
            removed.append(d.name)
    if removed:
        log.info("pruned %d old model versions: %s", len(removed), ", ".join(removed))
    return removed


def remove_incomplete_downloads(hf_home: Path) -> int:
    """Partial Hugging Face blobs (*.incomplete) left by a restart mid-download."""
    if not hf_home.is_dir():
        return 0
    freed = 0
    for f in hf_home.rglob("*.incomplete"):
        try:
            freed += f.stat().st_size
            f.unlink()
        except OSError:
            continue
    if freed:
        log.info("removed %.0f MB of incomplete downloads", freed / 1e6)
    return freed


UNUSED_SUFFIXES = (".onnx", ".onnx_data")


def prune_hf_cache(hub: Path) -> int:
    """Free space in the Hugging Face cache: revisions no ref points to any more
    (an older model version), and ONNX weights this service never loads. Returns
    bytes freed."""
    if not hub.is_dir():
        return 0
    from huggingface_hub import scan_cache_dir

    info = scan_cache_dir(hub)
    freed = 0
    detached = [r.commit_hash for repo in info.repos for r in repo.revisions if not r.refs]
    if detached:
        strategy = info.delete_revisions(*detached)
        freed += strategy.expected_freed_size
        strategy.execute()
        info = scan_cache_dir(hub)
    # Other revisions (e.g. refs/pr/N, where transformers fetches a converted
    # model.safetensors): the model loads from the main snapshot, so drop the rest
    # and any blob only they use, wherever blobs are kept.
    for repo_dir in hub.glob("models--*"):
        main = repo_dir / "refs" / "main"
        snapshots = repo_dir / "snapshots"
        if not main.is_file() or not snapshots.is_dir():
            continue
        keep = main.read_text().strip()
        kept_blobs = {p.resolve() for p in (snapshots / keep).rglob("*") if p.is_symlink()}
        for snap in snapshots.iterdir():
            if snap.name == keep or not snap.is_dir():
                continue
            for link in snap.rglob("*"):
                try:
                    blob = link.resolve()
                    if link.is_symlink() and blob.is_file() and blob not in kept_blobs:
                        freed += blob.stat().st_size
                        blob.unlink()
                except OSError:
                    continue
            shutil.rmtree(snap, ignore_errors=True)
        for ref in (repo_dir / "refs").rglob("*"):
            if ref.is_file() and ref != main and ref.read_text().strip() != keep:
                ref.unlink(missing_ok=True)

    # ONNX weights: follow each snapshot link to its blob, wherever the cache keeps
    # blobs (per repo, or shared under hub/blobs), and remove both.
    for link in hub.glob("models--*/snapshots/*/**/*"):
        if not link.name.endswith(UNUSED_SUFFIXES):
            continue
        try:
            blob = link.resolve()
            if blob.is_file() and blob != link:
                freed += blob.stat().st_size
                blob.unlink()
            elif link.is_file() and not link.is_symlink():
                freed += link.stat().st_size
            link.unlink(missing_ok=True)
        except OSError:
            continue
    if freed:
        log.info("freed %.0f MB from the model cache", freed / 1e6)
    return freed


def size_of(path: Path) -> int:
    if path.is_file():
        return path.stat().st_size
    total = 0
    for f in path.rglob("*"):
        try:
            if f.is_file() and not f.is_symlink():
                total += f.stat().st_size
        except OSError:
            continue
    return total


def report(root: Path) -> str:
    """One line: free space, then the biggest things on the volume."""
    if not root.is_dir():
        return f"{root} missing"
    usage = shutil.disk_usage(root)
    entries = sorted(((size_of(p), p) for p in root.iterdir()), reverse=True)
    hub = root / "hf" / "hub"
    if hub.is_dir():
        entries += sorted(((size_of(p), p) for p in hub.iterdir()), reverse=True)
    top = ", ".join(f"{p.relative_to(root)} {s / 1e6:.0f} MB" for s, p in entries[:8])
    hf = root / "hf"
    if hf.is_dir():
        files = sorted(
            ((f.stat().st_size, f) for f in hf.rglob("*") if f.is_file() and not f.is_symlink()),
            reverse=True,
        )[:4]
        links = {
            link.resolve(): link.name
            for link in hf.glob("hub/models--*/snapshots/*/**/*")
            if link.is_symlink()
        }
        top += "; largest: " + ", ".join(
            f"{links.get(f.resolve(), f.name)} {size / 1e6:.0f} MB" for size, f in files
        )
    return (
        f"{root}: {usage.used / 1e9:.2f} of {usage.total / 1e9:.2f} GB used, "
        f"{usage.free / 1e9:.2f} GB free; {top}"
    )


def housekeeping(root: Path, hf_home: Path | None) -> None:
    """Run at startup: never fails the worker."""
    try:
        if hf_home:
            remove_incomplete_downloads(hf_home)
            prune_hf_cache(hf_home / "hub")
        prune_models(root)
        log.info("storage: %s", report(root))
    except OSError as err:
        log.warning("storage housekeeping failed: %s", err)
