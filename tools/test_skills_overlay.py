# SPDX-License-Identifier: Apache-2.0
import importlib.machinery
import importlib.util
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
loader = importlib.machinery.SourceFileLoader("perfetto_manager", str(ROOT / "tools/perfetto"))
spec = importlib.util.spec_from_loader(loader.name, loader)
manager = importlib.util.module_from_spec(spec)
loader.exec_module(manager)


class OverlayTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.checkout = self.root / "checkout"
        self.overlays = self.root / "overlays"
        self.skills = self.root / "ai/skills/dev.agentprof/workflows"
        self.pytorch_skills = self.root / "ai/skills/org.pytorch/workflows"
        self.stdlib = self.root / "stdlib"
        self.workflow = self.skills / "agentprof/run.md"
        self.workflow.parent.mkdir(parents=True)
        self.workflow.write_text("# AgentProf\n")
        self.patcher = patch.multiple(manager, CHECKOUT=self.checkout,
                                      OVERLAYS=self.overlays, SKILL_WORKFLOWS=self.skills,
                                      PYTORCH_SKILL_WORKFLOWS=self.pytorch_skills,
                                      STDLIB=self.stdlib, OUT=self.checkout / "out/agentprof")
        self.patcher.start()
        self.addCleanup(self.patcher.stop)
        self.destination = self.checkout / "ai/skills/perfetto/workflows/agentprof/run.md"

    def test_namespace_maps_into_single_skill(self):
        module = self.stdlib / "dev/agentprof/captures.sql"
        module.parent.mkdir(parents=True)
        module.write_text("SELECT 1;\n")
        manager.link_overlays()
        self.assertTrue(self.destination.is_symlink())
        self.assertEqual(self.workflow.resolve(), self.destination.resolve())
        self.assertFalse(os.path.isabs(os.readlink(self.destination)))
        packaged_mod = self.checkout / "ai/skills/perfetto/workflows/agentprof/stdlib/dev/agentprof/captures.sql"
        self.assertTrue(packaged_mod.is_symlink())
        self.assertEqual(module.resolve(), packaged_mod.resolve())
        manager.link_overlays()
        self.assertEqual(self.workflow.read_text(), self.destination.read_text())

    def test_collision_preserves_existing_file_and_does_not_partially_link(self):
        first = self.skills / "agentprof/first.md"
        first.write_text("# First\n")
        self.destination.parent.mkdir(parents=True)
        self.destination.write_text("upstream\n")
        with self.assertRaisesRegex(SystemExit, "Overlay collision"):
            manager.link_overlays()
        self.assertEqual("upstream\n", self.destination.read_text())
        self.assertFalse((self.destination.parent / "first.md").exists())

    def test_broken_symlink_is_a_collision(self):
        self.destination.parent.mkdir(parents=True)
        self.destination.symlink_to("missing")
        with self.assertRaisesRegex(SystemExit, "Overlay collision"):
            manager.link_overlays()
        self.assertEqual("missing", os.readlink(self.destination))

    def test_two_overlay_roots_cannot_claim_same_destination(self):
        other = self.overlays / "ai/skills/perfetto/workflows/agentprof/run.md"
        other.parent.mkdir(parents=True)
        other.write_text("# Other\n")
        with self.assertRaisesRegex(SystemExit, "between source trees"):
            manager.link_overlays()
        self.assertFalse(self.checkout.exists())

    def prepare_sql_sources(self):
        pkg = self.stdlib / "dev/agentprof"
        pkg.mkdir(parents=True)
        (pkg / "captures.sql").write_text("SELECT 1;\n")
        return pkg

    def run_format_check(self):
        with patch.object(manager, "setup"), patch.object(manager, "run") as run, \
             patch.object(sys, "argv", ["perfetto", "check-skills-format", "--skip-deps"]), \
             patch.dict(os.environ):
            manager.main()
            return run.call_args_list

    def test_formatter_initializes_fresh_output(self):
        pkg = self.prepare_sql_sources()
        calls = self.run_format_check()
        self.assertEqual(2, len(calls))
        self.assertEqual("tools/gn", calls[0].args[1])
        self.assertEqual("--check-only", calls[1].args[2])
        self.assertEqual((pkg / "captures.sql",), calls[1].args[3:])

    def test_formatter_preserves_existing_output_configuration(self):
        self.prepare_sql_sources()
        (manager.OUT / "build.ninja").parent.mkdir(parents=True)
        (manager.OUT / "build.ninja").write_text("existing configuration\n")
        self.assertEqual(1, len(self.run_format_check()))

    def test_authored_sql_cannot_bypass_formatting(self):
        pkg = self.prepare_sql_sources()
        (pkg / "captures.sql").write_text("-- copied from an @generated query\nSELECT 1;\n")
        with self.assertRaisesRegex(SystemExit, "Authored SQL"):
            self.run_format_check()

    def test_missing_stdlib_modules_fail_format_check(self):
        with self.assertRaisesRegex(SystemExit, "Missing AgentProf PerfettoSQL"):
            self.run_format_check()

    def test_source_only_documentation_is_not_an_overlay(self):
        (self.skills.parent / "README.md").write_text("source documentation\n")
        self.assertEqual([(self.workflow, Path("ai/skills/perfetto/workflows/agentprof/run.md"))],
                         manager.overlay_files())


