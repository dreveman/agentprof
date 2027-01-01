#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Install the skill with the commands in the README, in each agent on this machine.

Git is told to use local copies of the main and ai-agents branches instead of GitHub, so
this works before a release. No model is called.
"""

import argparse
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
GITHUB = "https://github.com/dreveman/agentprof"


def readme_commands():
    section = re.search(r"^## AI analysis skills\n(.*?)^## ", (ROOT / "README.md").read_text(), re.M | re.S)[1]
    commands = {}
    for line in re.findall(r"^(?:agy|claude|codex|muse|pi) .*$", section, re.M):
        commands.setdefault(line.split()[0], []).append(line)
    return commands


def git(*args, cwd, env):
    subprocess.run(["git", *args], cwd=cwd, env=env, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tree", type=Path, default=ROOT / "artifacts/ai-agents", help="made by publish-ai-agents.py")
    parser.add_argument("--require", default="", help="comma-separated agents that must be installed")
    args = parser.parse_args()
    commands = readme_commands()
    if set(commands) != {"agy", "claude", "codex", "muse", "pi"}:
        raise SystemExit(f"README.md has commands for {sorted(commands)} only")
    with tempfile.TemporaryDirectory(prefix="agentprof-install-") as temporary:
        repository = Path(temporary) / "repository"
        config = Path(temporary) / "gitconfig"
        config.write_text(f'[user]\n name = test\n email = test@localhost\n[protocol "file"]\n allow = always\n'
                          f'[url "file://{repository}"]\n insteadOf = {GITHUB}.git\n insteadOf = {GITHUB}\n'
                          f' insteadOf = git@github.com:dreveman/agentprof.git\n')
        environment = {**os.environ, "GIT_CONFIG_GLOBAL": str(config)}
        repository.mkdir()
        git("init", "--quiet", "--initial-branch=main", cwd=repository, env=environment)
        tracked = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT, text=True).split("\0")
        # Recordings and Perfetto files are large, and no agent installs them.
        for name in tracked:
            if name and not name.startswith(("examples/", "third_party/", "ios/")):
                (repository / name).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(ROOT / name, repository / name)
        git("add", "--all", "--force", cwd=repository, env=environment)
        git("commit", "--quiet", "-m", "main", cwd=repository, env=environment)
        git("checkout", "--quiet", "--orphan", "ai-agents", cwd=repository, env=environment)
        git("rm", "-r", "--force", "--quiet", ".", cwd=repository, env=environment)
        shutil.copytree(args.tree, repository, dirs_exist_ok=True)
        git("add", "--all", "--force", cwd=repository, env=environment)
        git("commit", "--quiet", "-m", "ai-agents", cwd=repository, env=environment)
        git("checkout", "--quiet", "main", cwd=repository, env=environment)
        for agent, lines in commands.items():
            if shutil.which(agent) is None:
                if agent in args.require.split(","):
                    raise SystemExit(f"{agent} is not installed")
                print(f"SKIP {agent}: not installed")
                continue
            home = Path(temporary) / agent
            (home / ".codex").mkdir(parents=True)
            for line in lines:
                # Not every agent follows HOME, and none may touch the user's own setup.
                cmd = shlex.split(line)
                if agent == "agy" and len(cmd) >= 4 and cmd[:3] == ["agy", "plugin", "install"] and cmd[3].startswith(f"{GITHUB}/tree/ai-agents/"):
                    cmd[3] = str(args.tree / cmd[3].removeprefix(f"{GITHUB}/tree/ai-agents/"))
                subprocess.run(cmd, cwd=home, check=True, timeout=180, env={
                    **environment, "HOME": str(home), "CLAUDE_CONFIG_DIR": str(home / ".claude"),
                    "CODEX_HOME": str(home / ".codex"), "PI_CODING_AGENT_DIR": str(home / ".pi/agent"),
                    **{f"XDG_{kind}_HOME": str(home / f".xdg/{kind.lower()}")
                       for kind in ("CONFIG", "DATA", "STATE", "CACHE")}})
            installed = [path.parent for path in home.rglob("agentprof/SKILL.md")
                         if os.access(path.parent / "bin/trace_processor", os.X_OK)]
            if not installed:
                raise SystemExit(f"FAIL {agent}: the skill is not installed")
            print(f"PASS {agent}: {installed[0].relative_to(home)}")


if __name__ == "__main__":
    main()
