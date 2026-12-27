#!/usr/bin/env -S uv run --script
# SPDX-License-Identifier: Apache-2.0
# /// script
# requires-python = ">=3.11"
# dependencies = ["pyyaml>=6"]
# ///
"""Runs the AgentProf cases with the eval runner of the pinned Perfetto checkout.

    ai/evals/run_evals.py run [--cases 'slow-*'] [--runs 1] [--agent codex]
    ai/evals/run_evals.py compare artifacts/evals/before artifacts/evals/after

`run` packages the skill of this checkout first. All options are those of
Perfetto's runner: add --help. See README.md.
"""

import datetime
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tarfile
import tempfile

EVALS = Path(__file__).resolve().parent
ROOT = EVALS.parents[1]
CHECKOUT = ROOT / "third_party/src/perfetto"
RUNNER = CHECKOUT / "ai/evals/run_evals.py"
# trace_processor keeps its sessions in one folder per user. Agents without the skill
# choose names such as "s1", and two of them with the same name would read each other's
# trace, so each trial gets its own folder. It is found through PYTHONUSERBASE, which
# Perfetto's runner sets per trial: agents set XDG_RUNTIME_DIR and TMPDIR themselves.
LAUNCHER = """#!/bin/sh
trial=${PYTHONUSERBASE:?is not set, so this is not an eval}
export XDG_RUNTIME_DIR="${trial%/*}" TMPDIR="${trial%/*}"
exec '{binary}' "$@"
"""


def prepare_assets(assets):
    """What conditions.json and the cases call {assets}: the skill, trace_processor and archives."""
    builder = load("build_ai_skill", ROOT / "tools/release/build-ai-skill.py")
    if not builder.REPORT_TOOL.is_file():
        sys.exit("The evidence report tool is missing: run python3 tools/perfetto build-report")
    plugin = assets / "plugin"
    skill = builder.assemble(plugin / "skills")
    (plugin / ".claude-plugin").mkdir()
    (plugin / ".claude-plugin/plugin.json").write_text(json.dumps({"name": "agentprof-skill", "version": "0.0.0"}))
    # Every condition uses the same binary, so that only the skill makes a difference.
    binary = Path(os.environ.get("PERFETTO_TRACE_PROCESSOR", CHECKOUT / "tools/trace_processor"))
    shutil.copy2(binary, assets / "trace_processor_shell")
    for directory in (assets / "bin", skill / "bin"):
        directory.mkdir(exist_ok=True)
        (directory / "trace_processor").write_text(LAUNCHER.replace("{binary}", str(assets / "trace_processor_shell")))
        (directory / "trace_processor").chmod(0o755)
    for name, members in json.loads((EVALS / "archives.json").read_text()).items():
        with tarfile.open(assets / name, "w") as archive:
            for member in members:
                archive.add(ROOT / member, arcname=Path(member).name)


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_runner():
    # A run that uses one of these found help outside of its workspace. Set before
    # loading, because the runner reads it once.
    os.environ.setdefault("EVAL_CONTAMINATION_RE",
                          re.escape(str(ROOT)) + r"|\.local/share/perfetto/prebuilts/trace_processor")
    runner = load("perfetto_run_evals", RUNNER)
    # Our cases and conditions, and our checkout as the one to hide from the agents.
    runner.ROOT = EVALS
    runner.REPO = ROOT
    runner.CASES_DIR = EVALS / "cases"
    # Perfetto's pattern also counts columns such as is_error.
    runner.SQL_ERR_RE = re.compile(r"no such (table|column|function)|syntax error|Traceback|\berror:", re.I)
    return runner


def compare_by_directory(runner):
    """Names conditions after their directory, such as before/skill and after/skill.

    Perfetto's runner lets a later directory replace an earlier one with the same
    conditions, so it could not compare a skill with its previous version.
    """
    aggregate = runner.aggregate

    def named(directory):
        result = aggregate(directory)
        conditions = {f"{directory.name}/{name}": cases for name, cases in result["conditions"].items()}
        return {**result, "conditions": conditions}

    runner.aggregate = named


def main():
    if not RUNNER.is_file():
        sys.exit("Perfetto's eval runner is missing: run python3 tools/perfetto setup")
    runner = load_runner()
    if sys.argv[1:2] == ["compare"]:
        compare_by_directory(runner)
    running = sys.argv[1:2] == ["run"] and not {"-h", "--help"} & set(sys.argv)
    if not running:
        return runner.main()
    if not any(arg == "--out" or arg.startswith("--out=") for arg in sys.argv):
        name = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
        sys.argv += ["--out", str(ROOT / "artifacts/evals" / name)]
    # Outside of the checkout, which agents can't read.
    with tempfile.TemporaryDirectory(prefix="agentprof-evals-") as assets:
        prepare_assets(Path(assets))
        os.environ["EVAL_ASSETS"] = assets
        # It points into the checkout, and agents would find it there.
        os.environ.pop("PERFETTO_TRACE_PROCESSOR", None)
        runner.main()


if __name__ == "__main__":
    main()
