#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Package the agentprof skill: its workflows, SQL modules, report tool and Trace Processor launcher."""

import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import runpy
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import tomllib
import zipfile

ROOT = Path(__file__).resolve().parents[2]
CHECKOUT = ROOT / "third_party/src/perfetto"
SKILL = "agentprof"
SKILL_SOURCE = ROOT / "ai/skills/agentprof"
WRAPPER = CHECKOUT / "tools/trace_processor"
OVERLAY = ROOT / "ai/skills/dev.agentprof/workflows/agentprof"
PYTORCH_OVERLAY = ROOT / "ai/skills/org.pytorch/workflows/pytorch"
STDLIB = ROOT / "stdlib"
ARCHIVE = "agentprof-ai-skill.zip"
PROVENANCE = "AGENTPROF_RELEASE.json"
REPORT_TOOL = ROOT / "artifacts/report/agentprof-report.mjs"
DRIVE_TOOL = ROOT / "artifacts/report/agentprof-drive.mjs"
UI_TOOL = ROOT / "artifacts/report/agentprof-ui.mjs"


def workflow_overlays():
    return (
        ("agentprof", OVERLAY),
        ("pytorch", PYTORCH_OVERLAY),
    )


def stdlib_packages():
    return (
        ("workflows/agentprof/stdlib/dev", STDLIB / "dev"),
        ("workflows/pytorch/stdlib/org", STDLIB / "org"),
    )


def assemble(destination, report_tool=REPORT_TOOL, drive_tool=DRIVE_TOOL, ui_tool=UI_TOOL):
    """Write the skill to destination/agentprof, with Perfetto's own bundler."""
    with tempfile.TemporaryDirectory(prefix="agentprof-ai-source-") as temporary:
        source = Path(temporary)
        shutil.copytree(SKILL_SOURCE, source, dirs_exist_ok=True)
        (source / "infra-references").mkdir()
        shutil.copy(CHECKOUT / "ai/skills/perfetto/infra-references/querying.md", source / "infra-references")
        for domain, overlay in workflow_overlays():
            shutil.copytree(overlay, source / "workflows" / domain)
        for prefix, package in stdlib_packages():
            shutil.copytree(package, source / prefix)
        subprocess.run([sys.executable, str(CHECKOUT / "tools/gen_skill_bundle.py"), "--skill", str(source),
                        "--adapter", str(source / "environment-references/cli.md"), "--out", str(destination)],
                       check=True, stdout=subprocess.DEVNULL)
    skill = destination / SKILL
    (skill / "bin").mkdir()
    for tool, name in ((WRAPPER, "trace_processor"), (report_tool, "agentprof-report.mjs"), (drive_tool, "agentprof-drive.mjs"),
                       (ui_tool, "agentprof-ui.mjs")):
        shutil.copyfile(tool, skill / "bin" / name)
        (skill / "bin" / name).chmod(0o755)
    return skill


def perfetto_release():
    return json.loads((CHECKOUT / "ai/extensions/claude-code/plugin.json").read_text())["version"]


def digest(data):
    return hashlib.sha256(data).hexdigest()


def wrapper_manifest(wrapper):
    return runpy.run_path(str(wrapper))["TRACE_PROCESSOR_SHELL_MANIFEST"]


def provenance(revision, epoch, wrapper, perfetto_version):
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("revision must be a full lowercase 40-character commit SHA")
    if epoch < 0:
        raise ValueError("epoch must be nonnegative")
    manifest = wrapper_manifest(wrapper)
    if perfetto_version != perfetto_release() or any(f"/{perfetto_version}/" not in item["url"] for item in manifest):
        raise ValueError("Perfetto manifests and bundled runtime version disagree")
    return {
        "agentprof_revision": revision,
        "agentprof_version": json.loads((ROOT / "package.json").read_text())["version"],
        "perfetto_pin": tomllib.loads((ROOT / "third_party/perfetto.toml").read_text())["perfetto"]["pin"],
        "perfetto_version": perfetto_version,
        "build_epoch": epoch,
        "trace_processor_wrapper_sha256": digest(wrapper.read_bytes()),
        "trace_processor_prebuilts": manifest,
    }


def write_archive(skill, archive, metadata):
    timestamp = time.gmtime(max(315532800, metadata["build_epoch"]))[:6]
    if timestamp[0] > 2107:
        raise ValueError("epoch exceeds ZIP's timestamp range")
    (skill / "LICENSE").write_bytes((ROOT / "LICENSE").read_bytes())
    (skill / PROVENANCE).write_text(json.dumps(metadata, indent=2, sort_keys=True) + "\n")
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as output:
        for path in sorted(skill.rglob("*")):
            if path.is_symlink():
                raise ValueError(f"unexpected symlink in assembled skill: {path.name}")
            if not path.is_file():
                continue
            mode = 0o755 if path.stat().st_mode & 0o111 else 0o644
            info = zipfile.ZipInfo(f"{SKILL}/" + path.relative_to(skill).as_posix(), timestamp)
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | mode) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            output.writestr(info, path.read_bytes(), compresslevel=9)
    checksum = digest(archive.read_bytes())
    archive.with_suffix(".zip.sha256").write_text(f"{checksum}  {archive.name}\n")
    return checksum


