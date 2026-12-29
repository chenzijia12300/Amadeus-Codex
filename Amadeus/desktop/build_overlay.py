"""Build the distributable Windows launcher using only Python's standard library.

Only the explicit application source allowlist is embedded. Never embed files from
the user's original EXE, the full desktop build, runtime caches or user profiles.
"""
import argparse
import hashlib
import os
from pathlib import Path
import subprocess
import sys
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

import prepare_ui

HERE = Path(__file__).resolve().parent
APP = HERE.parent
ROOT = APP.parent
sys.path.insert(0, str(ROOT / "tools"))
from restore_assets import EXE_SHA256, PACKAGE_ENTRIES, validate_name

BUILD = HERE / "build/overlay"
PYTHON = ("server.py", "desktop/engine.py", "core/brain.py", "core/memory_worker.py",
          "core/performance.py", "core/studio.py", "core/voice.py", "core/voice_worker.py",
          "core/codex_activity.py", "core/codex_client.py")
WEB = ("app.js", "audio.js", "camera.js", "captions.js", "index.html", "style.css")
# Verified location of the ZIP stream in the pinned v1.0.1 PE resource.
ZIP_OFFSET, ZIP_LENGTH = 21700, 1945686081


def overlay():
    for name in PYTHON:
        yield "Amadeus/" + name, (APP / name).read_bytes()
    for name in WEB:
        path = APP / "web" / name
        if name == "index.html":
            html = prepare_ui.html_source(path.read_text(encoding="utf-8-sig"))
            html = prepare_ui.replace_html(html, "%LOCALAPPDATA%/Amadeus/api.json",
                                           "%LOCALAPPDATA%/Amadeus-Codex/api.json")
            yield "Display/web/" + name, html.encode("utf-8")
        else:
            yield "Display/web/" + name, path.read_bytes()


def build(original):
    BUILD.mkdir(exist_ok=True, parents=True)
    files = dict(overlay())
    refs = ["Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll"]
    with original.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != EXE_SHA256:
            raise ValueError("Expected the original Amadeus v1.0.1 Windows x64 EXE.")
        with ZipFile(f) as package:
            if len(package.infolist()) != PACKAGE_ENTRIES or min(
                    item.header_offset for item in package.infolist()) != ZIP_OFFSET:
                raise ValueError("Unexpected package layout")
            for name in refs:
                # Compile-time references only. No SDK binaries in the release.
                (BUILD / name).write_bytes(package.read("WebView2/" + name))
            index = [(item.file_size, item.filename) for item in package.infolist()
                     if item.filename not in files]
    index.extend((len(data), name) for name, data in files.items())
    for _, name in index:
        validate_name(name)
    if len({name.casefold() for _, name in index}) != len(index):
        raise ValueError("Duplicate entry")
    listing = "".join(f"{size}\t{name}\r\n" for size, name in index).encode("utf-8")
    index_hash = hashlib.sha256(listing).hexdigest()
    patch = BUILD / "overlay.zip"
    with ZipFile(patch, "w") as out:
        for name, data in files.items():
            out.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED, compresslevel=9)
    digest = hashlib.sha256(patch.read_bytes()).hexdigest()
    identity = hashlib.sha256((EXE_SHA256 + digest).encode()).hexdigest()[:14]
    (BUILD / "Package.cs").write_text(f"""static class Package {{
    public const string Id="{identity}", Hash="{digest}", IndexHash="{index_hash}";
    public const string OriginalHash="{EXE_SHA256}";
    public const long OriginalSize={original.stat().st_size}, ZipOffset={ZIP_OFFSET}, ZipLength={ZIP_LENGTH};
    public const int FileCount={len(index)};
}}""", encoding="ascii")
    csc = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    exe = BUILD / "Amadeus-Codex.exe"
    subprocess.run([csc, "/nologo", "/target:winexe", "/platform:x64", "/optimize+", "/codepage:65001",
                    "/define:CODEX_PATCH", "/r:System.IO.Compression.dll",
                    "/r:System.Drawing.dll", "/r:System.Windows.Forms.dll",
                    *["/r:" + name for name in refs], "/resource:overlay.zip,Amadeus.package",
                    "/win32manifest:" + str(HERE / "app.manifest"), "/out:" + exe.name,
                    "Package.cs", HERE / "Program.cs", HERE / "Overlay.cs", HERE / "DesktopWindow.cs",
                    HERE / "DesktopChecks.cs"], cwd=BUILD, check=True)
    with ZipFile(exe) as compiled:
        if compiled.namelist() != list(files) or any(compiled.read(n) != b for n, b in files.items()):
            raise ValueError("Unexpected embedded content")
    print(f"Verified {len(files)} application files, {len(index)} after local installation: {exe}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("original", type=Path, help="Path to the unmodified v1.0.1 Windows EXE")
    build(parser.parse_args().original.resolve(strict=True))
