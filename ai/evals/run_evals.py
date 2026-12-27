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
import subprocess
import sys
import tarfile
import tempfile

EVALS = Path(__file__).resolve().parent
ROOT = EVALS.parents[1]
CHECKOUT = ROOT / "third_party/src/perfetto"
RUNNER = CHECKOUT / "ai/evals/run_evals.py"
REPORT_TOOL = ROOT / "artifacts/report/agentprof-report.mjs"


def prepare_assets(assets):
    """What conditions.json and the cases call {assets}: the skill, trace_processor and archives."""
    skill = assets / "skill"
    # The same steps as tools/release/build-ai-skill.py, but kept as an agent plugin.
    subprocess.run([sys.executable, str(CHECKOUT / "tools/release/build_ai_agents.py"), "--output", str(skill)],
                   check=True, cwd=CHECKOUT, stdout=subprocess.DEVNULL)
    skill_bin = skill / "plugins/perfetto/skills/perfetto/bin"
    if REPORT_TOOL.is_file():
        shutil.copy2(REPORT_TOOL, skill_bin)
    else:
        print("Note: the skill has no evidence report tool. Run python3 tools/perfetto build-report to add it.")
    # Every condition uses the same binary, so that only the skill makes a difference.
    binary = Path(os.environ.get("PERFETTO_TRACE_PROCESSOR", CHECKOUT / "tools/trace_processor"))
    for directory in (assets / "bin", skill_bin):
        directory.mkdir(exist_ok=True)
        shutil.copy2(binary, directory / "trace_processor")
    for name, members in json.loads((EVALS / "archives.json").read_text()).items():
        with tarfile.open(assets / name, "w") as archive:
            for member in members:
                archive.add(ROOT / member, arcname=Path(member).name)


def load_runner():
    # A run that uses one of these found help outside of its workspace. Set before
    # loading, because the runner reads it once.
    os.environ.setdefault("EVAL_CONTAMINATION_RE",
                          re.escape(str(ROOT)) + r"|\.local/share/perfetto/prebuilts/trace_processor")
    spec = importlib.util.spec_from_file_location("perfetto_run_evals", RUNNER)
    runner = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runner)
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
        # On Linux, trace_processor keeps its named sessions here. Without it they are
        # in the private TMPDIR of each trial. Otherwise two agents that choose the
        # same name read each other's trace.
        os.environ.pop("XDG_RUNTIME_DIR", None)
        runner.main()


if __name__ == "__main__":
    main()
