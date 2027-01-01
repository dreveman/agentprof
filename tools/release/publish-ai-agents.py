#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Make the content of the ai-agents branch, from which agents install the released skill.

It has one plugin with the skill, for Antigravity, Claude Code, Codex and Muse. For Pi, which can
only install one branch of a repository, it is a package with the skill and the recorder.
"""

import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
BRANCH = "ai-agents"
PLUGIN = "agentprof-skill"
SKILLS = f"plugins/{PLUGIN}/skills"
MANIFEST = f"plugins/{PLUGIN}/.claude-plugin/plugin.json"
# The recorder for Pi, and what it shares with the other recorders.
RECORDER = ("packages/pi-tracing", "packages/agent-tracing")
README = """# Agent Profiler for coding agents

This branch is generated from release {version} ([`{short}`]({url}/commit/{revision})).
Don't edit it: change the files on the [main branch]({url}) instead. The
[installation instructions]({url}#ai-analysis-skills) are there too.

- `{skills}/agentprof/`: the skill that analyzes recordings
- `packages/`: the recorder for Pi
"""


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2) + "\n")


def version_key(version):
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError(f"expected a version such as 0.3.0, not {version}")
    return tuple(map(int, version.split(".")))


def build_tree(archive, version, out):
    version_key(version)
    with zipfile.ZipFile(archive) as bundle:
        for info in bundle.infolist():
            path = out / SKILLS / info.filename
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(bundle.read(info))
            path.chmod((info.external_attr >> 16) & 0o777)
    skill = out / SKILLS / "agentprof"
    release = json.loads((skill / "AGENTPROF_RELEASE.json").read_text())
    repository = json.loads((ROOT / "packages/claude-tracing/.claude-plugin/plugin.json").read_text())["repository"]
    plugin = {"name": PLUGIN, "version": version,
              "description": "Analyze recordings of coding agents and PyTorch workloads",
              "author": {"name": "Agent Profiler"}, "homepage": "https://ui.agentprof.dev",
              "repository": repository, "license": "Apache-2.0"}
    write_json(out / MANIFEST, plugin)
    write_json(out / f"plugins/{PLUGIN}/.codex-plugin/plugin.json", plugin)
    write_json(out / f"plugins/{PLUGIN}/.antigravity-plugin/plugin.json", {
        "$schema": "https://antigravity.google/schemas/v1/plugin.json",
        **plugin,
        "displayName": "Agent Profiler Skill",
        "logo": "assets/logo.svg",
        "keywords": ["profiler", "perfetto", "tracing", "performance", "agentprof"],
        "category": "developer-tools",
        "suggestedPrompts": [
            "Analyze this .pftrace recording and summarize the main bottlenecks",
            "Compare two Agent Profiler traces and explain the regressions",
        ],
    })
    logo_dst = out / f"plugins/{PLUGIN}/assets/logo.svg"
    logo_dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(ROOT / "packages/agy-tracing/assets/logo.svg", logo_dst)
    # Muse can't follow the link from the main branch's marketplace, and adds this one.
    write_json(out / ".claude-plugin/marketplace.json", {
        "name": "agentprof", "owner": {"name": "Agent Profiler"},
        "plugins": [{"name": PLUGIN, "source": f"./plugins/{PLUGIN}", "description": plugin["description"]}]})
    for package in RECORDER:
        shutil.copytree(ROOT / package, out / package,
                        ignore=shutil.ignore_patterns("node_modules", "*.test.ts", "tsconfig.json"))
    recorder = json.loads((ROOT / "package.json").read_text())["pi"]
    write_json(out / "package.json", {"name": "agentprof", "version": version, "license": "Apache-2.0",
                                      "private": True, "pi": {**recorder, "skills": [f"./{SKILLS}"]}})
    shutil.copy(ROOT / "LICENSE", out)
    (out / "README.md").write_text(README.format(
        version=version, url=repository, revision=release["agentprof_revision"],
        short=release["agentprof_revision"][:7], skills=SKILLS))


def publish(tree, version, remote):
    """Commit the tree on top of the remote branch. Returns whether anything changed."""
    with tempfile.TemporaryDirectory(prefix="agentprof-ai-agents-") as temporary:
        checkout = Path(temporary)

        def git(*args, check=True):
            return subprocess.run(["git", *args], cwd=checkout, check=check, stdout=subprocess.PIPE, text=True)

        git("init", "--quiet", "--initial-branch", BRANCH)
        # Tells a missing branch from a failed connection.
        if git("ls-remote", "--heads", remote, f"refs/heads/{BRANCH}").stdout:
            git("fetch", "--quiet", "--depth=1", remote, BRANCH)
            git("reset", "--quiet", "--hard", "FETCH_HEAD")
            published = json.loads((checkout / MANIFEST).read_text())["version"]
            if version_key(published) > version_key(version):
                raise ValueError(f"{BRANCH} already has the newer version {published}")
            git("rm", "-r", "--quiet", ".")
        shutil.copytree(tree, checkout, dirs_exist_ok=True)
        git("add", "--all", "--force")
        if git("diff", "--cached", "--quiet", check=False).returncode == 0:
            return False
        git("-c", "user.name=github-actions[bot]",
            "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
            "commit", "--quiet", "-m", f"Agent Profiler {version}")
        git("push", "--quiet", remote, f"HEAD:refs/heads/{BRANCH}")
        return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zip", type=Path, default=ROOT / "artifacts/ai-release/agentprof-ai-skill.zip")
    parser.add_argument("--version", required=True, help="release version, such as 0.3.0")
    parser.add_argument("--out", type=Path, default=ROOT / "artifacts/ai-agents", help="replaced if it exists")
    parser.add_argument("--push", metavar="REMOTE", help=f"commit the result to the {BRANCH} branch of this repository")
    args = parser.parse_args()
    shutil.rmtree(args.out, ignore_errors=True)
    build_tree(args.zip, args.version, args.out)
    print(f"Wrote {args.out}")
    if args.push:
        changed = publish(args.out, args.version, args.push)
        print(f"{BRANCH}: {'published' if changed else 'already has'} {args.version}")


if __name__ == "__main__":
    main()
