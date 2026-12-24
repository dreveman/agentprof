#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Select an Xcode and an iPhone simulator that it can build and test for.

`simctl` lists the simulators of every installed Xcode, including ones that the
selected Xcode can't use. Ask `xcodebuild` which destinations it accepts
instead. On GitHub Actions, sets DEVELOPER_DIR for later steps and the step
output `udid`.
"""

from __future__ import annotations

import glob
import os
import re
import subprocess
import sys

IOS_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROJECT = os.path.join(IOS_DIR, "AgentProf.xcodeproj")
SCHEME = "AgentProf"
MIN_XCODE = (16, 0)
MIN_IOS = (18, 0)


def parse_version(text: str) -> tuple[int, int]:
    match = re.search(r"(\d+)(?:\.(\d+))?", text)
    return (int(match.group(1)), int(match.group(2) or 0)) if match else (0, 0)


def parse_destinations(output: str) -> list[dict[str, str]]:
    """Parse the available destinations from `xcodebuild -showdestinations`."""
    _, _, available = output.partition("Available destinations")
    available, _, _ = available.partition("Ineligible destinations")
    return [
        dict(re.findall(r"(\w+):(.*?)(?=, \w+:|$)", body))
        for body in re.findall(r"^\s*\{ (.*) \}\s*$", available, re.MULTILINE)
    ]


def pick_simulator(output: str) -> dict[str, str] | None:
    """Return the iPhone simulator with the newest supported iOS, if any."""
    candidates = [
        destination
        for destination in parse_destinations(output)
        # Placeholders such as "Any iOS Simulator Device" have no OS.
        if destination.get("platform") == "iOS Simulator"
        and destination.get("name", "").startswith("iPhone")
        and parse_version(destination.get("OS", "")) >= MIN_IOS
    ]
    return max(
        candidates, key=lambda d: (parse_version(d["OS"]), d["name"]), default=None
    )


def run(developer_dir: str, *args: str) -> str:
    """Run a tool of the given Xcode, print its output and return it."""
    print("+", *args, flush=True)
    result = subprocess.run(
        args,
        env={**os.environ, "DEVELOPER_DIR": developer_dir},
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        check=False,
    )
    print(result.stdout, flush=True)
    return result.stdout


def find_xcodes() -> list[str]:
    """Return developer directories: the selected Xcode, then newest first."""
    selected = os.path.realpath(
        subprocess.check_output(["xcode-select", "-p"], text=True).strip()
    )
    installed = {
        os.path.realpath(path)
        for path in glob.glob("/Applications/Xcode*.app/Contents/Developer")
    }
    versions = {
        # Skip log lines that xcodebuild may print before "Xcode 26.6".
        path: parse_version(run(path, "xcodebuild", "-version").partition("Xcode ")[2])
        for path in installed | {selected}
        if "beta" not in path.lower()
    }
    return sorted(
        (path for path, version in versions.items() if version >= MIN_XCODE),
        key=lambda path: (path == selected, versions[path]),
        reverse=True,
    )


def find_simulator(developer_dir: str) -> dict[str, str] | None:
    return pick_simulator(
        run(
            developer_dir,
            "xcodebuild",
            "-showdestinations",
            "-project",
            PROJECT,
            "-scheme",
            SCHEME,
        )
    )


def select() -> tuple[str, dict[str, str]] | None:
    xcodes = find_xcodes()
    for developer_dir in xcodes:
        simulator = find_simulator(developer_dir)
        if simulator:
            return developer_dir, simulator
    if not xcodes:
        return None
    # No installed simulator works with any Xcode, so get the matching one.
    run(xcodes[0], "xcodebuild", "-downloadPlatform", "iOS")
    simulator = find_simulator(xcodes[0])
    return (xcodes[0], simulator) if simulator else None


def append(variable: str, line: str) -> None:
    path = os.environ.get(variable)
    if path:
        with open(path, "a", encoding="utf-8") as file:
            file.write(line + "\n")


def main() -> int:
    selection = select()
    if not selection:
        print("No Xcode with a usable iPhone simulator found", file=sys.stderr)
        return 1
    developer_dir, simulator = selection
    print(f"Using {simulator['name']}, iOS {simulator['OS']}, with {developer_dir}")
    append("GITHUB_ENV", f"DEVELOPER_DIR={developer_dir}")
    append("GITHUB_OUTPUT", f"udid={simulator['id']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