class PackagedSkillTest(unittest.TestCase):
    def test_upstream_packager_includes_overlay_and_stdlib_without_new_skill(self):
        checkout = ROOT / "third_party/src/perfetto"
        builder = checkout / "tools/release/build_ai_agents.py"
        if not builder.is_file():
            self.skipTest("run python3 tools/perfetto setup first")
        manager.link_overlays()
        with tempfile.TemporaryDirectory() as temporary:
            out = Path(temporary) / "assembled"
            subprocess.run([sys.executable, str(builder), "--output", str(out)],
                           cwd=checkout, check=True, capture_output=True)
            skill = out / "plugins/perfetto/skills/perfetto"
            self.assertTrue((skill / "SKILL.md").is_file())
            self.assertFalse((skill / "SKILL-template.md").exists())
            self.assertTrue(os.access(skill / "bin/trace_processor", os.X_OK))
            self.assertEqual(["perfetto"], sorted(p.name for p in skill.parent.iterdir() if p.is_dir()))
            source = ROOT / "ai/skills/dev.agentprof/workflows/agentprof"
            skill_builder_spec = importlib.util.spec_from_file_location(
                "build_ai_skill", ROOT / "tools/release/build-ai-skill.py"
            )
            skill_builder = importlib.util.module_from_spec(skill_builder_spec)
            skill_builder_spec.loader.exec_module(skill_builder)
            router = (skill / "SKILL.md").read_text()
            for domain, source, expected_pages in (
                ("agentprof", ROOT / "ai/skills/dev.agentprof/workflows/agentprof", 12),
                ("pytorch", ROOT / "ai/skills/org.pytorch/workflows/pytorch", 6),
            ):
                for path in sorted(source.rglob("*")):
                    if path.is_file():
                        relative = path.relative_to(source)
                        self.assertEqual(
                            skill_builder.render_workflow_source(path, relative, domain=domain),
                            (skill / f"workflows/{domain}" / relative).read_bytes(),
                        )
                pages = sorted(source.glob("*.md"))
                self.assertEqual(expected_pages, len(pages))
                for page in pages:
                    # Reached from other pages. Only our own skill routes to them.
                    if page.name not in ("act_on_evidence_report.md", "analyze_cost.md", "set_up_google_drive.md"):
                        self.assertIn(f"$SKILL_ROOT/workflows/{domain}/{page.name}", router)
                    packaged_page = skill / f"workflows/{domain}" / page.name
                    text = packaged_page.read_text()
                    self.assertNotIn("\x00", text)
                    self.assertTrue(text.startswith("# "))
                    self.assertNotIn("---\nname:", text)
                    for target in re.findall(r"\$SKILL_ROOT/([\w./-]+)", text):
                        # The release builder adds the report and Drive tools to this package.
                        if target not in ("bin/agentprof-report.mjs", "bin/agentprof-drive.mjs", "bin/agentprof-ui.mjs"):
                            self.assertTrue((skill / target).exists(), target)
            for dest_prefix, src_root in skill_builder.stdlib_packages():
                sql_files = sorted(src_root.rglob("*.sql"))
                self.assertGreaterEqual(len(sql_files), 8)
                for path in sql_files:
                    relative = path.relative_to(src_root)
                    self.assertEqual(path.read_bytes(),
                                     (skill / dest_prefix / relative).read_bytes())


