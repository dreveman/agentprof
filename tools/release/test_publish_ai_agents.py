# SPDX-License-Identifier: Apache-2.0
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest
import zipfile

SPEC = importlib.util.spec_from_file_location("publish_ai_agents", Path(__file__).with_name("publish-ai-agents.py"))
publisher = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(publisher)


class PublishTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.archive = self.root / "skill.zip"
        with zipfile.ZipFile(self.archive, "w") as bundle:
            for name, mode, text in (("SKILL.md", 0o644, "skill"), ("bin/trace_processor", 0o755, "#!/bin/sh\n"),
                                     ("AGENTPROF_RELEASE.json", 0o644, json.dumps({"agentprof_revision": "a" * 40}))):
                info = zipfile.ZipInfo(f"agentprof/{name}")
                info.external_attr = (0o100000 | mode) << 16
                bundle.writestr(info, text)
        self.remote = self.root / "remote.git"
        self.git("init", "--quiet", "--bare", str(self.remote), cwd=self.root)

    def git(self, *args, cwd=None):
        return subprocess.check_output(["git", *args], cwd=cwd or self.remote, text=True)

    def tree(self, version):
        out = self.root / version
        publisher.build_tree(self.archive, version, out)
        return out

    def test_manifests_point_to_the_skill(self):
        tree = self.tree("0.3.0")
        marketplace = json.loads((tree / ".claude-plugin/marketplace.json").read_text())
        plugin = tree / marketplace["plugins"][0]["source"]
        for directory in (".claude-plugin", ".codex-plugin", ".antigravity-plugin"):
            manifest = json.loads((plugin / directory / "plugin.json").read_text())
            self.assertEqual(("agentprof-skill", "0.3.0"), (manifest["name"], manifest["version"]))
        agy_manifest = json.loads((plugin / ".antigravity-plugin/plugin.json").read_text())
        self.assertEqual("https://antigravity.google/schemas/v1/plugin.json", agy_manifest["$schema"])
        self.assertTrue((plugin / agy_manifest["logo"]).is_file())
        self.assertTrue(os.access(plugin / "skills/agentprof/bin/trace_processor", os.X_OK))
        pi = json.loads((tree / "package.json").read_text())["pi"]
        self.assertTrue((tree / pi["skills"][0] / "agentprof/SKILL.md").is_file())
        self.assertTrue((tree / pi["extensions"][0]).is_file())

    def test_main_marketplaces_link_to_the_plugin(self):
        tree = self.tree("0.3.0")
        for path in (".claude-plugin/marketplace.json", ".agents/plugins/marketplace.json"):
            catalog = json.loads((publisher.ROOT / path).read_text())
            source = next(entry["source"] for entry in catalog["plugins"] if entry["name"] == publisher.PLUGIN)
            self.assertEqual(publisher.BRANCH, source["ref"])
            self.assertTrue((tree / source["path"]).is_dir())

    def test_the_pi_recorder_is_complete(self):
        tree = self.tree("0.3.0")
        sources = list((tree / "packages").rglob("*.ts"))
        self.assertGreater(len(sources), 10)
        self.assertEqual([], [path.name for path in sources if path.name.endswith(".test.ts")])
        for path in sources:
            for target in re.findall(r"""(?:from |import\()['"](\.[^'"]+)['"]""", path.read_text()):
                self.assertTrue((path.parent / target).resolve().is_file(), f"{path}: {target}")

    def test_publish_adds_a_commit_only_for_changes(self):
        first = self.tree("0.3.0")
        self.assertTrue(publisher.publish(first, "0.3.0", str(self.remote)))
        self.assertFalse(publisher.publish(first, "0.3.0", str(self.remote)))
        second = self.tree("0.10.0")
        self.assertTrue(publisher.publish(second, "0.10.0", str(self.remote)))
        self.assertEqual("Agent Profiler 0.10.0\nAgent Profiler 0.3.0\n",
                         self.git("log", "--format=%s", publisher.BRANCH))
        mode = self.git("ls-tree", publisher.BRANCH, f"{publisher.SKILLS}/agentprof/bin/trace_processor")
        self.assertTrue(mode.startswith("100755 "))
        with self.assertRaisesRegex(ValueError, "newer version 0.10.0"):
            publisher.publish(first, "0.3.0", str(self.remote))

    def test_files_that_a_release_removes_are_deleted(self):
        tree = self.tree("0.3.0")
        (tree / "old.txt").write_text("old")
        publisher.publish(tree, "0.3.0", str(self.remote))
        publisher.publish(self.tree("0.4.0"), "0.4.0", str(self.remote))
        self.assertNotIn("old.txt", self.git("ls-tree", "--name-only", publisher.BRANCH))

    def test_an_unreachable_repository_is_an_error(self):
        with self.assertRaises(subprocess.CalledProcessError):
            publisher.publish(self.tree("0.3.0"), "0.3.0", str(self.root / "missing.git"))

    def test_version_is_validated(self):
        for version in ("v0.3.0", "0.3", "latest"):
            with self.assertRaisesRegex(ValueError, "such as 0.3.0"):
                publisher.build_tree(self.archive, version, self.root / "bad")


if __name__ == "__main__":
    unittest.main()
