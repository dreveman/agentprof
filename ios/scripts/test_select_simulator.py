#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import select_simulator  # noqa: E402

PLACEHOLDERS = """
	Available destinations for the "AgentProf" scheme:
		{ platform:macOS, arch:arm64, variant:Designed for [iPad,iPhone], id:00000000-0000000000000000, name:My Mac }
		{ platform:iOS, id:dvtdevice-DVTiPhonePlaceholder-iphoneos:placeholder, name:Any iOS Device }
		{ platform:iOS Simulator, id:dvtdevice-DVTiOSDeviceSimulatorPlaceholder-iphonesimulator:placeholder, name:Any iOS Simulator Device }
"""
SIMULATORS = (
    PLACEHOLDERS
    + """\
		{ platform:iOS Simulator, arch:arm64, id:AAAA, OS:18.6, name:iPhone 16 Pro }
		{ platform:iOS Simulator, arch:arm64, id:BBBB, OS:26.10, name:iPhone 17 }
		{ platform:iOS Simulator, arch:arm64, id:CCCC, OS:26.2, name:iPhone 17 Pro }
		{ platform:iOS Simulator, arch:arm64, id:DDDD, OS:26.10, name:iPad Pro 13-inch (M5) }
		{ platform:iOS Simulator, arch:arm64, id:EEEE, OS:17.5, name:iPhone 15 }

	Ineligible destinations for the "AgentProf" scheme:
		{ platform:iOS Simulator, id:FFFF, OS:27.1, name:iPhone 18, error:iOS 27.1 is not supported }
"""
)


class SelectSimulatorTests(unittest.TestCase):
    def test_picks_newest_available_iphone(self) -> None:
        simulator = select_simulator.pick_simulator(SIMULATORS)
        assert simulator is not None
        self.assertEqual(simulator["id"], "BBBB")
        self.assertEqual(simulator["name"], "iPhone 17")

    def test_ignores_placeholders(self) -> None:
        self.assertEqual(len(select_simulator.parse_destinations(PLACEHOLDERS)), 3)
        self.assertIsNone(select_simulator.pick_simulator(PLACEHOLDERS))
        self.assertIsNone(select_simulator.pick_simulator("xcodebuild: error"))

    def select(self, outputs: dict[str, list[str]]):
        commands = []

        def run(developer_dir: str, *args: str) -> str:
            commands.append((developer_dir, args[1]))
            return outputs[developer_dir].pop(0) if "-showdestinations" in args else ""

        with mock.patch.object(
            select_simulator, "find_xcodes", return_value=list(outputs)
        ), mock.patch.object(select_simulator, "run", side_effect=run):
            return select_simulator.select(), commands

    def test_uses_another_xcode_when_the_selected_one_has_no_simulator(self) -> None:
        selection, commands = self.select(
            {"selected": [PLACEHOLDERS], "other": [SIMULATORS]}
        )
        assert selection is not None
        self.assertEqual((selection[0], selection[1]["id"]), ("other", "BBBB"))
        self.assertNotIn("-downloadPlatform", [command for _, command in commands])

    def test_downloads_a_simulator_only_when_no_xcode_has_one(self) -> None:
        selection, commands = self.select(
            {"selected": [PLACEHOLDERS, SIMULATORS], "other": [PLACEHOLDERS]}
        )
        assert selection is not None
        self.assertEqual((selection[0], selection[1]["id"]), ("selected", "BBBB"))
        self.assertIn(("selected", "-downloadPlatform"), commands)

        selection, _ = self.select({"selected": [PLACEHOLDERS, PLACEHOLDERS]})
        self.assertIsNone(selection)


if __name__ == "__main__":
    unittest.main()