class CaptureWorkflowTest(unittest.TestCase):
    def test_capture_workflow_covers_install_record_and_verify(self):
        page = (ROOT / "ai/skills/dev.agentprof/workflows/agentprof"
                / "capture_an_agent_run.md").read_text()
        # One install block per harness, with its prerequisite or trust step.
        for marker in ("pi install git:github.com/dreveman/agentprof",
                       "claude plugin install agentprof@agentprof", "2.1.289",
                       "codex plugin add agentprof@agentprof", "/hooks",
                       "muse plugins install agentprof@agentprof",
                       "muse plugins approve agentprof"):
            self.assertIn(marker, page)
        # Consent and content gates precede any install or launch.
        self.assertIn("AGENTPROF_CAPTURE_CONTENTS=0", page)
        self.assertIn("do not proceed silently", page)
        self.assertLess(page.index("AGENTPROF_CAPTURE_CONTENTS=0"),
                        page.index("pi install"))
        # Verification hands off to the investigation inventory via
        # dev.agentprof.captures, and an unfinished publication is never
        # analyzed as a finished trace.
        self.assertIn("workflows/agentprof/investigate_agent_run.md", page)
        self.assertIn("INCLUDE PERFETTO MODULE dev.agentprof.captures;", page)
        self.assertIn("dev_agentprof_inventory", page)
        self.assertIn(".pftrace.capture/", page)


class WasmCacheKeyTest(unittest.TestCase):
    def _write_patch(self, patches_dir: Path, name: str, rel_path: str, body: str) -> Path:
        patch_path = patches_dir / name
        patch_path.write_text(
            "From: Agentprof <agentprof@localhost>\n"
            "Subject: [PATCH] test\n\n"
            f"diff --git a/{rel_path} b/{rel_path}\n"
            f"--- a/{rel_path}\n"
            f"+++ b/{rel_path}\n"
            "@@ -1 +1 @@\n"
            f"+{body}\n"
        )
        return patch_path

    def test_ui_and_ai_patches_do_not_invalidate_wasm_cache_key(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "third_party").mkdir()
            (root / "third_party/perfetto.toml").write_text('[perfetto]\npin = "abc123"\n')
            patches = root / "third_party/patches/perfetto"
            patches.mkdir(parents=True)
            self._write_patch(patches, "0001-tp.patch", "src/trace_processor/foo.cc", "a")

            with patch.multiple(manager, ROOT=root, PATCHES=patches):
                baseline = manager.wasm_cache_key()

                # Adding pure UI and AI patches keeps the WASM key identical.
                self._write_patch(patches, "0002-ui.patch", "ui/src/plugins/foo.ts", "b")
                self._write_patch(patches, "0003-ai.patch", "ai/skills/perfetto/SKILL.md", "c")
                self.assertEqual(manager.wasm_cache_key(), baseline)

                # Renumbering a C++ patch without changing its diff keeps the key identical.
                (patches / "0001-tp.patch").rename(patches / "0010-tp.patch")
                self.assertEqual(manager.wasm_cache_key(), baseline)

                # Changing ui/build.mjs invalidates the key because it drives WASM builds.
                build_patch = self._write_patch(patches, "0011-build.patch", "ui/build.mjs", "d")
                self.assertNotEqual(manager.wasm_cache_key(), baseline)
                build_patch.unlink()
                self.assertEqual(manager.wasm_cache_key(), baseline)

                # Changing a C++ patch or the Perfetto pin invalidates the key.
                self._write_patch(patches, "0010-tp.patch", "src/trace_processor/foo.cc", "changed")
                after_cpp = manager.wasm_cache_key()
                self.assertNotEqual(after_cpp, baseline)

                (root / "third_party/perfetto.toml").write_text('[perfetto]\npin = "def456"\n')
                self.assertNotEqual(manager.wasm_cache_key(), after_cpp)

    def test_skip_deps_passes_no_depscheck_to_ui_build(self):
        calls = []

        def fake_run(*args, **kwargs):
            calls.append(args)

        with patch.multiple(manager, setup=lambda: None, run=fake_run):
            with patch.object(sys, "argv", ["perfetto", "build-ui", "--skip-deps", "--no-wasm"]):
                manager.main()
            self.assertEqual(calls[-1], ("ui/build", "--out", manager.OUT, "--no-depscheck", "--no-wasm"))

            calls.clear()
            with patch.object(sys, "argv", ["perfetto", "build-ui", "--no-wasm"]):
                manager.main()
            self.assertEqual(calls[0][1:], ("tools/install-build-deps", "--ui"))
            self.assertEqual(calls[1], ("ui/build", "--out", manager.OUT, "--no-wasm"))


if __name__ == "__main__":
    unittest.main()
