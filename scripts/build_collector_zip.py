#!/usr/bin/env python3
"""Build the Mag3Lab Collector ZIP for Windows VPS installs.

Outputs:
  downloads/mag3lab-collector.zip
  downloads/mag3lab-collector.zip.sha256
  apps/web/public/downloads/mag3lab-collector.zip (served by the web app)

ZIP layout (extract anywhere; install-collector.ps1 sits at the top):
  mag3lab-collector/
    README.md
    requirements.txt
    pyproject.toml
    install-collector.ps1
    uninstall-collector.ps1
    build-exe.ps1
    run-collector.bat
    pair-collector.bat
    doctor-collector.bat
    mag3lab_collector/*.py

Deterministic timestamps and sorted entries keep the hash stable for identical sources.
"""

from __future__ import annotations

import hashlib
import shutil
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
COLLECTOR = ROOT / "collector"
ZIP_PREFIX = "mag3lab-collector/"
FIXED_DATE = (2026, 12, 19, 0, 0, 0)


def add_file(zf: zipfile.ZipFile, src: Path, arcname: str) -> None:
    info = zipfile.ZipInfo(ZIP_PREFIX + arcname, date_time=FIXED_DATE)
    info.compress_type = zipfile.ZIP_DEFLATED
    info.external_attr = 0o644 << 16
    info.create_system = 3
    zf.writestr(info, src.read_bytes())


def build() -> Path:
    outputs = [
        ROOT / "downloads" / "mag3lab-collector.zip",
        ROOT / "apps" / "web" / "public" / "downloads" / "mag3lab-collector.zip",
    ]
    primary = outputs[0]
    primary.parent.mkdir(parents=True, exist_ok=True)
    outputs[1].parent.mkdir(parents=True, exist_ok=True)

    entries: list[tuple[Path, str]] = [
        (COLLECTOR / "README.md", "README.md"),
        (COLLECTOR / "requirements.txt", "requirements.txt"),
        (COLLECTOR / "pyproject.toml", "pyproject.toml"),
    ]
    windows = COLLECTOR / "windows"
    for name in [
        "install-collector.ps1",
        "uninstall-collector.ps1",
        "build-exe.ps1",
        "run-collector.bat",
        "pair-collector.bat",
        "doctor-collector.bat",
    ]:
        entries.append((windows / name, name))
    package_dir = COLLECTOR / "mag3lab_collector"
    for path in sorted(package_dir.glob("*.py")):
        entries.append((path, f"mag3lab_collector/{path.name}"))

    missing = [str(src) for src, _ in entries if not src.exists()]
    if missing:
        raise SystemExit("Missing collector source files:\n" + "\n".join(missing))

    with zipfile.ZipFile(primary, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for src, arc in sorted(entries, key=lambda item: item[1]):
            add_file(zf, src, arc)

    # Verify the archive lists cleanly before copying it to the web app.
    with zipfile.ZipFile(primary, "r") as zf:
        bad = zf.testzip()
        if bad is not None:
            raise SystemExit(f"Corrupt ZIP entry: {bad}")
        names = zf.namelist()

    shutil.copy2(primary, outputs[1])
    digest = hashlib.sha256(primary.read_bytes()).hexdigest()
    (primary.parent / "mag3lab-collector.zip.sha256").write_text(
        f"{digest}  mag3lab-collector.zip\n", encoding="utf-8"
    )

    print(f"Built {primary} ({primary.stat().st_size} bytes)")
    print(f"Copied to {outputs[1]}")
    print(f"SHA-256 {digest}")
    print("Entries:")
    for name in names:
        print("  " + name)
    return primary


if __name__ == "__main__":
    try:
        build()
    except Exception as exc:  # pragma: no cover
        print(f"ZIP build failed: {exc}", file=sys.stderr)
        raise