def render_workflow_source(source, relative, domain="agentprof"):
    """Expected packaged bytes for an overlay workflow file after RFC-0052 rendering."""
    if source.suffix != ".md":
        return source.read_bytes()
    text = source.read_text(encoding="utf-8")
    if not text.startswith("---\n"):
        return text.encode("utf-8")
    end = text.find("\n---\n", 4)
    if end == -1:
        raise ValueError(f"unterminated frontmatter: {relative}")
    frontmatter = text[4:end]
    body = text[end + 5:]
    related = re.findall(r"(?m)^\s*-\s*path:\s*(\S+)\s*\n\s*when:\s*(.+?)\s*$", frontmatter)
    if not related:
        return body.encode("utf-8")
    parent = relative.parent.as_posix()
    prefix = f"workflows/{domain}/{parent}/" if parent != "." else f"workflows/{domain}/"
    lines = [
        f"- {when}: [{PurePosixPath(path).name}]($SKILL_ROOT/{prefix}{path})\n"
        for path, when in related
    ]
    return (body.rstrip("\n") + "\n\n## Related workflows\n\n" + "".join(lines)).encode("utf-8")


def extract_verified(archive, destination):
    expected = archive.with_suffix(".zip.sha256").read_text().strip()
    if expected != f"{digest(archive.read_bytes())}  {archive.name}":
        raise ValueError("archive checksum mismatch")
    with zipfile.ZipFile(archive) as bundle:
        seen = set()
        for info in bundle.infolist():
            path = PurePosixPath(info.filename)
            mode = info.external_attr >> 16
            if (path.is_absolute() or ".." in path.parts or "\\" in info.filename
                    or not path.parts or path.parts[0] != SKILL
                    or path.as_posix() != info.filename or info.filename in seen
                    or not stat.S_ISREG(mode) or stat.S_IMODE(mode) not in (0o644, 0o755)):
                raise ValueError(f"unsafe or duplicate ZIP entry: {info.filename}")
            seen.add(info.filename)
            target = destination.joinpath(*path.parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(bundle.read(info))
            target.chmod(mode & 0o777)
    skill = destination / SKILL
    metadata = json.loads((skill / PROVENANCE).read_text())
    if (skill / "SKILL-template.md").exists() or not (skill / "SKILL.md").is_file():
        raise ValueError("expected one assembled skill, not a source template")
    router = (skill / "SKILL.md").read_text()
    if not router.startswith(f"---\nname: {SKILL}\n"):
        raise ValueError("invalid skill identity")
    if (skill / "LICENSE").read_bytes() != (ROOT / "LICENSE").read_bytes():
        raise ValueError("license mismatch")
    wrapper = skill / "bin/trace_processor"
    if (wrapper.read_bytes() != WRAPPER.read_bytes()
            or not wrapper.stat().st_mode & stat.S_IXUSR):
        raise ValueError("bundled wrapper must be upstream-identical and executable")
    expected_metadata = provenance(metadata["agentprof_revision"], metadata["build_epoch"],
                                   wrapper, metadata["perfetto_version"])
    if metadata != expected_metadata:
        raise ValueError("release provenance mismatch")
    for domain, overlay in workflow_overlays():
        for source in sorted(overlay.rglob("*")):
            if not source.is_file():
                continue
            relative = source.relative_to(overlay)
            packaged = skill / f"workflows/{domain}" / relative
            expected_bytes = render_workflow_source(source, relative, domain=domain)
            if not packaged.is_file() or packaged.read_bytes() != expected_bytes:
                raise ValueError(f"workflow export mismatch: {domain}/{relative}")
            if source.suffix == ".md":
                if f"$SKILL_ROOT/workflows/{domain}/{relative.as_posix()}" not in router:
                    raise ValueError(f"missing workflow route: {domain}/{relative}")
                for target in re.findall(r"\$SKILL_ROOT/([\w./-]+)", packaged.read_text(encoding="utf-8")):
                    if not ((skill / target).is_file() or (skill / target).is_dir()):
                        raise ValueError(f"missing workflow resource: {target}")
    for dest_prefix, src_root in stdlib_packages():
        for source in sorted(src_root.rglob("*.sql")):
            relative = source.relative_to(src_root)
            packaged = skill / dest_prefix / relative
            if not packaged.is_file() or packaged.read_bytes() != source.read_bytes():
                raise ValueError(f"stdlib export mismatch: {dest_prefix}/{relative}")
    return skill, metadata


def verify_runtime(skill, metadata):
    wrapper = skill / "bin/trace_processor"
    module = runpy.run_path(str(wrapper))
    manifest = module["TRACE_PROCESSOR_SHELL_MANIFEST"]
    entry = next(item for item in manifest if item.get("platform") == sys.platform.lower()
                 and platform.machine().lower() in item.get("machine", []))
    # Independently hash the cache entry before executing it; the upstream
    # launcher trusts SHA-named files already present in its cache.
    native = Path(module["get_perfetto_prebuilt"](manifest))
    if digest(native.read_bytes()) != entry["sha256"]:
        raise ValueError("cached Trace Processor does not match the bundled manifest")
    version = subprocess.check_output([str(wrapper), "--version"], text=True, timeout=60).strip()
    if re.findall(r"\bv\d+(?:\.\d+)+\b", version) != [metadata["perfetto_version"]]:
        raise ValueError(f"native Trace Processor version disagrees with {metadata['perfetto_version']}: {version}")
    subprocess.run([str(wrapper), "query", "--help"], check=True, capture_output=True, timeout=60)
    env = {**os.environ, "PERFETTO_TRACE_PROCESSOR": str(wrapper), "AGENTPROF_SKILL_ROOT": str(skill)}
    subprocess.run([sys.executable, str(ROOT / "tools/test_skills_sql.py")], env=env, check=True, timeout=300)
    with tempfile.TemporaryDirectory(prefix="ap-ai-") as temporary:
        trace = Path(temporary) / "empty.json"
        trace.write_text('{"traceEvents": []}')
        # The command that SKILL.md tells agents to run. Two agents must get different sessions.
        start = re.search(r"^trace_processor server unix (?:.*\\\n)*.*$", (skill / "SKILL.md").read_text(), re.M)
        if start is None:
            raise ValueError("SKILL.md does not say how to load a trace")
        env = {**os.environ, "SKILL_ROOT": str(skill), "PATH": f"{wrapper.parent}{os.pathsep}{os.environ['PATH']}"}
        sessions = []
        try:
            for _ in range(2):
                # In a file, because the session keeps a pipe open.
                log = Path(temporary) / "server.log"
                with log.open("w") as output:
                    subprocess.run(["sh", "-c", start[0].replace("TRACE_FILE", str(trace))], env=env, check=True,
                                   stdin=subprocess.DEVNULL, stdout=output, stderr=output, timeout=60)
                sessions += re.findall(r"\bsession=(\S+)", log.read_text())
            if len(set(sessions)) != 2:
                raise RuntimeError(f"expected two sessions with different names: {sessions}")
            for session in sessions:
                subprocess.run([str(wrapper), "query", "--remote", session,
                                "INCLUDE PERFETTO MODULE dev.agentprof.captures; "
                                "INCLUDE PERFETTO MODULE dev.agentprof.activity; "
                                "INCLUDE PERFETTO MODULE dev.agentprof.turns; "
                                "INCLUDE PERFETTO MODULE org.pytorch.spans; "
                                "SELECT * FROM dev_agentprof_inventory; "
                                "SELECT * FROM org_pytorch_spans;"],
                               check=True, capture_output=True, timeout=60)
        finally:
            for session in sessions:
                subprocess.run([str(wrapper), "server", "kill", session], capture_output=True, timeout=60)
    return {"native_version": version, "native_sha256": entry["sha256"],
            "platform": entry["arch"], "packaged_sql_tests": True, "warm_session": True}


def build(out, revision, epoch, verify=False, report_tool=REPORT_TOOL, drive_tool=DRIVE_TOOL, ui_tool=UI_TOOL):
    for required in (report_tool, drive_tool, ui_tool):
        if not required.is_file():
            raise ValueError(f"{required} is missing: run python3 tools/perfetto build-report")
    out.mkdir(parents=True, exist_ok=True)
    (out / "agentprof-ai-skill.verification.json").unlink(missing_ok=True)
    with tempfile.TemporaryDirectory(prefix="agentprof-ai-build-") as temporary:
        skill = assemble(Path(temporary), report_tool, drive_tool, ui_tool)
        metadata = provenance(revision, epoch, skill / "bin/trace_processor", perfetto_release())
        archive = out / ARCHIVE
        checksum = write_archive(skill, archive, metadata)
        (out / "agentprof-ai-skill.provenance.json").write_text(json.dumps(metadata, indent=2, sort_keys=True) + "\n")
    with tempfile.TemporaryDirectory(prefix="agentprof-ai-check-") as temporary:
        skill, metadata = extract_verified(archive, Path(temporary))
        if verify:
            runtime = verify_runtime(skill, metadata)
            report = {"archive_sha256": checksum, "runtime": runtime}
            (out / "agentprof-ai-skill.verification.json").write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print(f"Built {archive} ({checksum})")
    return archive


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "artifacts/ai-release")
    parser.add_argument("--revision", required=True, help="full AgentProf source commit SHA")
    parser.add_argument("--epoch", required=True, type=int, help="source commit Unix timestamp (SOURCE_DATE_EPOCH)")
    parser.add_argument("--verify", action="store_true", help="verify the exact packaged runtime (may download its pinned prebuilt)")
    args = parser.parse_args()
    build(args.out, args.revision, args.epoch, args.verify)


if __name__ == "__main__":
    main()
